// The MCP pill's popover: the MCP servers the agent's session loads and whether
// each one connects, with buttons that check them again and that reload the
// session so every server reconnects.

import {
  type PluginButtonContentProps,
  type PluginClientContext,
  useAgent,
  useTranslation,
} from '@getpaseo/plugin/client';
import { ScrollView } from '@getpaseo/plugin/client/ui';
import { type ComponentType, type ReactElement, useEffect, useState } from 'react';
import { Pressable, Text, View } from 'react-native';

import {
  mcpSessionCheck,
  mcpSessionReload,
  type McpServerView,
  type McpSessionView,
  mcpSessionWatch,
  type McpState,
} from '../shared/contracts';
import { type Translate, messages } from './translations';

/** The app's theme, as the host hands it to a popover. */
type PopoverTheme = PluginButtonContentProps['theme'];

/** How a state is drawn: the message that names it, and the theme colour of its dot and name. */
interface StateLook {
  // The message that names the state.
  labelKey: string;

  // The theme colour of the state's dot and name.
  color: keyof PopoverTheme['colors'];
}

/**
 * The popover's size on a wide window; on a phone the host shows it as a sheet.
 * The host caps a plugin popover at 420 wide and 440 high.
 */
const POPOVER_SIZE = { width: 420, maxHeight: 440 } as const;

/** The words and theme colour of each state. */
const STATE_LOOKS = {
  'unchecked': { labelKey: 'state.unchecked', color: 'foregroundMuted' },
  'checking': { labelKey: 'state.checking', color: 'foregroundMuted' },
  'connected': { labelKey: 'state.connected', color: 'statusSuccess' },
  'needs-auth': { labelKey: 'state.needsAuth', color: 'statusWarning' },
  'failed': { labelKey: 'state.failed', color: 'statusDanger' },
  'disabled': { labelKey: 'state.disabled', color: 'foregroundMuted' },
} as const satisfies Readonly<Record<McpState, StateLook>>;

/** The text sizes of the popover. */
const BODY_FONT_SIZE = 13;
const NOTE_FONT_SIZE = 11;

/** The diameter of a server's state dot. */
const DOT_SIZE = 8;

/** A local clock time, such as 14:05, in the app's language. */
function clockOf(isoTime: string, locale: string): string {
  const time = new Date(isoTime);
  return (Number.isNaN(time.getTime()) ? '' : time.toLocaleTimeString(locale, { hour: '2-digit', minute: '2-digit' }));
}

/** The line under the heading: how many servers connect, or what is happening now. */
function summaryOf(view: McpSessionView | null, t: Translate, locale: string): string {
  if (view === null) {
    return t('popover.loading');
  }

  if (view.isReloading) {
    return t('popover.reloading');
  }

  if (view.isChecking) {
    return t('popover.checking');
  }

  if (view.checkedAt === null) {
    return t('popover.notCheckedYet');
  }

  const loaded = view.servers.filter((server) => server.state !== 'disabled');
  const connected = loaded.filter((server) => server.state === 'connected').length;
  return t('popover.summary', { connected, loaded: loaded.length, time: clockOf(view.checkedAt, locale) });
}

