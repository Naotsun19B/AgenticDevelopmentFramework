import type { PluginAgentSnapshot } from '@getpaseo/plugin';
import {
  type PluginClientContext,
  type PluginWorkspacePanelProps,
  useAgent,
  useAgents,
  usePaseo,
  useRpc,
  useSubscription,
  useTranslation,
  useWorkspace,
  useWorkspaceLayout,
  useWorkspaces,
} from '@getpaseo/plugin/client';
import { copyText } from '@getpaseo/plugin/client/ui';
import { useEffect, useMemo, useRef, useState, type ReactElement } from 'react';
import { Pressable, ScrollView, Text, TextInput, View } from 'react-native';
import { z } from 'zod';

import { linkInbox, parseLink, replyLinks } from './client/links';
import { nativeBridge, type MobileView } from './client/native';
import { frameBridge } from './client/frame';
import { historyFor, readLocal, writeLocal } from './client/history';
import { MESSAGES, type Message } from './client/messages';
import { draft, once, sameWorkspacePath } from './client/reference';
import { Registration } from './client/registration';
import { isTemplateCandidate, openEmptyChat } from './client/vendored-modules/chat-starter/chat-starter';
import { useLatestChatTemplate } from './client/vendored-modules/chat-starter/latest-template';
import { DEFAULTS, SEND, SETUP, WATCH } from './shared/contracts';
import { lines, type Fields } from './shared/protocol';

// Keep full references local to this client, even when a workspace tab is remounted.
const SAVED = new Map<string, Fields>();
const SKILLS = {
  Codex: '$unreal-toolbox:setup-code-graph',
  Claude: '/unreal-toolbox:setup-code-graph',
  Antigravity: '/unreal-toolbox-setup-code-graph',
} as const;

type Props = PluginWorkspacePanelProps & {
  // The plugin instance that owns the composers.
  client: PluginClientContext;

  // Exact worktree selected in the host.
  directory: string;

  // Label selected from the daemon's list.
  target: string;

  // Replace the entire subscription, frame and pending requests.
  restart(label: string, link?: string): void;

  // One pending citation for this subscription only.
  link?: string;

  // Drop the parent copy so remounting cannot replay a consumed reference.
  consumed(): void;
};

function Destination({ id, choose, color }: { id: string; choose(): void; color: string }): ReactElement {
  const title = useAgent(id, (agent) => agent.title ?? agent.provider);
  return (
    <Pressable onPress={choose} style={{ padding: 8 }}>
      <Text style={{ color }}>{title} · {id}</Text>
    </Pressable>
  );
}

function WorkspaceChoice({ id, choose, color }: { id: string; choose(): void; color: string }): ReactElement | null {
  const entry = useWorkspace(id);
  if (!entry) {
    return null;
  }
  return (
    <Pressable onPress={choose} style={{ padding: 8 }}>
      <Text style={{ color }}>{entry.title ?? entry.name} · {entry.directory}</Text>
    </Pressable>
  );
}

function Setup({ workspace, color, finish }: {
  workspace: string;
  color: string;
  finish(result: Message): void;
}): ReactElement {
  const { t } = useTranslation(MESSAGES);
  const connection = useSubscription(SETUP, { workspace }, (result) => {
    finish(typeof result === 'string' ? result : 'failed');
  });
  const hasFailed = connection.status === 'error' || connection.status === 'closed';
  return (
    <View style={{ flexShrink: 1, gap: 6 }}>
      <Text style={{ color }}>{t(hasFailed ? 'failed' : 'local')}</Text>
      <Pressable onPress={() => finish('cancel')}><Text style={{ color }}>{t('cancel')}</Text></Pressable>
    </View>
  );
}

