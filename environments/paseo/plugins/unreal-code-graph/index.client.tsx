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

import { frameBridge } from './client/frame';
import { historyFor, readLocal, writeLocal } from './client/history';
import { MESSAGES, type Message } from './client/messages';
import { draft, once } from './client/reference';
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
  restart(label: string): void;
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
  const { workspaceId: workspace, target, client, directory, host, restart, tab, theme: { colors } } = props;
  const { locale, t } = useTranslation(MESSAGES);
  const scope = { workspace, panel: tab.id, target };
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
  const [choices, setChoices] = useState<string[]>([]);
  const [binding, setBinding] = useState<Fields>({});
  const address = JSON.stringify([host.id, binding.historyId]);
  const [health, setHealth] = useState('');
  const [html, setHtml] = useState('');
  const [symbol, setSymbol] = useState('');
  const [review, setReview] = useState('');
  const [confirm, setConfirm] = useState(false);
  const [busy, setBusy] = useState(false);
  const frame = useRef<HTMLIFrameElement>(null);
  const bridge = useRef<ReturnType<typeof frameBridge> | null>(null);
  const current = useRef<Fields | null>(null);
  const writing = useRef(false);
  const mounted = useRef(true);
  const key = useRef('');
  const rpc = useRef(send);
  rpc.current = send;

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
        const labels = message.labels as string[];
        setChoices(labels);
        setState(labels.length ? 'choose' : 'unregistered');
        if (!target && labels.length === 1) {
          restart(labels[0]);
        }
        return;
      }
      case 'binding':
        key.current = String(message.key);
        writeLocal(preference, target);
        setBinding(message);
        setHealth(t('checking'));
        setState(message.files === null ? 'missingDatabase' : 'waiting');
        return;
      case 'health':
        setHealth(t(message.fresh ? 'fresh' : 'stale') + ' · ' + t('units') + ' ' + message.complete + '/' + message.units);
        return;
      case 'unknown':
        setHealth(t('unknown'));
        return;
      case 'ready':
        if (message.label !== target || message.version !== 1 || typeof message.html !== 'string') {
          throw new Error('invalid');
        }
        setHtml(message.html);
        return;
      case 'result':
        bridge.current?.receive(message);
        return;
      case 'updated':
        restart(target);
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
  const connection = useSubscription(WATCH, scope, (chunk) => {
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
    if (!frame.current || !html || offline || isEditing) {
      return;
    }

    const history = historyFor(address, target);
    const previous = history.reopen()?.lookup as Fields | undefined;
    if (previous?.mode === 'declarations') {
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
    try {
      const latest = await paseo.workspaces.ref(destinationId).refresh();
      // The daemon returns native Windows separators; the client snapshot uses forward slashes.
      if (
        !destinationRoot ||
        latest?.workspaceDirectory.replaceAll('\\', '/') !== destinationRoot.replaceAll('\\', '/') ||
        current.current !== reference
      ) {
        throw new Error('invalid');
      }
      const chat = { paseo, workspaceLayout, composers: client.composers.bind(client), readNewChatDefault };
      const id = destination ?? (await openEmptyChat(chat, destinationId, destinationRoot, template)).agentId;
      const refreshed = await paseo.agents.ref(id).refresh();
      if (refreshed?.agent.workspaceId !== destinationId || refreshed.agent.id !== id || refreshed.agent.status === 'closed') {
        throw new Error('invalid');
      }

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
      setState('unavailable');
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
    return <Registration {...props} hint={hint} close={() => restart(target)} />;
  }

  const saved = SAVED.get(address);
  return (
    <View style={{ flex: 1, backgroundColor: colors.surface0, padding: 6, gap: 6 }}>
      {hint}
      <View style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 6 }}>
        <Text selectable style={{ color: colors.foreground }}>{target} {t(offline ? 'offline' : state)}</Text>
        {typeof binding.files === 'number' && (
          <Text style={{ color: colors.foregroundMuted }}>{t('files')} {binding.files} · {health}</Text>
        )}
        {choices.map((label) => <View key={label}>{action(label, () => restart(label))}</View>)}
        {state !== 'updating' && action('⚙ ' + t('setup'), () => setEditing(true))}
        {state !== 'updating' && action(t('reconnect'), () => restart(target))}
        {target && state !== 'updating' ? action(t('switch'), () => restart('')) : null}
        {saved && html && action(t('restore'), () => bridge.current?.open(saved))}
        {binding.allowIndex === true && !offline && state !== 'updating' && action(t('update'), () => setConfirm(true))}
      </View>
      {html && !offline ? (
        <View style={{ flexDirection: 'row', gap: 6 }}>
          <TextInput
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
      {html && !offline ? (
        <iframe ref={frame} sandbox="allow-scripts" title="Code Graph" style={{ width: '100%', flex: 1, border: 0 }} />
      ) : null}
    </View>
  );
}

/** Register a workspace tab. Native clients without an isolated web frame never request the DB. */
export default function contribute(client: PluginClientContext): () => void {
  client.addWorkspacePanel({
    id: 'code-graph',
    title: 'Code Graph',
    locations: ['workspace', 'explorer'],
    minWidth: 420,
    icon: 'Network',
    Component(props) {
      const directory = useWorkspace(props.workspaceId, (workspace) => workspace.directory);
      const { t } = useTranslation(MESSAGES);
      const [session, setSession] = useState(() => ({
        target: readLocal(JSON.stringify([props.host.id, props.workspaceId])),
        revision: 0,
      }));
      if (
        props.layout.platform !== 'web' ||
        typeof document === 'undefined' ||
        typeof MessageChannel === 'undefined' ||
        !('srcdoc' in document.createElement('iframe'))
      ) {
        return <Text style={{ color: props.theme.colors.foreground }}>{t('unsupported')}</Text>;
      }

      if (!directory) {
        return <Text style={{ color: props.theme.colors.foreground }}>{t('offline')}</Text>;
      }

      return (
        <Panel
          {...props}
          key={JSON.stringify([props.host.id, props.workspaceId, directory, session.revision])}
          client={client}
          directory={directory}
          target={session.target}
          restart={(target) => setSession((old) => ({ target, revision: old.revision + 1 }))}
        />
      );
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
