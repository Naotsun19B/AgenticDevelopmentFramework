import {
  type PluginButtonContentProps,
  type PluginButtonMenuEntry,
  type PluginButtonRegistration,
  type PluginClientContext,
  type PluginText,
  openExternalUrl,
  useRpc,
} from '@getpaseo/plugin/client';
import { Icon, ScrollView } from '@getpaseo/plugin/client/ui';
import { useQuery } from '@tanstack/react-query';
import { type ReactElement, useState, useSyncExternalStore } from 'react';
import { AppState, Platform, Pressable, Text, TextInput, View } from 'react-native';

import { DISPATCH, HISTORY, JOBS, LOG, OVERVIEW, type Summary, type Target } from './shared/contracts';
import { describeRun, runDuration, runState, type Workflow } from './shared/vendored-modules/github-actions/runs';
import { WorkspaceActionBadge } from './client/vendored-modules/workspace-action-badge';
import { useForeground } from './client/vendored-modules/use-foreground';
import { scheduleOverview } from './client/schedule-overview';

const TITLE = 'GitHub Actions';
const ICON = 'Workflow';
const REFRESH_MS = 15000;
const RUN_ICONS = {
  success: ['CircleCheck', 'statusSuccess'],
  failure: ['CircleX', 'statusDanger'],
  running: ['LoaderCircle', 'statusWarning'],
  waiting: ['Clock', 'foregroundMuted'],
  cancelled: ['CircleSlash', 'foregroundMuted'],
  neutral: ['CircleMinus', 'foregroundMuted'],
} as const;

/** The sidebar and history links open the same GitHub run. */
function openRun(repository: string, runId: number): void {
  void openExternalUrl(`https://github.com/${repository}/actions/runs/${runId}`).catch((error) => {
    console.warn('Failed to open GitHub Actions run', error);
  });
}

/** Keep the external action separate from workspace and history selection. */
function runLink(repository: string, runId: number, label: string, content: ReactElement): ReactElement {
  return (
    <Pressable
      accessibilityRole="link"
      accessibilityLabel={`Open ${label} on GitHub`}
      style={{ flexShrink: 1 }}
      onPress={(event) => {
        event.stopPropagation();
        openRun(repository, runId);
      }}
    >
      {content}
    </Pressable>
  );
}

