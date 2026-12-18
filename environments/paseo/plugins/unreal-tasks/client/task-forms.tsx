// The header menu's popovers that act: the test form (a name pattern, then the
// task starts in a new terminal tab, left in the background) and the stop form (a confirmation, then the stop
// the VS Code unreal-task-bar does, with a force stop offered when a shared
// build has not ended in time).

import { type PluginHostProps, useRpc, useTranslation } from '@getpaseo/plugin/client';
import { useQuery } from '@tanstack/react-query';
import { useEffect, useState, type ReactElement } from 'react';
import { Pressable, Text, TextInput, View } from 'react-native';

import {
  type UnrealProject,
  type UnrealStopOutcome,
  unrealBuildStop,
  unrealTaskRun,
  unrealTestPattern,
} from '../shared/contracts';
import { type BuildStore, useWorkspaceBuilds } from './build-store';
import { isLive } from './build-text';
import { messages } from './translations';

/** The theme colours the forms draw with. */
type ThemeColors = PluginHostProps['theme']['colors'];

/** How long a shared build gets to honour a stop request before a force stop is offered. */
const STOP_GRACE_MS = 30 * 1000;

/**
 * The forms' width on a wide window; on a phone the host shows them as a sheet.
 * The host caps a plugin popover at 420 wide, padding included.
 */
const FORM_SIZE = { width: 380 } as const;

/** The pattern the test form's empty field shows as an example. */
const TEST_PATTERN_EXAMPLE = 'Project.Feature';

/** A button of the forms. */
function FormButton({ title, color, textColor, isDisabled, onPress }: {
  title: string;
  color: string;
  textColor: string;
  isDisabled?: boolean;
  onPress: () => void;
}): ReactElement {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={title}
      disabled={isDisabled}
      onPress={onPress}
      style={{
        paddingVertical: 8,
        paddingHorizontal: 14,
        borderRadius: 6,
        backgroundColor: color,
        opacity: (isDisabled ? 0.5 : 1),
      }}
    >
      <Text style={{ color: textColor, fontSize: 13, fontWeight: '600' }}>{title}</Text>
    </Pressable>
  );
}

/** The properties both forms share. */
interface FormProps {
  /** The list every badge and popover reads. */
  store: BuildStore;

  /** The workspace whose header holds the menu. */
  workspaceId: string;

  /** The project the form acts on. */
  project: UnrealProject;

  /** The host's colours. */
  colors: ThemeColors;

  /** True on phones and narrow windows. */
  isCompact: boolean;

  /** Closes the popover. */
  close: () => void;
}

/** Asks for a test name pattern, then starts the automation tests in a terminal. */
export function TestForm({ workspaceId, project, colors, isCompact, close }: FormProps): ReactElement {
  const { t } = useTranslation(messages);
  const readPattern = useRpc(unrealTestPattern);
  const runTask = useRpc(unrealTaskRun);
  const savedPattern = useQuery({
    queryKey: ['unreal-tasks-test-pattern', project.projectRoot],
    queryFn: () => readPattern({ projectRoot: project.projectRoot }),
  });
  const [pattern, setPattern] = useState<string | undefined>(undefined);
  const [isStarting, setIsStarting] = useState(false);
  const [failure, setFailure] = useState('');
  const shownPattern = pattern ?? savedPattern.data?.pattern ?? '';

  const start = (): void => {
    setIsStarting(true);
    setFailure('');
    runTask({ workspaceId, projectRoot: project.projectRoot, action: 'test', testPattern: shownPattern }).then(
      // The terminal joins the workspace's tabs without taking the front, so a
      // conversation with the agent is never interrupted.
      () => close(),
      (error: unknown) => {
        setFailure(String(error));
        setIsStarting(false);
      },
    );
  };

  return (
    <View style={[(isCompact ? { flex: 1 } : FORM_SIZE), { backgroundColor: colors.surface0, padding: 16, gap: 10 }]}>
      <Text style={{ color: colors.foreground, fontSize: 15, fontWeight: '600' }}>
        {t('test.heading', { project: project.projectName })}
      </Text>
      <Text style={{ color: colors.foregroundMuted, fontSize: 12 }}>{t('test.patternHint')}</Text>
      <TextInput
        accessibilityLabel={t('test.patternLabel')}
        value={shownPattern}
        onChangeText={setPattern}
        onSubmitEditing={start}
        autoCapitalize="none"
        autoCorrect={false}
        placeholder={(
          savedPattern.isLoading ?
          t('common.loading') :
          t('test.patternExample', { example: TEST_PATTERN_EXAMPLE })
        )}
        placeholderTextColor={colors.foregroundMuted}
        style={{
          color: colors.foreground,
          backgroundColor: colors.surface1,
          borderColor: colors.border,
          borderWidth: 1,
          borderRadius: 6,
          paddingHorizontal: 10,
          paddingVertical: 8,
          fontSize: 13,
        }}
      />
      {failure !== '' && <Text style={{ color: colors.statusDanger, fontSize: 12 }}>{failure}</Text>}
      <View style={{ flexDirection: 'row', justifyContent: 'flex-end', gap: 8 }}>
        <FormButton title={t('common.cancel')} color={colors.surface2} textColor={colors.foreground} onPress={close} />
        <FormButton
          title={t('test.run')}
          color={colors.accent}
          textColor={colors.accentForeground}
          isDisabled={isStarting || shownPattern.trim() === ''}
          onPress={start}
        />
      </View>
    </View>
  );
}