/** One server: a dot, the name and the state, then where it is configured and what it runs. */
function ServerRow({ theme, server, isBusy, isRunning, onAction }: {
  // Host palette.
  theme: PopoverTheme;

  // This registration only.
  server: McpServerView;

  // Serialize actions across all rows.
  isBusy: boolean;

  // Keep the active turn intact.
  isRunning: boolean;

  // Dispatch by name and scope.
  onAction: (action: 'probe' | 'enable' | 'disable' | 'restart' | 'reconnect') => void;
}): ReactElement {
  const { t } = useTranslation(messages);
  const [isExpanded, setExpanded] = useState(false);
  const [isConfirming, setConfirming] = useState(false);
  const toggleLabel = (server.isEnabled ? t('popover.disable') : t('popover.enable'));
  const look = STATE_LOOKS[server.state];
  const stateColor = theme.colors[look.color];
  const noteStyle = { marginLeft: DOT_SIZE + 8, color: theme.colors.foregroundMuted, fontSize: NOTE_FONT_SIZE } as const;
  return (
    <View style={{ gap: 2, paddingVertical: 6, borderBottomWidth: 1, borderBottomColor: theme.colors.border }}>
      <Pressable accessibilityRole='button' accessibilityState={{ expanded: isExpanded }}
        onPress={() => { setExpanded(!isExpanded); setConfirming(false); }}
        style={{ flexDirection: 'row', alignItems: 'center', gap: 8, minHeight: 36 }}>
        <View style={{ width: DOT_SIZE, height: DOT_SIZE, borderRadius: DOT_SIZE / 2, backgroundColor: stateColor }} />
        <Text
          numberOfLines={1}
          style={{ flex: 1, color: theme.colors.foreground, fontSize: BODY_FONT_SIZE, fontWeight: '600' }}
        >
          {isExpanded ? '▾ ' : '▸ '}{server.name}
        </Text>
        <Text style={{ color: stateColor, fontSize: NOTE_FONT_SIZE }}>{t(look.labelKey)}</Text>
      </Pressable>
      <Text numberOfLines={1} style={noteStyle}>{`${server.scope} · ${server.transport} · ${server.target}`}</Text>
      <Text style={noteStyle}>
        {server.isEnabled ? t('popover.on') : t('state.disabled')}
        {server.runtime && ' · ' + t('popover.live') + server.runtime}
        {server.checkedAt && ' · ' + new Date(server.checkedAt).toLocaleTimeString()}
        {server.tools && ' · ' + t('popover.tools') + ' ' + server.tools.length}
      </Text>
      {server.detail && <Text selectable numberOfLines={isExpanded ? undefined : 2} style={noteStyle}>{server.detail}</Text>}
      {isExpanded && server.scope !== 'Paseo' && <>
        <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6, paddingVertical: 6 }}>
          {server.isEnabled && <ActionButton theme={theme} label={t('popover.probe')}
            isDisabled={isBusy} onPress={() => onAction('probe')} />}
          {server.canReconnect && <ActionButton theme={theme} label={t('popover.reconnect')}
            isDisabled={isBusy || isRunning} onPress={() => onAction('reconnect')} />}
          {server.canRestart && <ActionButton theme={theme} label={t('popover.restart')}
            isDisabled={isBusy || isRunning} onPress={() => onAction('restart')} />}
          {server.canToggle && <ActionButton theme={theme}
            label={isConfirming ? t('popover.cancel') : toggleLabel}
            isDisabled={isBusy || isRunning} onPress={() => setConfirming(!isConfirming)} />}
        </View>
        {isConfirming && server.canToggle && <>
          <Text style={noteStyle}>{server.scope === 'Codex' ? t('popover.global') : t('popover.project')}</Text>
          <ActionButton theme={theme} label={toggleLabel} isDisabled={isBusy || isRunning}
            onPress={() => { setConfirming(false); onAction(server.isEnabled ? 'disable' : 'enable'); }} />
        </>}
        {server.tools && <Text selectable style={noteStyle}>{server.tools.join('\n')}</Text>}
      </>}
    </View>
  );
}

/** A text button for the popover's actions. */
function ActionButton({ theme, label, isDisabled, onPress }: {
  // The colours to draw with.
  theme: PopoverTheme;

  // The button's text.
  label: string;

  // Whether presses are ignored.
  isDisabled: boolean;

  // What a press does.
  onPress: () => void;
}): ReactElement {
  return (
    <Pressable
      accessibilityRole='button'
      accessibilityLabel={label}
      disabled={isDisabled}
      onPress={onPress}
      style={{
        paddingHorizontal: 12,
        paddingVertical: 6,
        borderRadius: 6,
        borderWidth: 1,
        borderColor: theme.colors.border,
        opacity: (isDisabled ? 0.4 : 1),
      }}
    >
      <Text style={{ color: theme.colors.foreground, fontSize: BODY_FONT_SIZE }}>{label}</Text>
    </Pressable>
  );
}