function panel(target: Readonly<Target>, workflow: Readonly<Workflow>, isForm: boolean) {
  return function WorkflowPanel({ theme, layout }: PluginButtonContentProps): ReactElement {
    const colors = theme.colors;
    const foreground = { color: colors.foreground };
    const muted = { color: colors.foregroundMuted, fontSize: 12 };
    const field = { ...foreground, backgroundColor: colors.surface1, padding: 8, borderRadius: 6 };
    const [reference, setReference] = useState('');
    const [inputs, setInputs] = useState('{}');
    const [isSending, setSending] = useState(false);
    const [isSent, setSent] = useState(false);
    const [failure, setFailure] = useState('');
    const [selected, setSelected] = useState<number>();
    const dispatch = useRpc(DISPATCH);
    const history = useRpc(HISTORY);
    const isForeground = useForeground();
    const jobs = useRpc(JOBS);
    const log = useRpc(LOG);
    const runs = useQuery({
      queryKey: ['github-actions-history', target],
      queryFn: () => history(target),
      enabled: isForeground && !isForm,
      refetchInterval: REFRESH_MS,
    });
    const current = runs.data?.find((entry) => entry.id === selected);
    const isComplete = current?.status === 'completed';
    const details = useQuery({
      queryKey: ['github-actions-jobs', target, selected, isComplete],
      queryFn: () => jobs({ ...target, runId: selected! }),
      enabled: isForeground && !!current,
      refetchInterval: (isComplete ? false : REFRESH_MS),
    });
    const tail = useQuery({
      queryKey: ['github-actions-log', target, selected],
      queryFn: () => log({ ...target, runId: selected! }),
      enabled: isForeground && isComplete,
      retry: false,
    });

    const submit = async (): Promise<void> => {
      setSending(true);
      setFailure('');
      try {
        const values = JSON.parse(inputs.trim() || '{}');
        if (!values || typeof values !== 'object' || Array.isArray(values) ||
          Object.values(values).some((value) => typeof value !== 'string')) {
          throw new Error('Use a JSON object with string values.');
        }

        await dispatch({ ...target, reference, inputs: values });
        setSent(true);
      } catch (error) {
        setFailure(String(error));
      } finally {
        setSending(false);
      }
    };

    const error = failure || runs.error || details.error || tail.error;

    return (
      <ScrollView
        style={(layout.compact ? { flex: 1 } : { width: 380, maxHeight: 400 })}
        contentContainerStyle={{ padding: 14, gap: 10 }}
      >
        <Text style={{ ...foreground, fontWeight: '600' }}>{workflow.name}</Text>
        <Text style={muted}>{target.repository} · {workflow.path}</Text>
        {isForm && !isSent && <>
          <Text style={foreground}>Branch or tag</Text>
          <TextInput style={field} autoCapitalize="none" value={reference} onChangeText={setReference} />
          <Text style={foreground}>Inputs (optional JSON)</Text>
          <TextInput multiline style={field} autoCapitalize="none" value={inputs} onChangeText={setInputs} />
          <Text style={muted}>{'Requires workflow_dispatch. Example: {"version":"1.0"}'}</Text>
          <Pressable
            disabled={isSending || !reference.trim()}
            onPress={() => void submit()}
            style={{ padding: 10, borderRadius: 6, backgroundColor: (reference.trim() ? colors.accent : colors.surface2) }}
          >
            <Text style={{ color: (reference.trim() ? colors.accentForeground : colors.foregroundMuted) }}>
              {(isSending ? 'Submitting…' : 'Run workflow')}
            </Text>
          </Pressable>
        </>}
        {isSent && <Text style={foreground}>Submitted. Open Logs to follow the run.</Text>}
        {!isForm && !current && <>
          {runs.isLoading && <Text style={muted}>Loading runs…</Text>}
          {runs.data?.length === 0 && <Text style={muted}>No runs yet.</Text>}
          {runs.data?.map((entry) => {
            const [icon, color] = RUN_ICONS[runState(entry)];
            const status = (entry.conclusion || entry.status).replaceAll('_', ' ');
            const metadata = [`${workflow.name} #${entry.run_number}`, entry.head_sha?.slice(0, 7), entry.head_branch];
            const timing = [new Date(entry.created_at).toLocaleString(), runDuration(entry)];

            return (
              <View key={entry.id} style={{ ...field, flexDirection: 'row', alignItems: 'center' }}>
                <Pressable
                  accessibilityRole="button"
                  style={{ flex: 1, flexDirection: 'row', gap: 8, paddingVertical: 2 }}
                  onPress={() => setSelected(entry.id)}
                >
                  <Icon name={icon} color={colors[color]} size={18} />
                  <View style={{ flex: 1, gap: 4 }}>
                    <Text numberOfLines={2} style={{ ...foreground, fontWeight: '600', lineHeight: 18 }}>
                      {entry.subject}
                    </Text>
                    <Text numberOfLines={1} style={muted}>{metadata.filter(Boolean).join(' · ')}</Text>
                    <Text style={muted}>
                      <Text style={{ color: colors[color] }}>{status}</Text>
                      {' · '}{timing.filter(Boolean).join(' · ')}
                    </Text>
                  </View>
                </Pressable>
                {runLink(
                  target.repository,
                  entry.id,
                  entry.subject,
                  <View style={{ padding: 8 }}>
                    <Icon name="ExternalLink" color={colors.foreground} size={16} />
                  </View>,
                )}
              </View>
            );
          })}
        </>}
        {current && <>
          <View style={{ flexDirection: 'row', justifyContent: 'space-between', flexWrap: 'wrap', gap: 8 }}>
            <Pressable onPress={() => setSelected(undefined)}><Text style={foreground}>‹ All runs</Text></Pressable>
            {runLink(
              target.repository,
              current.id,
              current.subject,
              <Text style={{ ...foreground, textDecorationLine: 'underline' }}>Open on GitHub</Text>,
            )}
          </View>
          <Text selectable style={{ ...foreground, fontWeight: '600' }}>{current.subject}</Text>
          <Text style={foreground}>{describeRun(current, details.data ?? [])}</Text>
          {details.data?.map((job, index) => (
            <View key={index}>
              <Text style={foreground}>{job.name} · {job.conclusion || job.status}</Text>
              {job.steps?.map((step, position) => (
                <Text key={position} style={muted}>{step.name} · {step.conclusion || step.status}</Text>
              ))}
            </View>
          ))}
          {isComplete && <Text style={muted}>Log · last 32,000 characters</Text>}
          {tail.isLoading && <Text style={muted}>Loading log…</Text>}
          {tail.data && <Text selectable style={muted}>{tail.data}</Text>}
        </>}
        {!!error && <Text selectable style={{ color: colors.statusDanger }}>{String(error)}</Text>}
      </ScrollView>
    );
  };
}

