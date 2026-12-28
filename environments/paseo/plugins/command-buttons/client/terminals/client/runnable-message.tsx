import {
  type PluginTimelineItemProps,
  type PluginWorkspaceLayout,
  useAgent,
  usePaseo,
  useTranslation,
  useWorkspaceLayout,
} from '@getpaseo/plugin/client';
import { Icon, Markdown } from '@getpaseo/plugin/client/ui';
import { type ReactElement, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Pressable, Text, View } from 'react-native';

import { type Segment, splitMessage } from '../shared/blocks';
import { launchOf } from '../shared/launch';
import { CommandBlock } from '../../command-block';
import { hasHiddenCharacters } from '../shared/hidden';
import { setRun, useRun } from './runs';
import { TerminalView } from './terminal-view';
import { messages } from './translations';

type Colors = PluginTimelineItemProps['theme']['colors'];
type Paseo = ReturnType<typeof usePaseo>;
type Layout = PluginWorkspaceLayout;

/** How long to wait for the shell's first output before typing the command. */
const READY_TIMEOUT_MS = 5000;

/** Clears what is typed on the shell's input line, in every shell the plugin starts. */
const CLEAR_LINE_KEYS = ['C-c'] as const;

/** How long the shell gets to draw a new prompt after the line is cleared. */
const CLEAR_LINE_MS = 300;