function Panel(props: Props): ReactElement {
  const { workspaceId: workspace, target: selector, client, directory, host, restart, tab, theme: { colors } } = props;
  const { locale, t } = useTranslation(MESSAGES);
  const scope = { workspace, panel: tab.id, target: selector };
  const preference = JSON.stringify([host.id, workspace]);
  const send = useRpc(SEND);
  const readNewChatDefault = useRpc(DEFAULTS);
  const [destinationId, setDestination] = useState(workspace);
  const [choosing, setChoosing] = useState(false);
  const destinationRoot = useWorkspace(destinationId, (item) => item.directory);
  const destinations = useWorkspaces({ hosts: [host.id], where: (item) => !item.archivingAt });
  const workspaceLayout = useWorkspaceLayout(destinationId);
  const paseo = usePaseo();
  const template = useLatestChatTemplate(destinationId, host.id);
  const query = useMemo(() => ({
    hosts: [host.id],
    where: (agent: PluginAgentSnapshot) => isTemplateCandidate(agent, destinationId) && agent.status !== 'closed',
    orderBy: ['lastActivityAt', 'desc'] as const,
  }), [host.id, destinationId]);
  const agents = useAgents(query);
  const [state, setState] = useState<Message>('waiting');
  const [isEditing, setEditing] = useState(false);
  const [needsSetup, setNeedsSetup] = useState(false);
  const [command, setCommand] = useState<string>(SKILLS.Codex);
  const [copyState, setCopyState] = useState<Message>('copySkill');
  const [choices, setChoices] = useState<{ label: string; title: string; selector: string }[]>([]);
  const [binding, setBinding] = useState<Fields>({});
  const activeLabel = useRef(selector);
  const target = String(binding.label ?? selector);
  const pending = useRef(props.link);
  const address = JSON.stringify([host.id, binding.historyId]);
  const [health, setHealth] = useState('');
  const [html, setHtml] = useState('');
  const [symbol, setSymbol] = useState('');
  const [review, setReview] = useState('');
  const [confirm, setConfirm] = useState(false);
  const [busy, setBusy] = useState(false);
  const frame = useRef<HTMLIFrameElement>(null);
  const native = props.layout.platform !== 'web';
  const [sourceAgent, setSourceAgent] = useState('');
  const [session, setSession] = useState('');
  const [mobile, setMobile] = useState<MobileView>({ rows: [], count: 0 });
  const bridge = useRef<ReturnType<typeof frameBridge | typeof nativeBridge> | null>(null);
  const current = useRef<Fields | null>(null);
  const writing = useRef(false);
  const mounted = useRef(true);
  const key = useRef('');
  const rpc = useRef(send);
  rpc.current = send;

  function openPending(): boolean {
    const link = pending.current;
    if (!bridge.current || !link) {
      return false;
    }

    pending.current = undefined;
    props.consumed();
    if (parseLink(link).label !== activeLabel.current) {
      setState('mismatch');
      return true;
    }

    setSymbol(link);
    bridge.current.open({ name: link });
    return true;
  }

  function share(reference: Fields | null): void {
    current.current = reference;
    setDestination(workspace);
    setChoosing(false);
    setReview('');
    if (reference) {
      const text = draft(reference, locale.startsWith('ja'));
      SAVED.set(address, reference);
      setReview(text);
    }
  }

  function receive(message: Fields): void {
    if (!mounted.current) {
      return;
    }
    switch (message.type) {
      case 'skill':
        setNeedsSetup(message.isConfigured === false);
        return;
      case 'reset':
        restart('');
        return;
      case 'choices': {
        const labels = (message.labels as typeof choices).filter((option) =>
          !pending.current || option.label === parseLink(pending.current).label);
        setChoices(labels);
        setState(labels.length ? 'choose' : pending.current ? 'mismatch' : 'unregistered');
        if (!target && labels.length === 1) {
          restart(labels[0].selector);
        }
        return;
      }
      case 'binding':
        key.current = String(message.key);
        activeLabel.current = String(message.label);
        writeLocal(preference, selector);
        setBinding(message);
        setHealth(t('checking'));
        setState(message.files === null ? 'missingDatabase' : 'waiting');
        return;
      case 'health':
        setHealth(t(message.fresh ? 'fresh' : 'stale') + ' · ' + (message.units === 0 ? t('syntaxOnly') : t('units') + ' ' + message.complete + '/' + message.units));
        return;
      case 'unknown':
        setHealth(t('unknown'));
        return;
      case 'ready':
        if (message.label !== activeLabel.current || message.version !== 1 || typeof message.html !== 'string') {
          throw new Error('invalid');
        }
        setHtml(native ? 'native' : message.html);
        return;
      case 'result':
        bridge.current?.receive(message);
        return;
      case 'updated':
        restart(selector);
        return;
      default:
        share(null);
        setHtml('');
        setState(message.type as Message);
    }
  }

  const handler = useRef(receive);
  handler.current = receive;
  const decode = useMemo(() => lines((message) => handler.current(message)), []);
  const connection = useSubscription(WATCH, { ...scope, directory }, (chunk) => {
    try {
      decode(chunk);
    } catch {
      setHtml('');
      share(null);
      setState('failed');
    }
  });

  const offline = connection.status === 'error' || connection.status === 'closed';
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      current.current = null;
    };
  }, []);

  useEffect(() => {
    if (native && html && !offline && !isEditing) {
      setMobile({ rows: [], count: 0 });
      const channel = nativeBridge(
        target,
        binding.engine as string | undefined,
        (line) => rpc.current({ ...scope, key: key.current, line }),
        share,
        (next) => {
          setMobile(next);
          setSourceAgent('');
          if (next.events?.length === 1) {
            setSession('');
          }
        },
        setState,
      );
      bridge.current = channel;
      openPending();
      return () => {
        channel.close();
        bridge.current = null;
        share(null);
      };
    }
    if (!frame.current || !html || offline || isEditing) {
      return;
    }

    const history = historyFor(address, target);
    const previous = history.reopen()?.lookup as Fields | undefined;
    if (!pending.current && previous?.mode === 'declarations') {
      setSymbol((value) => value || String(previous.name));
    }
    const channel = frameBridge(
      frame.current,
      html,
      target,
      binding.engine as string | undefined,
      (locale.startsWith('ja') ? 'ja' : 'en'),
      'system',
      (line) => rpc.current({ ...scope, key: key.current, line }),
      share,
      setState,
      history,
      () => {
        SAVED.delete(address);
        setSymbol('');
      },
      setSourceAgent,
      openPending,
    );
    bridge.current = channel;
    return () => {
      channel.close();
      bridge.current = null;
      share(null);
    };
  }, [html, offline, locale, isEditing]);

  async function append(destination?: string): Promise<void> {
    const reference = current.current;
    if (writing.current || !review || !reference || offline) {
      return;
    }
    writing.current = true;
    setBusy(true);
    let failure: Message = 'destinationChanged';
    try {
      const latest = await paseo.workspaces.ref(destinationId).refresh();
      // The daemon returns native Windows separators; the client snapshot uses forward slashes.
      if (
        !destinationRoot ||
        !sameWorkspacePath(latest?.workspaceDirectory, destinationRoot) ||
        current.current !== reference
      ) {
        throw new Error('invalid');
      }
      failure = 'unavailable';
      const chat = { paseo, workspaceLayout, composers: client.composers.bind(client), readNewChatDefault };
      const id = destination ?? (await openEmptyChat(chat, destinationId, destinationRoot, template)).agentId;
      const refreshed = await paseo.agents.ref(id).refresh();
      if (refreshed?.agent.workspaceId !== destinationId || refreshed.agent.id !== id || refreshed.agent.status === 'closed') {
        throw new Error('invalid');
      }

      failure = 'composerUnavailable';
      const write = once(review, () => mounted.current && current.current === reference);
      const composers = client.composers({ agentId: id });
      const text = write(() => composers);
      share(null);
      setState('done');
      if (destinationId !== workspace) {
        props.navigation?.openWorkspace({ workspaceId: destinationId, serverId: host.id });
      }
      void composers[0].focus({ selection: { start: text.length, end: text.length } }).catch(() => undefined);
    } catch {
      setState(failure);
    } finally {
      writing.current = false;
      setBusy(false);
    }
  }

  function action(title: string, click: () => void): ReactElement {
    return (
      <Pressable onPress={click} disabled={busy} style={{ backgroundColor: colors.surface2, padding: 8, borderRadius: 6 }}>
        <Text style={{ color: colors.foreground }}>{title}</Text>
      </Pressable>
    );
  }

  function update(): void {
    share(null);
    setHtml('');
    setConfirm(false);
    setState('updating');
    void send({ ...scope, key: key.current, line: 'index' }).then((accepted) => {
      if (!accepted) {
        setState('denied');
      }
    }).catch(() => setState('offline'));
  }

  const hint = needsSetup && (
    <View style={{ backgroundColor: colors.surface0, padding: 10, gap: 6 }}>
      <Text style={{ color: colors.foreground }}>{t('setupHint')}</Text>
      <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6 }}>
        {Object.entries(SKILLS).map(([provider, skill]) => (
          <View key={provider}>{action((command === skill ? '✓ ' : '') + provider, () => {
            setCommand(skill);
            setCopyState('copySkill');
          })}</View>
        ))}
      </View>
      <View style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 6 }}>
        <Text selectable style={{ color: colors.foreground }}>{command}</Text>
        {action(t(copyState), () => {
          void copyText(command).then(() => setCopyState('copied')).catch(() => setCopyState('unavailable'));
        })}
      </View>
    </View>
  );
  if (isEditing || state === 'unregistered') {
    return <Registration {...props} hint={hint} close={() => restart(selector)} />;
  }

  const saved = SAVED.get(address);
  const mobileChannel = bridge.current && 'select' in bridge.current ? bridge.current : null;
  function rows(ids: unknown[], incoming = false): ReactElement[] {
    return ids.map((entry) => {
      const id = Number(typeof entry === 'object' && entry ? (entry as Fields).id : entry);
      const row = mobile.rows[id];
      if (!row) {
        return <View key={id} />;
      }
      const name = String(incoming ? row.caller || row.name : (row.clang as Fields)?.name || row.name);
      return (
        <Pressable
          accessibilityRole="button"
          key={id}
          disabled={mobile.pending}
          onPress={() => mobileChannel?.select(id)}
          style={{ backgroundColor: mobile.selected === id ? colors.surface2 : colors.surface1, padding: 12,
            borderRadius: 8, gap: 4 }}
        >
          <Text style={{ color: colors.foreground, fontWeight: '600' }}>{name}</Text>
          <Text style={{ color: colors.foregroundMuted }}>
            {String(row.path).split(/[\\/]/).pop()}:{String(row.line)} · {String(row.resolution || row.kind)}
          </Text>
        </Pressable>
      );
    });
  }
  const japanese = locale.startsWith('ja');
  const origin = destinationId === workspace && agents.find((agent) =>
    agent.id === sourceAgent && agent.hostId === host.id);
  const graph = mobile.graph;
  const outgoing = (graph?.byDefinition as Fields)?.[String(mobile.selected)] ?? graph?.outgoing;
  return (
    <View style={{ flex: 1, backgroundColor: colors.surface0, padding: 6, gap: 6 }}>
      {hint}
      {html && !offline && origin && props.navigation && (
        <View style={{ flexDirection: 'row', alignItems: 'center' }}>
          <Text style={{ color: colors.foreground }}>{japanese ? '調査チャットを開く' : 'Open investigation'}</Text>
          <Destination id={origin.id} color={colors.foreground}
            choose={async () => {
              const latest = await paseo.agents.ref(origin.id).refresh().catch(() => undefined);
              if (
                mounted.current && latest?.agent.id === origin.id &&
                latest.agent.workspaceId === workspace && latest.agent.status !== 'closed'
              ) {
                props.navigation?.openAgent({ agentId: origin.id, serverId: host.id });
              } else {
                setSourceAgent('');
              }
            }} />
        </View>
      )}
      <View style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 6 }}>
        <Text selectable style={{ color: colors.foreground }}>{target} {t(offline ? 'offline' : state)}</Text>
        {typeof binding.files === 'number' && (
          <Text style={{ color: colors.foregroundMuted }}>{t('files')} {binding.files} · {health}</Text>
        )}
        {choices.map((option) => (
          <View key={option.selector}>{action(option.title, () => restart(option.selector, pending.current))}</View>
        ))}
        {state !== 'updating' && action('⚙ ' + t('setup'), () => setEditing(true))}
        {state !== 'updating' && action(t('reconnect'), () => restart(selector))}
        {target && state !== 'updating' ? action(t('switch'), () => restart('')) : null}
        {saved && html && action(t('restore'), () => bridge.current?.open(saved))}
        {binding.allowIndex === true && !offline && state !== 'updating' && action(t('update'), () => setConfirm(true))}
      </View>
      {html && !offline ? (
        <View style={{ flexDirection: 'row', gap: 6 }}>
          <TextInput
            autoCorrect={false}
            autoCapitalize="none"
            accessibilityLabel={t('search')}
            placeholder="Class::Method"
            placeholderTextColor={colors.foregroundMuted}
            style={{ flex: 1, color: colors.foreground, backgroundColor: colors.surface1, padding: 8, borderRadius: 6 }}
            value={symbol}
            maxLength={2048}
            onChangeText={setSymbol}
            onSubmitEditing={() => bridge.current?.open({ name: symbol.trim() })}
          />
          {action(t('search'), () => bridge.current?.open({ name: symbol.trim() }))}
        </View>
      ) : null}
      {confirm && (
        <View style={{ gap: 4 }}>
          <Text selectable style={{ color: colors.foreground }}>{directory} · {target}</Text>
          {action(t('confirm'), update)}
          {action(t('cancel'), () => setConfirm(false))}
        </View>
      )}
      {review && !offline ? (
        <ScrollView style={{ maxHeight: '55%' }} contentContainerStyle={{ gap: 6 }}>
          <Text style={{ color: colors.foreground }}>{t('review')} · {host.label} · {destinationRoot}</Text>
          <Text selectable style={{ color: colors.foreground, padding: 8, backgroundColor: colors.surface1 }}>{review}</Text>
          {action(japanese ? '検索名・ハッシュ・位置の付加を切替' : 'Toggle query, hash and position', () => {
            if (current.current) {
              try {
                setReview(draft(current.current, japanese, !review.includes('&hash=')));
              } catch {
                setState('reselect');
              }
            }
          })}
          {action(t('cancel'), () => share(null))}
          {action(t('copy'), () => {
            void copyText(review).then(() => setState('copied')).catch(() => setState('unavailable'));
          })}
          {action(t('workspace'), () => setChoosing(!choosing))}
          {choosing && destinations.map(({ id }) => (
            <WorkspaceChoice
              key={id}
              id={id}
              color={colors.foreground}
              choose={() => {
                if (!writing.current) {
                  setDestination(id);
                  setChoosing(false);
                }
              }}
            />
          ))}
          {!choosing && destinationRoot && action(t('newChat'), () => void append())}
          {!choosing && agents.map(({ id }) => (
            <Destination key={id} id={id} choose={() => void append(id)} color={colors.foreground} />
          ))}
        </ScrollView>
      ) : null}
      {html && !offline && native ? (
        <ScrollView style={{ flex: 1 }} contentContainerStyle={{ gap: 8 }} keyboardShouldPersistTaps="handled">
          <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6 }}>
            {action(japanese ? '探索履歴' : 'AI activity', () => {
              setSession('');
              setSourceAgent('');
              mobileChannel?.activity();
            })}
            {action(japanese ? '呼び出し' : 'Calls', () => mobileChannel?.open({ name: symbol, mode: 'calls' }))}
            {action(japanese ? '関連' : 'Related', () => mobileChannel?.open({ name: symbol, mode: 'related' }))}
          </View>
          {mobile.events && (
            <View style={{ gap: 6 }}>
              {Boolean(session) && action(japanese ? '全セッション' : 'All sessions', () => {
                setSession('');
                setSourceAgent('');
              })}
              {!mobile.events.length && <Text style={{ color: colors.foregroundMuted }}>
                {japanese ? '履歴なし、または閲覧不可' : 'No activity or access disabled'}
              </Text>}
              {mobile.events.filter((event) => !session || event.session === session).map((event) => (
                <View key={String(event.id)} style={{ gap: 4, padding: 6, backgroundColor: colors.surface1 }}>
                  <Text style={{ color: colors.foregroundMuted }}>
                    {new Date(Number(event.time)).toLocaleString()} · {String(event.status)}
                  </Text>
                  {action((String(event.session).startsWith('connection-') ?
                    (japanese ? '接続単位' : 'Connection') : String(event.title || event.client || 'MCP')) + ' · ' + String(event.session).slice(-10), () => {
                    setSession(String(event.session));
                    setSourceAgent(event.agent === event.session ? String(event.agent || '') : '');
                  })}
                  {Boolean(event.name) && action(String(event.name), () => {
                    setSymbol(String(event.name));
                    mobileChannel?.open({ name: event.name });
                  })}
                </View>
              ))}
            </View>
          )}
          <Text style={{ color: colors.foregroundMuted }}>
            {mobile.pending ? t('waiting') : mobile.lookup ?
              String(mobile.lookup.name) + ' · ' + mobile.count + ' · ' + mobile.status : 'Class::Method'}
          </Text>
          {Boolean(mobile.source) && (
            <View style={{ padding: 10, gap: 8, backgroundColor: colors.surface1 }}>
              <ScrollView horizontal>
                <Text selectable style={{ color: colors.foreground, fontFamily: 'monospace' }}>{mobile.source}</Text>
              </ScrollView>
              {mobile.reference && action(t('review'), () => mobileChannel?.review())}
              {mobile.reference && action(japanese ? 'シンボルを探索' : 'Explore symbol', () => {
                const row = mobile.rows[Number(mobile.selected)];
                const name = String((row.clang as Fields)?.name || mobile.reference?.name);
                setSymbol(name);
                mobileChannel?.open({ name });
              })}
            </View>
          )}
          {graph && <Text style={{ color: colors.foreground }}>{japanese ? '呼び出し元 ↓' : 'Callers ↓'}</Text>}
          {rows(Array.isArray(graph?.incoming) ? graph.incoming : [], true)}
          {graph && <Text style={{ color: colors.foreground }}>{String(graph.name)}</Text>}
          {rows(mobile.rows.slice(0, mobile.count).map((_, index) => index))}
          {graph && <Text style={{ color: colors.foreground }}>{japanese ? '↓ 呼び出し先' : '↓ Callees'}</Text>}
          {rows(Array.isArray(outgoing) ? outgoing : [])}
        </ScrollView>
      ) : html && !offline ? (
        <iframe ref={frame} sandbox="allow-scripts" title="Code Graph" style={{ width: '100%', flex: 1, border: 0 }} />
      ) : null}
    </View>
  );
}