function menu(summary: Readonly<Summary>): PluginButtonMenuEntry<PluginText>[] {
  const { workspaceId, repository, workflows } = summary;
  if (summary.error) {
    const message = summary.error;

    return [{
      kind: 'item',
      id: 'error',
      title: 'GitHub CLI error',
      icon: 'TriangleAlert',
      behavior: {
        kind: 'popover',
        Content: ({ theme }) => <Text selectable style={{ color: theme.colors.statusDanger }}>{message}</Text>,
      },
    }];
  }

  return workflows.map((workflow) => {
    const target = { workspaceId, repository, workflowId: workflow.id };
    const hasDuplicate = workflows.some((other) => other.id !== workflow.id && other.name === workflow.name);

    return {
      kind: 'item',
      id: `workflow-${workflow.id}`,
      title: (hasDuplicate ? `${workflow.name} · ${workflow.path}` : workflow.name),
      icon: ICON,
      behavior: {
        kind: 'menu',
        items: [
          {
            kind: 'item',
            id: `run-${workflow.id}`,
            title: 'Run',
            icon: 'Play',
            behavior: { kind: 'popover', Content: panel(target, workflow, true) },
          },
          {
            kind: 'item',
            id: `logs-${workflow.id}`,
            title: 'Logs',
            icon: 'History',
            behavior: { kind: 'popover', Content: panel(target, workflow, false) },
          },
        ],
      },
    };
  });
}

/** Keep popovers mounted across badge updates and remove stale workspace buttons. */
export default function contribute(client: PluginClientContext): () => void {
  const buttons = new Map<string, PluginButtonRegistration<PluginText>>();
  const keys = new Map<string, string>();
  const listeners = new Set<() => void>();
  let summaries: Summary[] = [];
  let isDisposed = false;
  let previous = '';
  const listen = (refresh: () => void) => {
    listeners.add(refresh);

    return () => listeners.delete(refresh);
  };
  const removeBadge = client.addWorkspaceRowBadgeItem({
    id: 'github-actions',
    title: TITLE,
    icon: ICON,
    Component: ({ workspaceId, theme }) => {
      const snapshot = useSyncExternalStore(listen, () => summaries);
      const summary = snapshot.find((entry) => entry.workspaceId === workspaceId);
      if (!summary?.current) {
        return null;
      }

      const run = summary.current;
      const tone = (run.status !== 'completed' ? 'info' : (run.conclusion === 'success' ? 'success' : 'danger'));

      const label = describeRun(run, summary.jobs);

      return (
        <WorkspaceActionBadge
          theme={theme}
          icon={ICON}
          tone={tone}
          label={label}
          accessibilityRole='link'
          accessibilityLabel={`Open ${label} on GitHub`}
          onPress={() => openRun(summary.repository, run.id)}
        />
      );
    },
  });

  const refresh = async (): Promise<void> => {
    try {
      const snapshot = await client.rpc(OVERVIEW, {});
      if (isDisposed) {
        return;
      }

      const next = snapshot.filter((entry) => entry.workflows.length || entry.error);
      const serialized = JSON.stringify(next);
      if (serialized === previous) {
        return;
      }

      summaries = next;
      for (const summary of summaries) {
        const { workspaceId, repository, workflows, error } = summary;
        const key = JSON.stringify([repository, workflows, error]);
        if (keys.get(workspaceId) === key) {
          continue;
        }

        const behavior = { kind: 'menu', items: menu(summary) } as const;
        const button = buttons.get(workspaceId);
        if (button) {
          button.update({ behavior });
        } else {
          buttons.set(workspaceId, client.addHeaderButton({
            id: `github-actions-${workspaceId.toLowerCase().replace(/[^a-z0-9-]/g, '-')}`,
            workspaceId,
            button: { title: TITLE, label: TITLE, icon: ICON, behavior },
          }));
        }
        keys.set(workspaceId, key);
      }

      for (const [workspaceId, button] of buttons) {
        if (!summaries.some((entry) => entry.workspaceId === workspaceId)) {
          button.remove();
          buttons.delete(workspaceId);
          keys.delete(workspaceId);
        }
      }

      previous = serialized;
      listeners.forEach((refreshBadge) => refreshBadge());
    } catch (error) {
      console.warn('GitHub Actions refresh failed', error);
    }
  };

  const activate = scheduleOverview(refresh, REFRESH_MS);
  const isAndroid = Platform.OS === 'android';
  const subscription = (
    isAndroid ?
    AppState.addEventListener('change', (state) => activate(state === 'active', 3500)) :
    undefined
  );
  activate(!isAndroid || AppState.currentState === 'active', (isAndroid ? 3500 : 0));

  return () => {
    isDisposed = true;
    subscription?.remove();
    activate(false);
    removeBadge();
    buttons.forEach((button) => button.remove());
  };
}
