import type { PluginAgentSnapshot } from '@getpaseo/plugin';
import {
  type PluginTimelineItemProps,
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
import { copyText, Markdown } from '@getpaseo/plugin/client/ui';
import { useEffect, useMemo, useRef, useState, type ReactElement } from 'react';
import { Platform, Pressable, ScrollView, Text, TextInput, View } from 'react-native';
import { z } from 'zod';

import { CitationCards } from './client/vendored-modules/graph-citations/cards';
import { citationKey, displayText } from './client/vendored-modules/graph-citations/links';
import { linkInbox, parseLink, replyLinks } from './client/links';
import { nativeBridge, type MobileView } from './client/native';
import { Comparison, receiveComparison, type ComparisonState } from './client/comparison';
import { neighborName } from './client/difference';
import { Graph, type NodeMenu } from './client/graph';
import { historyFor, readLocal, writeLocal } from './client/history';
import { MESSAGES, type Message } from './client/messages';
import { draft, once, sameWorkspacePath } from './client/reference';
import { Registration } from './client/registration';
import { isTemplateCandidate, openEmptyChat } from './client/vendored-modules/chat-starter/chat-starter';
import { useLatestChatTemplate } from './client/vendored-modules/chat-starter/latest-template';
import { openFileTab } from './client/vendored-modules/file-tab/open-file-tab';
import { DEFAULTS, EDITORS, SEND, SETUP, WATCH, type EditorId } from './shared/contracts';
import { snapshot, symbolName } from './shared/history';
import { lines, type Fields } from './shared/protocol';

// Keep full references local to this client, even when a workspace tab is remounted.
const SAVED = new Map<string, Fields>();
const SKILLS = {
  Codex: '$unreal-toolbox:setup-code-graph',
  Claude: '/unreal-toolbox:setup-code-graph',
  Antigravity: '/unreal-toolbox-setup-code-graph',
} as const;

/** A phone cannot show the PC's editor, whether it runs the app or a browser. */
function isPhone(): boolean {
  return Platform.OS !== 'web' || /Android|iPhone|iPad|Mobile/i.test(globalThis.navigator?.userAgent ?? '');
}

type Props = PluginWorkspacePanelProps & {
  // The plugin instance that owns the composers.
  client: PluginClientContext;

  // Exact worktree selected in the host.
  directory: string;

  // Label selected from the daemon's list.
  target: string;

  // Replace the entire subscription and pending requests.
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
  const ownLayout = useWorkspaceLayout(workspace);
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
  const refreshTarget = useRef<string | undefined>(undefined);
  const isRefreshing = useRef(false);
  const [hasRefreshError, setRefreshError] = useState(false);
  const address = JSON.stringify([host.id, binding.historyId]);
  const shared = useRef<ReturnType<typeof snapshot> | undefined>(undefined);
  const [recent, setRecent] = useState<ReturnType<typeof snapshot>>();
  const [follow, setFollow] = useState(false);
  const [incoming, setIncoming] = useState<Fields>();
  const [typing, setTyping] = useState(false);
  const [historyError, setHistoryError] = useState(false);
  const [health, setHealth] = useState('');
  const [connected, setConnected] = useState(false);
  const [drawer, setDrawer] = useState('');
  const [menu, setMenu] = useState<NodeMenu>();
  const [highlight, setHighlight] = useState(0);
  const [size, setSize] = useState({ width: 0, height: 0 });
  const container = useRef<View>(null);
  const [symbol, setSymbol] = useState('');
  const [review, setReview] = useState('');
  const [confirm, setConfirm] = useState(false);
  const [busy, setBusy] = useState(false);
  const [sourceAgent, setSourceAgent] = useState('');
  const [session, setSession] = useState('');
  const [mobile, setMobile] = useState<MobileView>({ rows: [], count: 0 });
  const [playing, setPlaying] = useState(false);
  const [comparison, setComparison] = useState<ComparisonState>();
  const lastComparison = useRef(0);
  useEffect(() => {
    if (!playing || drawer !== 'activity' || !mobile.events) {
      return;
    }
    const next = [...mobile.events].reverse().find((entry) =>
      (!session || entry.session === session) && Number(entry.id) > highlight);
    if (!next) {
      setPlaying(false);
      return;
    }
    const timer = setTimeout(() => setHighlight(Number(next.id)), 1200);
    return () => clearTimeout(timer);
  }, [playing, drawer, session, highlight, mobile.events]);
  const bridge = useRef<ReturnType<typeof nativeBridge> | null>(null);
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

    const data = parseLink(link);
    if (data.batch) {
      setDrawer('activity');
    }
    setSymbol(data.name || link);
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

  function requestComparison(name: string, request: { type: 'baselines' } | { type: 'compare'; baseline: string }): void {
    const number = ++lastComparison.current;
    const baseline = (request.type === 'compare' ? request.baseline : undefined);
    setComparison((last) => ({ request: number, name, baselines: last?.baselines, baseline, isPending: true, hasFailed: false }));
    const line = JSON.stringify({ ...request, request: number, ...(baseline ? { name } : {}) });
    const fail = (): void => setComparison((last) => receiveComparison(last, { request: number, hasFailed: true }));
    void rpc.current({ ...scope, key: key.current, line }).then((isAccepted) => {
      if (!isAccepted) {
        fail();
      }
    }).catch(fail);
  }

  /** Continue with the first baseline, which is a frozen index when there is one. */
  function showBaselines(message: Fields): void {
    const next = receiveComparison(comparison, message);
    setComparison(next);
    if (next && next !== comparison && Array.isArray(message.baselines) && next.baselines?.length) {
      requestComparison(next.name, { type: 'compare', baseline: next.baselines[0] });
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
      case 'history': {
        setHistoryError(!!message.unavailable);
        if (message.unavailable) {
          return;
        }

        const state = snapshot(message, activeLabel.current);
        if (message.cleared) {
          historyFor(address, activeLabel.current).clear();
          SAVED.delete(address);
        }

        // WATCH delivers the initial snapshot before ready. An explicit citation always wins.
        shared.current = (message.initial && !message.saved ? undefined : state);
        setRecent(shared.current);
        if (message.moved || message.cleared || message.initial) {
          setIncoming(follow && message.remote && message.moved ? state.position : undefined);
        }
        return;
      }
      case 'health':
        setHealth(t(message.fresh ? 'fresh' : 'stale') + ' · ' + (message.units === 0 ? t('syntaxOnly') : t('units') + ' ' + message.complete + '/' + message.units));
        return;
      case 'unknown':
        setHealth(t('unknown'));
        return;
      case 'ready':
        if (message.label !== activeLabel.current || message.version !== 1 || message.dataOnly !== true) {
          throw new Error('invalid');
        }
        setConnected(true);
        return;
      case 'editor':
        setState(message.isOpened === true ? 'openedEditor' : 'editorFailed');
        return;
      case 'comparison':
        showBaselines(message);
        return;
      case 'result':
        bridge.current?.receive(message);
        return;
      case 'updated':
        restart(selector, refreshTarget.current);
        return;
      default:
        if (isRefreshing.current) {
          isRefreshing.current = false;
          setRefreshError(true);
        }
        share(null);
        setConnected(false);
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
      setConnected(false);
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
    if (!connected || offline || isEditing) {
      return;
    }

    const history = historyFor(address, target);
    const channel = nativeBridge(
      target,
      binding.engine as string | undefined,
      (line) => rpc.current({ ...scope, key: key.current, line }),
      share,
      (next) => {
        setMobile(next);
        // History, activity and links navigate the graph, which the comparison would cover.
        if (next.pending) {
          setComparison(undefined);
        }

        if (next.lookup && !next.pending) {
          setSymbol(String(next.lookup.name));
        }
      },
      setState,
      history,
    );
    bridge.current = channel;
    const saved = shared.current;
    const last = (saved ? saved.position ?? saved.items[0] : history.reopen());
    if (!openPending() && last) {
      channel.open(last, true);
    }
    return () => {
      channel.close();
      bridge.current = null;
      share(null);
    };
  }, [connected, offline, isEditing, address, target, locale]);

  // External watchers can refresh this DB without a panel event. Replay only a blocked pin, read-only.
  useEffect(() => {
    const link = mobile.retryLink;
    if (
      !link || mobile.status !== 'stale' || mobile.pending || !connected || offline ||
      typing || drawer || review || menu || busy || isEditing || incoming || comparison
    ) {
      return;
    }

    const timer = setTimeout(() => bridge.current?.open({ name: link }, true), 30000);
    return () => clearTimeout(timer);
  }, [mobile, connected, offline, typing, drawer, review, menu, busy, isEditing, incoming, comparison]);

  // Never interrupt a draft, menu, activity inspection or an outstanding local request.
  useEffect(() => {
    if (!incoming || !follow || offline || !connected || mobile.pending || typing ||
      drawer || review || menu || busy || isEditing || comparison || !bridge.current) {
      return;
    }

    setIncoming(undefined);
    bridge.current.open(incoming, true);
  }, [incoming, follow, connected, offline, mobile.pending, typing, drawer, review, menu, busy, isEditing, comparison]);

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
    if (isRefreshing.current || binding.allowIndex !== true || offline) {
      return;
    }

    isRefreshing.current = true;
    refreshTarget.current = mobile.retryLink;
    setRefreshError(false);
    setDrawer('');
    share(null);
    setConnected(false);
    setConfirm(false);
    setState('updating');
    void send({ ...scope, key: key.current, line: 'index' }).then((accepted) => {
      if (!accepted) {
        isRefreshing.current = false;
        setRefreshError(true);
        setState('denied');
      }
    }).catch(() => {
      isRefreshing.current = false;
      setState('offline');
    });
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
  const japanese = locale.startsWith('ja');
  const origin = destinationId === workspace && agents.find((agent) =>
    agent.id === sourceAgent && agent.hostId === host.id);
  const history = historyFor(address, target);
  const channel = bridge.current;
  const color = colors.foreground;
  const muted = colors.foregroundMuted;
  const available = connected && !offline;
  const compact = size.width < 640;
  const events = (mobile.events ?? []).filter((event) => !session || event.session === session);
  const marks = new Map<string, number>();
  if (drawer === 'activity' || highlight) {
    [...events].reverse().forEach((event, index) => {
      if (event.name && (!highlight || Number(event.id) <= highlight)) {
        marks.set(String(event.name), index + 1);
      }
    });
  }

  function close(): void {
    setDrawer('');
    setMenu(undefined);
    setSourceAgent('');
    setConfirm(false);
    setPlaying(false);
    if (review) {
      share(null);
    }
  }

  function open(name: string, mode = 'declarations'): void {
    if (mobile.pending || !name.trim()) {
      return;
    }
    close();
    setComparison(undefined);
    setIncoming(undefined);
    setHighlight(0);
    setSymbol(name);
    if (name.startsWith('ucg://v1/activity?')) {
      setDrawer('activity');
      setSession('');
    }
    channel?.open({ name, mode });
  }

  function compare(name: string): void {
    const symbolToCompare = neighborName(name.trim());
    if (!symbolToCompare || symbolToCompare.startsWith('ucg:')) {
      return;
    }

    close();
    setIncoming(undefined);
    requestComparison(symbolToCompare, (comparison?.baseline ?
      { type: 'compare', baseline: comparison.baseline } :
      { type: 'baselines' }));
  }

  // A pasted link is not a name. Use the selected row, which also keeps its scope.
  const comparedName = (symbol.startsWith('ucg:') ? String(mobile.rows[mobile.selected ?? 0]?.name ?? '') : symbol);
  const editors = (isPhone() ? [] : (binding.editors ?? []) as EditorId[]);

  /** Name the row only. The daemon looks up its path. */
  function openEditor(editor: EditorId, id: number): void {
    close();
    const line = JSON.stringify({ type: 'editor', editor, generation: mobile.generation, id });
    void send({ ...scope, key: key.current, line }).then((isAccepted) => {
      if (!isAccepted) {
        setState('editorFailed');
      }
    }).catch(() => setState('editorFailed'));
  }

  function openFile(id: number): void {
    close();
    const row = mobile.rows[id];
    try {
      openFileTab(ownLayout, directory, String(row.path), Number(row.line));
    } catch {
      setState('editorFailed');
    }
  }

  const title = review ? t('review') : menu ? menu.name :
    drawer === 'settings' ? (japanese ? '索引と接続' : 'Index and connection') :
    drawer === 'activity' ? (japanese ? 'AI の探索履歴' : 'AI activity') :
    (japanese ? '検索履歴' : 'Recent searches');
  const width = Math.min(size.width - 12, review ? 490 : menu ? 300 : 370);
  const popup = Boolean(review || menu || drawer);
  return (
    <View ref={container} style={{ flex: 1, backgroundColor: colors.surface0, position: 'relative' }}
      onLayout={(event) => {
        const { width, height } = event.nativeEvent.layout;
        setSize({ width, height });
      }}>
      {!available ? (
        <ScrollView contentContainerStyle={{ gap: 10, padding: 12 }}>
          {hint}
          <Text style={{ color }}>{t(offline ? 'offline' : state)}</Text>
          {choices.map((option) => (
            <View key={option.selector}>{action(option.title, () => restart(option.selector, pending.current))}</View>
          ))}
          {hasRefreshError && !offline && binding.allowIndex === true && action(t('retryUpdate'), update)}
          {state !== 'updating' && action(t('reconnect'), () => restart(selector, refreshTarget.current))}
          {state !== 'updating' && action(t('setup'), () => setEditing(true))}
        </ScrollView>
      ) : (
        <>
          <View style={{ flexDirection: 'row', alignItems: 'center', padding: 6, gap: 4 }}>
            {action('◷', () => setDrawer('recent'))}
            <TextInput autoCorrect={false} autoCapitalize="none" accessibilityLabel={t('search')}
              placeholder={japanese ? 'シンボルまたはリンク' : 'Symbol or link'} placeholderTextColor={muted}
              style={{ flex: 1, minWidth: 0, color, backgroundColor: colors.surface1, padding: 9, borderRadius: 7 }}
              value={symbol} maxLength={8192} onChangeText={(value) => { setSymbol(value); setIncoming(undefined); }}
              onFocus={() => setTyping(true)} onBlur={() => setTyping(false)} returnKeyType="search"
              onSubmitEditing={() => open(symbol)} />
            {action('↵', () => open(symbol))}
            {action(japanese ? '履歴' : 'Activity', () => {
              setSession('');
              setHighlight(0);
              setDrawer('activity');
              channel?.activity();
            })}
            {action('•••', () => setDrawer('settings'))}
          </View>
          <View style={{ flexDirection: 'row', gap: 4, paddingHorizontal: 6, flexWrap: 'wrap' }}>
            {action(japanese ? '定義' : 'Definitions', () => open(symbol))}
            {action(japanese ? '呼び出し' : 'Calls', () => open(symbol, 'calls'))}
            {action(japanese ? '関連' : 'Related', () => open(symbol, 'related'))}
            {action(t('diffTitle'), () => compare(comparedName))}
          </View>
          {comparison ? (
            <Comparison state={comparison} label={target} width={size.width} colors={colors} translate={t}
              choose={(baseline) => requestComparison(comparison.name, { type: 'compare', baseline })}
              follow={compare} open={(name) => open(name)} close={() => setComparison(undefined)} />
          ) : <Graph key={mobile.generation} view={mobile} colors={colors} japanese={japanese} menu={(item) => {
              if (compact || !item.x || !container.current) {
                setMenu(item);
                return;
              }
              container.current.measureInWindow((left, top) => setMenu({ ...item, x: item.x - left, y: item.y - top }));
            }}
            select={(id) => { setIncoming(undefined); channel?.select(id); }}
            jump={(name) => open(symbolName(name))} marks={marks} />}
          {!comparison && !mobile.pending && mobile.selected === undefined &&
            (mobile.status === 'stale' || mobile.status === 'candidates' || mobile.status === 'not_found') && (
            <View style={{ padding: 12, gap: 8, borderTopWidth: 1, borderColor: colors.surface2 }}>
              {mobile.status === 'stale' ? (
                <>
                  <Text style={{ color }}>{t('changedFile')}</Text>
                  {binding.allowIndex === true ? action(t('update'), () => {
                    setDrawer('settings');
                    setConfirm(true);
                  }) : <Text style={{ color: muted }}>{t('readOnly')}</Text>}
                </>
              ) : <Text style={{ color }}>{t(mobile.status === 'candidates' ? 'candidates' : 'notFound')}</Text>}
            </View>
          )}
          <Text selectable style={{ padding: 6, color: state === 'ready' ? muted : color, fontSize: 12 }}>
            {target} · {mobile.pending ? (japanese ? '取得中…' : 'Loading…') :
              state !== 'ready' ? t(state) : [mobile.status === 'moved' ? t('moved') : mobile.status, health].filter(Boolean).join(' · ')}
          </Text>
          {popup && (
            <View style={{ position: 'absolute', top: 0, left: 0, right: 0, bottom: 0 }}>
              <Pressable accessibilityLabel={t('cancel')} onPress={close}
                style={{ position: 'absolute', top: 0, left: 0, right: 0, bottom: 0,
                  backgroundColor: drawer === 'activity' ? 'transparent' : '#0003' }} />
              <View style={{
                position: 'absolute', width: Math.max(0, width), maxHeight: '90%', padding: 10,
                backgroundColor: colors.surface1, borderWidth: 1, borderColor: colors.surface2, borderRadius: 12,
                ...(compact ? { left: 6, bottom: 6 } : menu ?
                  { left: Math.max(6, Math.min(menu.x || size.width / 2 - width / 2, size.width - width - 6)),
                    top: Math.max(6, Math.min(menu.y || size.height / 3, size.height - 310)) } :
                  review ? { left: (size.width - width) / 2, top: '5%' } : { right: 6, top: 8 }),
              }}>
                <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6, marginBottom: 6 }}>
                  <Text numberOfLines={2} style={{ flex: 1, color, fontWeight: '600' }}>{title}</Text>
                  {action('×', close)}
                </View>
                <ScrollView keyboardShouldPersistTaps="handled" contentContainerStyle={{ gap: 7 }}>
                  {review ? (
                    <>
                      {state !== 'ready' && <Text style={{ color }}>{t(state)}</Text>}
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

                      {action(japanese ? 'リンクだけコピー' : 'Copy link only', () => {
                        void copyText(review.split('\n').at(-1) ?? '').then(() => setState('copied')).catch(() => setState('unavailable'));
                      })}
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
                    </>
                  ) : menu ? (
                    <>
                      {editors.map((editor) => (
                        <View key={editor}>{action(
                          (japanese ? EDITORS[editor] + ' で開く' : 'Open in ' + EDITORS[editor]),
                          () => openEditor(editor, menu.id),
                        )}</View>
                      ))}
                      {!editors.length && action(t('openFile'), () => openFile(menu.id))}
                      {action(japanese ? 'チャットに共有…' : 'Share to chat…', () => {
                        setMenu(undefined);
                        channel?.review(menu.id);
                      })}
                      {action(japanese ? 'このシンボルを中心に表示' : 'Focus symbol', () => open(symbolName(menu.name)))}
                      {action(japanese ? '呼び出し元を検索' : 'Find callers', () => open(symbolName(menu.name), 'calls'))}
                      {action(t('diffOpen'), () => compare(menu.name))}
                      {action(japanese ? 'シンボル名をコピー' : 'Copy symbol name', () => {
                        void copyText(menu.name).then(() => setState('copied')).catch(() => setState('unavailable'));
                        close();
                      })}
                    </>
                  ) : drawer === 'settings' ? (
                    <>
                      <Text style={{ color }}>{target} · {String(binding.files ?? '—')} · {health}</Text>
                      {hint}
                      {state !== 'updating' && action('⚙ ' + t('setup'), () => setEditing(true))}
                      {state !== 'updating' && action(t('reconnect'), () => restart(selector))}
                      {target && state !== 'updating' ? action(t('switch'), () => restart('')) : null}
                      {saved && connected && action(t('restore'), () => { close(); bridge.current?.open(saved); })}
                      {binding.allowIndex === true && !offline && state !== 'updating' && action(t('update'), () => setConfirm(true))}
                      {confirm && (
                        <>
                          <Text style={{ color }}>{directory} · {target}</Text>
                          {action(t('confirm'), update)}
                        </>
                      )}
                    </>
                  ) : drawer === 'recent' ? (
                    <>
                      <Text style={{ color: muted }}>
                        {japanese ? 'この索引の検索履歴と最後の位置を端末間で共有します。' :
                          'Searches and the last position are shared across devices for this index.'}
                      </Text>
                      {historyError && <Text style={{ color }}>{japanese ? 'ホストの履歴を利用できません' :
                        'Host history unavailable'}</Text>}
                      {action((japanese ? 'このタブで他の端末を追従' : 'Follow other devices in this tab') +
                        (follow ? ' · ON' : ' · OFF'), () => {
                        setIncoming(undefined);
                        setFollow(!follow);
                      })}
                      {recent?.position && action((japanese ? '最後の位置を開く' : 'Resume') + ' · ' +
                        String(recent.position.name) + ':' + String(recent.position.line), () => {
                        if (!mobile.pending && recent.position) {
                          setIncoming(undefined);
                          close();
                          channel?.open(recent.position, true);
                        }
                      })}
                      {(recent?.items ?? history.recent()).map((entry, index) => (
                        <View key={index}>{action(String(entry.name) + ' · ' + entry.mode, () => open(String(entry.name), String(entry.mode)))}</View>
                      ))}
                      {action(japanese ? '全端末の検索履歴を消去…' : 'Clear searches on all devices…', () => setConfirm(true))}
                      {confirm && action(japanese ? '履歴と最後の位置を消去する' : 'Clear searches and last position', () => {
                        setConfirm(false);
                        void send({ ...scope, key: key.current, line: 'clear-history' }).then((ok) => {
                          if (ok) {
                            close();
                          } else {
                            setHistoryError(true);
                          }
                        }).catch(() => setHistoryError(true));
                      })}
                    </>
                  ) : (
                    <>
                      {events.length > 0 && action(playing ? (japanese ? '一時停止' : 'Pause') : (japanese ? '再生' : 'Replay'), () => {
                        if (!playing && highlight === Number(events[0].id)) {
                          setHighlight(0);
                        }
                        setPlaying(!playing);
                      })}
                      {action(japanese ? '再取得' : 'Refresh', () => channel?.activity())}
                      {session ? action(japanese ? '全セッション' : 'All sessions', () => {
                        setSession('');
                        setSourceAgent('');
                        setHighlight(0);
                      }) : null}
                      {!offline && origin && props.navigation && (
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
                      {!events.length && !mobile.pending && <Text style={{ color: muted }}>
                        {japanese ? '履歴なし、または閲覧不可' : 'No activity or access disabled'}
                      </Text>}
                      {events.map((event) => (
                        <View key={String(event.id)} style={{ gap: 4, padding: 6, borderRadius: 6, backgroundColor: Number(event.id) === highlight ? colors.surface2 : colors.surface1 }}>
                          <Text style={{ color: muted }}>{new Date(Number(event.time)).toLocaleString()} · {String(event.status)}</Text>
                          {action(String(event.title || event.client || 'MCP') + ' · ' + String(event.session).slice(-10), () => {
                            setSession(String(event.session));
                            setHighlight(Number(event.id));
                            setSourceAgent(String(event.agent || ''));
                          })}
                          {Boolean(event.name) && action(String(event.name), () => {
                            setHighlight(Number(event.id));
                            setSession(String(event.session));
                            setSymbol(String(event.name));
                            channel?.open({ name: event.name, mode: event.calls ? 'calls' : 'declarations' });
                            if (compact) {
                              setDrawer('');
                            }
                          })}
                        </View>
                      ))}
                    </>
                  )}
                </ScrollView>
              </View>
            </View>
          )}
        </>
      )}
    </View>
  );
}

/** Use the same structured protocol and native panel on every platform. */
export default function contribute(client: PluginClientContext): () => void {
  const inbox = linkInbox();
  const schema = z.object({ text: z.string(), messageId: z.string().nullable() });
  client.addTimelineRenderer({
    kind: 'ucg-citations',
    version: 1,
    schema,
    Component({ item, agentId, theme }: PluginTimelineItemProps<z.infer<typeof schema>>) {
      return (
        <View style={{ gap: 6 }}>
          <Markdown>{displayText(item.data.text)}</Markdown>
          <CitationCards {...item.data} agentId={agentId} theme={theme} />
        </View>
      );
    },
  });
  client.addTimelineTransformer({
    id: 'ucg-citations',
    query: { itemType: 'assistant_message' },
    transform({ item, phase }) {
      // Command Buttons owns recommendations and executable blocks, including their citations.
      if (phase !== 'complete' || !item.text.includes('ucg://v1/') ||
        /【次の推奨コマンド】|^ {0,3}(?:`{3,}|~{3,})\s*(?:powershell|pwsh|ps1?|cmd|bat|batch|bash|sh|zsh|shell)\b/imu.test(item.text) ||
        !replyLinks([item.text]).length) {
        return undefined;
      }
      return { items: [{ type: 'plugin', kind: 'ucg-citations', version: 1,
        data: { text: item.text, messageId: item.messageId ?? null } }] };
    },
  });
  client.addWorkspacePanel({
    params: z.object({
      request: z.number().optional(), sourceAgent: z.string().optional(), reply: z.string().optional(),
      citation: z.string().optional(), issued: z.number().optional(),
    }),
    id: 'code-graph',
    title: 'Code Graph',
    locations: ['workspace', 'explorer'],
    minWidth: 300,
    icon: 'Network',
    Component(props) {
      const directory = useWorkspace(props.workspaceId, (workspace) => workspace.directory);
      const { t } = useTranslation(MESSAGES);
      const scope = JSON.stringify([props.host.id, props.workspaceId, directory]);
      const paseo = usePaseo();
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
      useEffect(() => {
        const { sourceAgent, reply, citation, issued } = props.params;
        if (!sourceAgent || !directory || !citation || !issued || Math.abs(Date.now() - issued) > 60000) {
          return;
        }
        let cancelled = false;
        void (async () => {
          const agent = paseo.agents.ref(sourceAgent);
          const current = (await agent.refresh())?.agent;
          if (!current || current.workspaceId !== props.workspaceId || current.id !== sourceAgent) {
            throw new Error('workspace');
          }
          const page = await agent.timeline.refetch({ direction: 'tail', limit: 100 });
          const matches = page.error || page.staleCursor ? [] : replyLinks(page.entries.flatMap(({ item }) =>
            item.type === 'assistant_message' && (item.messageId ?? '') === reply ? [item.text] : []
          )).filter((link) => citationKey(link) === citation);
          if (matches.length !== 1) {
            throw new Error('expired');
          }
          if (!cancelled) {
            const link = matches[0];
            setMenu(undefined);
            setSession((last) => ({ scope, target: parseLink(link).label, link, revision: last.revision + 1 }));
          }
        })().catch(() => {
          if (!cancelled) {
            setMenu({ scope, links: [] });
          }
        });
        return () => { cancelled = true; };
      }, [scope, props.revision, props.params.issued]);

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