function hashText(text: string): string {
  let hash = 5381;
  for (let index = 0; index < text.length; index++) {
    hash = ((hash << 5) + hash + text.charCodeAt(index)) | 0;
  }
  return (hash >>> 0).toString(36);
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** Types the code into the terminal, one line per Enter. */
function typeCode(paseo: Paseo, terminalId: string, code: string): void {
  const lines = code.replace(/\r\n/g, '\n').replace(/\n+$/, '').split('\n');
  paseo.terminals.ref(terminalId).write(`${lines.join('\r')}\r`);
}

async function waitForShell(paseo: Paseo, terminalId: string): Promise<void> {
  const handle = paseo.terminals.ref(terminalId);
  const deadline = Date.now() + READY_TIMEOUT_MS;
  while (Date.now() < deadline) {
    const capture = await handle.capture({ stripAnsi: true });
    if (capture.lines.some((line) => line.trim() !== '')) {
      return;
    }
    await delay(150);
  }
}

/** Paseo adds a tab for a new terminal; keep the user on the tab they were reading. */
function keepFocus(layout: Layout, previousTabId: string | null, terminalId: string): void {
  if (previousTabId === null) {
    return;
  }
  const restore = (): void => {
    try {
      const state = layout.get();
      const focused = state.tabs.find((tab) => tab.id === state.focusedTabId);
      if (focused?.panelId === 'paseo/terminal' && focused.params.terminalId === terminalId) {
        layout.focus(previousTabId);
      }
    } catch {
      // The workspace is not on this client; nothing to restore.
    }
  };
  restore();
  setTimeout(restore, 250);
}

function ActionButton({
  label,
  icon,
  colors,
  disabled,
  onPress,
}: {
  label: string;
  icon: string;
  colors: Colors;
  disabled?: boolean;
  onPress: () => void;
}): ReactElement {
  return (
    <Pressable
      accessibilityRole='button'
      accessibilityLabel={label}
      accessibilityState={{ disabled: disabled === true }}
      disabled={disabled}
      onPress={onPress}
      style={({ pressed }) => ({
        flexDirection: 'row',
        alignItems: 'center',
        gap: 4,
        paddingHorizontal: 8,
        paddingVertical: 4,
        borderRadius: 6,
        borderWidth: 1,
        borderColor: colors.border,
        backgroundColor: pressed ? colors.surface2 : colors.surface1,
        opacity: disabled === true ? 0.5 : 1,
      })}
    >
      <Icon name={icon} size={13} color={colors.foregroundMuted} />
      <Text style={{ color: colors.foreground, fontSize: 12 }}>{label}</Text>
    </Pressable>
  );
}

function TerminalBlock({
  segment,
  runKey,
  agentId,
  theme,
}: {
  segment: Extract<Segment, { type: 'code' }>;
  runKey: string;
  agentId: string;
  theme: PluginTimelineItemProps['theme'];
}): ReactElement {
  const { colors } = theme;
  const paseo = usePaseo();
  const workspaceId = useAgent(agentId, (agent) => agent.workspaceId) ?? '';
  const cwd = useAgent(agentId, (agent) => agent.cwd) ?? '';
  const layout = useWorkspaceLayout(workspaceId);
  const run = useRun(runKey);
  const { t } = useTranslation(messages);
  const [busy, setBusy] = useState(false);
  const [ended, setEnded] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // Whether the shell's input line may hold something the user typed and did not enter.
  const lineHasInput = useRef(false);

  const launch = launchOf(segment.language, cwd);
  // What runs must be what the user reads. Hidden characters act as keys, and a tab completes
  // in the shell instead of being typed, so a block holding either is not typed.
  const blockedReason = useMemo(() => {
    if (hasHiddenCharacters(segment.code)) {
      return 'status.hiddenCharacters' as const;
    }
    return segment.code.includes('\t') ? ('status.tabCharacters' as const) : null;
  }, [segment.code]);
  const hidden = blockedReason !== null;

  useEffect(() => {
    setEnded(false);
  }, [run?.terminalId]);

  const start = useCallback(async () => {
    if (launch === null || workspaceId === '' || hidden) {
      return;
    }
    setBusy(true);
    setError(null);
    try {
      if (run !== null && !ended) {
        // Typed text left on the line would run joined to the block, so it is cleared first.
        if (lineHasInput.current) {
          paseo.terminals.ref(run.terminalId).sendKeys([...CLEAR_LINE_KEYS]);
          lineHasInput.current = false;
          await delay(CLEAR_LINE_MS);
        }
        typeCode(paseo, run.terminalId, segment.code);
        return;
      }
      let previousTabId: string | null = null;
      try {
        previousTabId = layout.get().focusedTabId;
      } catch {
        previousTabId = null;
      }
      const firstLine = segment.code.trim().split('\n')[0] ?? '';
      const terminal = await paseo.terminals.create({
        workspaceId,
        cwd,
        name: t('terminal.name', { command: firstLine.slice(0, 40) }),
        ...(launch.command === undefined ? {} : { command: launch.command, args: launch.args ?? [] }),
        size: { rows: 30, cols: 120 },
      });
      keepFocus(layout, previousTabId, terminal.id);
      setRun(runKey, { terminalId: terminal.id, shellLabel: launch.label });
      await waitForShell(paseo, terminal.id);
      typeCode(paseo, terminal.id, segment.code);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setBusy(false);
    }
  }, [launch, workspaceId, cwd, hidden, run, ended, paseo, layout, segment.code, runKey, t]);

  const interrupt = useCallback(() => {
    if (run === null) {
      return;
    }
    try {
      paseo.terminals.ref(run.terminalId).sendKeys(['C-c']);
      lineHasInput.current = false;
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    }
  }, [paseo, run]);

  const openTab = useCallback(() => {
    if (run === null) {
      return;
    }
    try {
      layout.open({ panelId: 'paseo/terminal', params: { terminalId: run.terminalId } });
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    }
  }, [layout, run]);

  const kill = useCallback(async () => {
    if (run === null) {
      return;
    }
    // The block keeps its terminal until the terminal is gone, so a failed kill can be retried.
    try {
      await paseo.terminals.ref(run.terminalId).kill();
      setRun(runKey, null);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    }
  }, [paseo, run, runKey]);

  const live = run !== null && !ended;

  const onLineInput = useCallback((hasInput: boolean) => {
    lineHasInput.current = hasInput;
  }, []);

  return (
    <View style={{ gap: 6 }}>
      {launch === null ? <Markdown>{segment.raw}</Markdown> : (
        <CommandBlock
          theme={theme}
          shell={launch.label}
          batches={[segment.code.split('\n')]}
          isSending={busy || hidden || !workspaceId}
          onRun={start}
        />
      )}
      {launch !== null && (live || blockedReason || run) ? (
        <View style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 6 }}>
          {live ? (
            <>
              <ActionButton label={t('action.interrupt')} icon='Square' colors={colors} onPress={interrupt} />
              <ActionButton label={t('action.openTerminal')} icon='SquareTerminal' colors={colors} onPress={openTab} />
              <ActionButton label={t('action.kill')} icon='X' colors={colors} onPress={() => void kill()} />
            </>
          ) : null}
          {blockedReason === null ? null : (
            <Text style={{ color: colors.statusWarning, fontSize: 11 }}>{t(blockedReason)}</Text>
          )}
          {run === null ? null : (
            <Text style={{ color: colors.foregroundMuted, fontSize: 11 }}>
              {ended ? t('status.exited', { shell: run.shellLabel }) : run.shellLabel}
            </Text>
          )}
        </View>
      ) : null}
      {error === null ? null : <Text style={{ color: colors.statusDanger, fontSize: 12 }}>{error}</Text>}
      {run === null ? null : (
        <TerminalView
          paseo={paseo}
          workspaceId={workspaceId}
          terminalId={run.terminalId}
          live={live}
          acceptsInput={!busy}
          colors={colors}
          onEnded={setEnded}
          onLineInput={onLineInput}
        />
      )}
    </View>
  );
}

/** Keep each section's terminals distinct across history reloads and mixed replies. */
export function RunnableMessage({ text, agentId, theme, section, messageId }: {
  text: string;
  agentId: string;
  theme: PluginTimelineItemProps['theme'];
  section: string;
  messageId: string | null;
}): ReactElement {
  const segments = useMemo(() => splitMessage(text), [text]);
  const messageKey = JSON.stringify([agentId, messageId, section, hashText(text)]);

  return (
    <View style={{ gap: 8 }}>
      {segments.map((segment, position) =>
        segment.type === 'markdown' ? (
          <Markdown key={`md-${position}`}>{segment.text}</Markdown>
        ) : (
          <TerminalBlock
            key={`code-${segment.index}`}
            segment={segment}
            runKey={`${messageKey}:${segment.index}`}
            agentId={agentId}
            theme={theme}
          />
        ),
      )}
    </View>
  );
}