/** Native clients render structured results only. Web clients require a sandboxed frame. */
export default function contribute(client: PluginClientContext): () => void {
  const inbox = linkInbox();
  client.addWorkspacePanel({
    params: z.object({ request: z.number().optional() }),
    id: 'code-graph',
    title: 'Code Graph',
    locations: ['workspace', 'explorer'],
    minWidth: 300,
    icon: 'Network',
    Component(props) {
      const directory = useWorkspace(props.workspaceId, (workspace) => workspace.directory);
      const { t } = useTranslation(MESSAGES);
      const scope = JSON.stringify([props.host.id, props.workspaceId, directory]);
      const [menu, setMenu] = useState<{ scope: string; links: string[] }>();
      useEffect(() => {
        const token = props.params.request;
        if (directory && token) {
          const links = inbox.take(scope, props.tab.id, token);
          if (links) {
            setMenu({ scope, links });
          }
        }
      }, [scope, directory, props.tab.id, props.params.request, props.revision]);

      const [session, setSession] = useState<{ target: string; revision: number; link?: string; scope: string }>(() => ({
        scope,
        target: readLocal(JSON.stringify([props.host.id, props.workspaceId])),
        revision: 0,
      }));
      if (
        props.layout.platform === 'web' && (
        typeof document === 'undefined' ||
        typeof MessageChannel === 'undefined' ||
        !('srcdoc' in document.createElement('iframe')))
      ) {
        return <Text style={{ color: props.theme.colors.foreground }}>{t('unsupported')}</Text>;
      }

      if (!directory) {
        return <Text style={{ color: props.theme.colors.foreground }}>{t('offline')}</Text>;
      }

      const style = { padding: 12, color: props.theme.colors.foreground };
      return (
        <View style={{ flex: 1 }}>
          {menu?.scope === scope && (
            <ScrollView keyboardShouldPersistTaps="handled">
              <Text style={style}>{t(menu.links.length ? 'links' : 'emptyLinks')}</Text>
              {menu.links.map((link) => {
                const data = parseLink(link);
                return (
                  <Pressable key={link} accessibilityRole="button" onPress={() => {
                    setSession({ target: data.label, revision: session.revision + 1, scope, link });
                    setMenu(undefined);
                  }}>
                    <Text style={style}>
                      {data.label} · {data.name ?? '#' + data.id} · {data.mode ?? data.batch}
                      {data.hash && ' · ' + data.line + ':' + data.column + ' · ' + data.hash.slice(0, 10)}
                    </Text>
                  </Pressable>
                );
              })}
              <Pressable accessibilityRole="button" onPress={() => setMenu(undefined)}>
                <Text style={style}>{t('cancel')}</Text>
              </Pressable>
            </ScrollView>
          )}
          <View style={{ flex: 1, display: menu?.scope === scope ? 'none' : 'flex' }}>
            <Panel
              {...props}
              key={JSON.stringify([props.host.id, props.workspaceId, directory, session.revision])}
              client={client}
              directory={directory}
              target={session.scope === scope ? session.target : ''}
              link={session.scope === scope ? session.link : undefined}
              consumed={() => setSession((old) => (old === session ? { ...old, link: undefined } : old))}
              restart={(target, link) => setSession((old) => ({ target, link, scope, revision: old.revision + 1 }))}
            />
          </View>
        </View>
      );
    },
  });
  client.addCommandCenterItem({
    id: 'open-ucg-link',
    title: MESSAGES.message('links'),
    icon: 'Network',
    context: 'agent',
    async onSelect({ agent, workspace, workspaceLayout, paseo }) {
      if (agent.hostId !== workspace.hostId || agent.workspaceId !== workspace.id) {
        return;
      }

      const scope = JSON.stringify([workspace.hostId, workspace.id, workspace.directory]);
      const timeline = paseo.agents.ref(agent.id).timeline;
      const page = await timeline.refetch({ direction: 'tail', limit: 100 }).catch(() => undefined);
      const links = (!page || page.error || page.staleCursor ? [] : replyLinks(page.entries.flatMap(({ item }) =>
        item.type === 'assistant_message' ? [item.text] : []).reverse()));
      inbox.deliver(scope, links, (request) =>
        workspaceLayout.open({ panelId: 'code-graph', params: { request } }).tabId);
    },
  });
  client.addCommandCenterItem({
    id: 'open-code-graph',
    title: MESSAGES.message('open'),
    icon: 'Network',
    context: 'workspace',
    onSelect({ openPanel }) {
      openPanel('code-graph');
    },
  });
  client.addCommandCenterItem({
    id: 'sidebar-code-graph',
    title: MESSAGES.message('sidebar'),
    icon: 'Network',
    context: 'workspace',
    onSelect({ openPanel }) {
      openPanel('code-graph', { location: 'explorer' });
    },
  });
  client.addSettingsScreen({
    id: 'indexes',
    title: 'Code Graph',
    icon: 'Network',
    Component({ host, theme: { colors } }) {
      const { t } = useTranslation(MESSAGES);
      const entries = useWorkspaces({ hosts: [host.id], where: (entry) => !entry.archivingAt });
      const [workspace, choose] = useState('');
      const [notice, setNotice] = useState<Message | null>(null);
      return (
        <ScrollView contentContainerStyle={{ padding: 16, gap: 8 }}>
          <Text style={{ color: colors.foreground }}>{t('setup')} · {host.label}</Text>
          {notice && <Text style={{ color: colors.foreground }}>{t(notice)}</Text>}
          {workspace ? (
            <Setup workspace={workspace} color={colors.foreground} finish={(result) => {
              choose('');
              setNotice(result === 'cancel' ? null : result);
            }} />
          ) : entries.map(({ id }) => (
            <WorkspaceChoice key={id} id={id} color={colors.foreground} choose={() => {
              setNotice(null);
              choose(id);
            }} />
          ))}
        </ScrollView>
      );
    },
  });
  return () => SAVED.clear();
}
