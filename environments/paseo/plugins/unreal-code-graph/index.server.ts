import type { PluginServerContext } from '@getpaseo/plugin/server';
import { createHash, randomBytes } from 'node:crypto';

import { inlineSetup } from './server/approval';
import { baselines, compare } from './server/comparison';
import { installedEditors, openInEditor, searchedRows, sourceLocation } from './server/editors';
import { sharedHistory } from './server/history';
import { connect } from './server/process';
import { configure } from './server/setup';
import { hasSetup } from './server/skill';
import { bindings, canonical, choices, health, refresh, verify } from './server/targets';
import { newChatDefaultForStart } from './server/vendored-modules/new-chat-defaults/store';
import { DEFAULTS, HOST_ACTION, SEND, SETUP, WATCH, type HostAction } from './shared/contracts';
import type { Fields } from './shared/protocol';

const STATES = new Set(['old', 'missingTool', 'mismatch', 'missingDatabase', 'denied']);

/** Keep diagnostics, input, and paths out of the wire error channel. */
function failure(reason: unknown): string {
  return (reason instanceof Error && STATES.has(reason.message) ? reason.message : 'failed');
}

/** The SDK provides a private subscription and abort signal, but no caller ID on RPC. */
export default function contribute(server: PluginServerContext): () => void {
  const sessions = new Map<string, { close(): void; send(scope: string, line: string): boolean }>();
  const listeners = new Set<(changed: string) => void>();
  let isEditing = false;
  const propose = inlineSetup();
  const subscribe = sharedHistory();
  server.handle(SETUP, async ({ workspace, proposal }, { paseo, signal, push }) => {
    if (process.platform !== 'win32' || isEditing) {
      await push((isEditing ? 'busySetup' : 'windowsOnly'));
      return;
    }
    isEditing = true;
    try {
      const current = await paseo.workspaces.ref(workspace).refresh();
      if (!current?.workspaceDirectory || current.id !== workspace || signal.aborted) {
        throw new Error('mismatch');
      }
      const result = (proposal ?
        await propose(workspace, current.workspaceDirectory, proposal, signal) :
        await configure(workspace, current.workspaceDirectory, signal));
      if (result === 'saved') {
        for (const invalidate of listeners) {
          invalidate(workspace);
        }
      }
      await push(result);
    } catch (reason) {
      if (!signal.aborted) {
        const code = failure(reason);
        await push((code === 'old' || code === 'missingTool' || code === 'mismatch' ? code : 'failed'));
      }
    } finally {
      isEditing = false;
    }
  });
  server.handle(DEFAULTS, ({ provider }) => newChatDefaultForStart(provider));
  server.handle(SEND, ({ workspace, panel, target, key, line }) => {
    try {
      return sessions.get(key)?.send(JSON.stringify([workspace, panel, target]), line) ?? false;
    } catch {
      return false;
    }
  });

  server.handle(WATCH, async ({ workspace, panel, target, directory }, { paseo, signal, push }) => {
    const key = randomBytes(32).toString('hex');
    const scope = JSON.stringify([workspace, panel, target]);
    const lifetime = new AbortController();
    let pipe: ReturnType<typeof connect> | undefined;
    let history: ReturnType<typeof subscribe> | undefined;
    let output = Promise.resolve();
    let isUpdating = false;
    let isOpening = false;
    let comparing: AbortController | undefined;
    const searched = searchedRows();
    function invalidate(changed: string): void {
      if (changed === workspace) {
        close();
        void output.catch(() => undefined).then(() => push('{"type":"reset"}\n')).catch(() => undefined);
      }
    }

    function close(): void {
      listeners.delete(invalidate);
      sessions.delete(key);
      history?.close();
      lifetime.abort();
      pipe?.close();
    }

    // Serialize complete messages, including concurrent doctor and preview results.
    function emit(message: Fields): Promise<void> {
      output = output.then(async () => {
        const line = JSON.stringify(message) + '\n';
        for (let start = 0; start < line.length && !lifetime.signal.aborted; start += 8192) {
          await push(line.slice(start, start + 8192));
        }
      });
      return output;
    }

    signal.addEventListener('abort', close, { once: true });
    listeners.add(invalidate);
    try {
      const current = await paseo.workspaces.ref(workspace).refresh();
      if (!current || current.id !== workspace || !current.workspaceDirectory || signal.aborted) {
        throw new Error('mismatch');
      }
      if (directory && canonical(directory) !== canonical(current.workspaceDirectory)) {
        throw new Error('mismatch');
      }

      const available = bindings(workspace, current.workspaceDirectory);
      const options = choices(available);
      const selected = available[options.findIndex((entry) => entry.selector === target)];
      if (selected || !available.length) {
        const isConfigured = !!selected && hasSetup(selected.root, selected.label, selected.database);
        await emit({ type: 'skill', isConfigured });
      }
      if (!selected) {
        await emit({ type: 'choices', labels: options });
        return close;
      }

      const files = await verify(selected, lifetime.signal);
      if (lifetime.signal.aborted) {
        return close;
      }

      async function update(): Promise<void> {
        pipe?.close();
        try {
          const latest = await paseo.workspaces.ref(workspace).refresh();
          const currentTargets = (latest ? bindings(workspace, latest.workspaceDirectory) : []);
          const entry = currentTargets[choices(currentTargets).findIndex((item) => item.selector === target)];
          if (!entry || JSON.stringify(entry) !== JSON.stringify(selected)) {
            throw new Error('mismatch');
          }
          await refresh(entry, lifetime.signal);
          await emit({ type: 'updated' });
        } catch (reason) {
          // The pipe is closed, but a confirmed retry must still reach the permission check.
          isUpdating = false;
          await emit({ type: failure(reason) });
        }
      }

      // The row is looked up here, so a client cannot make the daemon open an arbitrary path.
      async function openSource({ editor, generation, id }: Extract<HostAction, { type: 'editor' }>): Promise<void> {
        isOpening = true;
        let isOpened = false;
        try {
          await openInEditor(editor, sourceLocation(searched.find(generation, id), selected));
          isOpened = true;
        } catch {
          // The client only learns that it failed. Paths stay on the daemon.
        } finally {
          isOpening = false;
        }
        await emit({ type: 'editor', isOpened });
      }

      // Only the latest comparison matters, so a new request stops the process of the previous one.
      async function answer(request: Exclude<HostAction, { type: 'editor' }>): Promise<void> {
        comparing?.abort();
        const own = new AbortController();
        comparing = own;
        const limit = AbortSignal.any([lifetime.signal, own.signal]);
        const reply: Fields = { type: 'comparison', request: request.request };
        try {
          if (request.type === 'baselines') {
            reply.baselines = await baselines(selected, limit);
          } else {
            reply.report = await compare(selected, request.baseline, request.name, limit);
          }
        } catch {
          // An older UCG has no graph-diff. Its message may contain paths, so only report the failure.
          reply.hasFailed = true;
        }

        if (!own.signal.aborted) {
          await emit(reply);
        }
      }

      sessions.set(key, {
        close,
        send(owner, line) {
          if (owner !== scope || isUpdating || lifetime.signal.aborted) {
            return false;
          }

          if (line === 'clear-history') {
            return history?.clear() ?? false;
          }

          if (line === 'index' && selected.allowIndex) {
            isUpdating = true;
            void update().catch(close);
            return true;
          }

          const action = HOST_ACTION.safeParse(JSON.parse(line));
          if (action.success) {
            if (!pipe) {
              return false;
            }

            if (action.data.type !== 'editor') {
              void answer(action.data).catch(close);
              return true;
            }

            if (isOpening) {
              return false;
            }
            void openSource(action.data).catch(close);
            return true;
          }
          return pipe?.send(line) ?? false;
        },
      });
      const historyId = createHash('sha256').update(JSON.stringify([
        selected.daemon, workspace, selected.root, selected.database, selected.label, selected.engine,
      ])).digest('hex');
      await emit({ type: 'binding', label: selected.label, key, historyId, files, allowIndex: selected.allowIndex, engine: selected.engine?.label,
        editors: [...installedEditors().keys()] });
      if (files !== null && !lifetime.signal.aborted) {
        history = subscribe(historyId, selected.label, key, (state) => {
          void emit(state).catch(close);
        });
        pipe = connect(selected, (message, command, replay) => {
          if (command && !isUpdating && !lifetime.signal.aborted) {
            searched.observe(command, message.data as Fields);
            history?.observe(command, message.data as Fields, !!replay);
          }
          return emit(message);
        }, () => {
          void emit({ type: 'offline' }).catch(close);
        });
        void health(selected, lifetime.signal).then((summary) => {
          if (!isUpdating) {
            return emit({ type: 'health', ...summary });
          }
        }).catch(() => emit({ type: 'unknown' })).catch(close);
      }
    } catch (reason) {
      await emit({ type: failure(reason) }).catch(close);
    }
    return close;
  });
  return () => {
    for (const session of sessions.values()) {
      session.close();
    }
  };
}