/** The popover content for one agent, reading and acting through the plugin's client. */
export function mcpPopoverOf(client: PluginClientContext, agentId: string): ComponentType<PluginButtonContentProps> {
  return function McpPopover({ theme, layout }: PluginButtonContentProps): ReactElement {
    const { t, locale } = useTranslation(messages);
    const [view, setView] = useState<McpSessionView | null>(null);
    const [actionError, setActionError] = useState<string | null>(null);
    const agentStatus = useAgent(agentId, (agent) => agent.status);

    useEffect(() => {
      const subscription = client.subscribe(mcpSessionWatch, { agentId }, setView);
      return () => subscription();
    }, []);

    const isBusy = (view === null || view.isChecking || view.isReloading);
    const isRunning = agentStatus !== 'idle';
    const reportFailure = (error: unknown): void => {
      setActionError((error instanceof Error ? error.message : String(error)));
    };
    const noteStyle = { color: theme.colors.foregroundMuted, fontSize: NOTE_FONT_SIZE } as const;
    const errorText = actionError ?? view?.error ?? null;

    return (
      <View style={[(layout.compact ? { flex: 1 } : POPOVER_SIZE), { backgroundColor: theme.colors.surface0 }]}>
        <ScrollView contentContainerStyle={{ padding: (layout.compact ? 16 : 12), gap: 8 }}>
          <View style={{ gap: 2 }}>
            <Text style={{ color: theme.colors.foreground, fontSize: 14, fontWeight: '600' }}>
              {(
                view?.provider ?
                t('popover.headingWithProvider', { provider: view.provider }) :
                t('popover.heading')
              )}
            </Text>
            <Text style={noteStyle}>{summaryOf(view, t, locale)}</Text>
          </View>
          <View>
            <Text style={noteStyle}>{t('popover.explanation')}</Text>
            {(view?.servers ?? []).map((server) => (
              <ServerRow key={JSON.stringify([server.scope, server.name, server.isEnabled])}
                theme={theme} server={server} isBusy={isBusy} isRunning={isRunning}
                onAction={(action) => {
                  setActionError(null);
                  void client.rpc(mcpSessionCheck, {
                    agentId, action, name: server.name, scope: server.scope,
                  }).catch(reportFailure);
                }} />
            ))}
          </View>
          {(errorText === null ? null : <Text style={{ color: theme.colors.statusDanger, fontSize: 12 }}>{errorText}</Text>)}
          {(view?.notes ?? []).map((note) => <Text key={note} style={noteStyle}>{note}</Text>)}
          <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
            <ActionButton
              theme={theme}
              label={t('popover.refresh')}
              isDisabled={isBusy}
              onPress={() => {
                setActionError(null);
                void client.rpc(mcpSessionCheck, { agentId, action: 'refresh' }).catch(reportFailure);
              }}
            />
            <ActionButton
              theme={theme}
              label={t('popover.checkAgain')}
              isDisabled={isBusy}
              onPress={() => {
                setActionError(null);
                void client.rpc(mcpSessionCheck, { agentId }).catch(reportFailure);
              }}
            />
            <ActionButton
              theme={theme}
              label={t('popover.reconnectAll')}
              isDisabled={isBusy || isRunning}
              onPress={() => {
                setActionError(null);
                void client.rpc(mcpSessionReload, { agentId }).catch(reportFailure);
              }}
            />
          </View>
          <Text style={noteStyle}>
            {(
              isRunning ?
              t('popover.reconnectWaitsForTurn') :
              t('popover.reconnectExplained')
            )}
          </Text>
        </ScrollView>
      </View>
    );
  };
}