/** Where the stop form stands. */
type StopStage =
  // Asking whether to stop.
  { kind: 'confirm' } |
  // Waiting on the request to the server.
  { kind: 'sending' } |
  // build.py was asked to stop at this local time.
  { kind: 'requested'; atMs: number } |
  // Only a force stop is left.
  { kind: 'needs-force' } |
  // The stop is done, or there was nothing to stop.
  { kind: 'done'; outcome: UnrealStopOutcome } |
  // The request failed.
  { kind: 'failed'; message: string };

/** Confirms, then stops the project's running build. */
export function StopForm({ store, workspaceId, project, colors, isCompact, close }: FormProps): ReactElement {
  const { t } = useTranslation(messages);
  const stopBuild = useRpc(unrealBuildStop);
  const { builds } = useWorkspaceBuilds(store, workspaceId);
  const build = builds.find((candidate) => (
    candidate.projectRoot === project.projectRoot &&
    (!project.taskKey || project.taskKey === (candidate.runId ?? candidate.projectRoot + candidate.startedAt))
  ));
  const isTracked = build?.kind === 'test' || build?.kind === 'build';
  const isBuildLive = (build !== undefined && isLive(build));
  const [stage, setStage] = useState<StopStage>({ kind: 'confirm' });
  const [nowMs, setNowMs] = useState(Date.now());

  // The clock only runs while a stop request is pending, to offer the force stop on time.
  useEffect(() => {
    if (stage.kind !== 'requested') {
      return undefined;
    }

    const timer = setInterval(() => setNowMs(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [stage.kind]);

  const send = (isForced: boolean): void => {
    if (build === undefined) {
      return;
    }

    setStage({ kind: 'sending' });
    stopBuild({ runId: build.runId, projectRoot: project.projectRoot, startedAt: build.startedAt, isForced }).then(
      ({ outcome }) => {
        if (outcome === 'requested') {
          setNowMs(Date.now());
          setStage({ kind: 'requested', atMs: Date.now() });
        } else if (outcome === 'needs-force') {
          setStage({ kind: 'needs-force' });
        } else {
          setStage({ kind: 'done', outcome });
        }
      },
      (error: unknown) => setStage({ kind: 'failed', message: String(error) }),
    );
  };

  const bodyText = { color: colors.foreground, fontSize: 13 } as const;
  const mutedText = { color: colors.foregroundMuted, fontSize: 12 } as const;
  const selection = (build?.target === undefined || build.target === '' ? 'UE' : build.target);
  const closeButton = (
    <FormButton title={t('common.close')} color={colors.surface2} textColor={colors.foreground} onPress={close} />
  );
  const forceButton = (
    <FormButton
      title={t('stop.forceStop')}
      color={colors.statusDanger}
      textColor={colors.accentForeground}
      onPress={() => send(true)}
    />
  );

  let body: ReactElement;
  if (stage.kind === 'failed') {
    body = (
      <Text style={{ color: colors.statusDanger, fontSize: 13 }}>{t('stop.failed', { error: stage.message })}</Text>
    );
  } else if (stage.kind === 'done' || (stage.kind !== 'sending' && !isBuildLive)) {
    const hasStopped = (stage.kind === 'requested' || (stage.kind === 'done' && stage.outcome === 'ended'));
    body = <Text style={bodyText}>{(hasStopped ? t('stop.cancelled') : t('stop.notRunning'))}</Text>;
  } else if (stage.kind === 'requested') {
    const isOverdue = !isTracked && (nowMs - stage.atMs >= STOP_GRACE_MS);
    body = (
      <View style={{ gap: 8 }}>
        <Text style={bodyText}>{t('stop.requested')}</Text>
        {isOverdue && (
          <View style={{ gap: 8 }}>
            <Text style={{ color: colors.statusWarning, fontSize: 13 }}>
              {t('stop.stillRunning', { count: (STOP_GRACE_MS / 1000) })}
            </Text>
            <Text style={mutedText}>{t('stop.forceWarning')}</Text>
            <View style={{ flexDirection: 'row', justifyContent: 'flex-end' }}>{forceButton}</View>
          </View>
        )}
      </View>
    );
  } else if (stage.kind === 'needs-force') {
    body = (
      <View style={{ gap: 8 }}>
        <Text style={bodyText}>{t('stop.olderBuildPy')}</Text>
        <Text style={mutedText}>{t('stop.forceWarning')}</Text>
        <View style={{ flexDirection: 'row', justifyContent: 'flex-end' }}>{forceButton}</View>
      </View>
    );
  } else {
    body = (
      <View style={{ gap: 8 }}>
        <Text style={mutedText}>
          {(isTracked ? t('menu.stopExplanation') :
            (build?.isShared === true ? t('stop.explainShared') : t('stop.explainLocal')))}
        </Text>
        <View style={{ flexDirection: 'row', justifyContent: 'flex-end', gap: 8 }}>
          <FormButton
            title={t('common.cancel')}
            color={colors.surface2}
            textColor={colors.foreground}
            onPress={close}
          />
          <FormButton
            title={t('stop.confirm')}
            color={colors.statusDanger}
            textColor={colors.accentForeground}
            isDisabled={stage.kind === 'sending'}
            onPress={() => send(false)}
          />
        </View>
      </View>
    );
  }

  const isFinal = (stage.kind === 'done' || stage.kind === 'failed' || !isBuildLive);

  return (
    <View style={[(isCompact ? { flex: 1 } : FORM_SIZE), { backgroundColor: colors.surface0, padding: 16, gap: 10 }]}>
      <Text style={{ color: colors.foreground, fontSize: 15, fontWeight: '600' }}>
        {(isTracked ? t('menu.stop') : t('stop.heading', { project: project.projectName, selection }))}
        {'\n'}{project.projectRoot}
      </Text>
      {body}
      {isFinal && <View style={{ flexDirection: 'row', justifyContent: 'flex-end' }}>{closeButton}</View>}
    </View>
  );
}
