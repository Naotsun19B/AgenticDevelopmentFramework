import {
  type PluginButtonContentProps,
  type PluginButtonMenuEntry,
  type PluginButtonRegistration,
  type PluginClientContext,
  type PluginText,
  type PluginWorkspacePanelProps,
  type PluginWorkspaceRowBadgeItemProps,
  useTranslation,
} from '@getpaseo/plugin/client';
import { WorkspaceRowBadge } from '@getpaseo/plugin/client/ui';
import type { ComponentType, ReactElement } from 'react';

import { Pressable, View } from 'react-native';

import { BuildDetail } from './client/build-detail';
import { BuildStore, mostPressingFirst, useWorkspaceBuilds } from './client/build-store';
import { iconOf, isLive, shortLabelOf, toneOf } from './client/build-text';
import { StopForm, TestForm } from './client/task-forms';
import { messages } from './client/translations';
import {
  unrealBuildWatch,
  unrealTaskRun,
  type UnrealBuildSnapshot,
  type UnrealBuildState,
  type UnrealProject,
  type UnrealTaskAction,
} from './shared/contracts';

/** The icon the badge item is listed with, and the header button's icon while no build is shown. */
const ITEM_ICON = 'Hammer';

/** The badge on a workspace row: each task owned by this workspace. */
function buildBadge(
  store: BuildStore,
  openLog: (task: UnrealBuildState) => void,
): ComponentType<PluginWorkspaceRowBadgeItemProps> {
  return function UnrealBuildBadge({ workspaceId }: PluginWorkspaceRowBadgeItemProps): ReactElement | null {
    const { t } = useTranslation(messages);
    const { builds } = useWorkspaceBuilds(store, workspaceId);
    const visible = builds.filter((task) => task.showBadge !== false);
    const labelOf = (task: UnrealBuildState): string => {
      const hasPeers = visible.some((other) => (
        other.environment === task.environment && other.projectRoot !== task.projectRoot
      ));
      const label = (hasPeers ? task.environment + ' / ' + task.projectName : task.environment);
      return `[${label ?? task.projectName}] ${shortLabelOf(task, t)}`;
    };
    if (!visible.length) {
      return null;
    }

    return (
      <View style={{ flexShrink: 1, minWidth: 0, gap: 2 }}>
        {visible.map((task) => (
          <Pressable
            key={taskKeyOf(task)}
            accessibilityRole='button'
            accessibilityLabel={t('log.open', { label: labelOf(task) })}
            style={{ flexShrink: 1 }}
            onPress={(event) => {
              event.stopPropagation();
              openLog(task);
            }}
          >
            <WorkspaceRowBadge icon={iconOf(task)} label={labelOf(task)} tone={toneOf(task)} />
          </Pressable>
        ))}
      </View>
    );
  };
}

/** Native builds may acquire a run ID after the first watch event. */
function taskKeyOf(task: UnrealBuildState): string {
  const run = (task.kind === 'test' || task.kind === 'build' ? task.runId : null);
  return JSON.stringify([task.workspaceId, task.projectRoot, task.startedAt, run]);
}

/** Keep progress out of tab titles and stop commands. */
function taskTitle(task: UnrealBuildState): string {
  const name = (
    task.environment?.endsWith('/' + task.projectName) ?
    task.environment :
    [task.environment, task.projectName].filter(Boolean).join(' / ')
  );
  const time = new Date(task.startedAt);
  const started = (Number.isNaN(time.getTime()) ? task.startedAt : time.toLocaleTimeString());
  return [(task.kind === 'test' ? 'Test' : 'Build'), name, started].join(' · ');
}

/** One header button on screen. */
interface ShownButton {
  // The handle that updates or removes it.
  registration: PluginButtonRegistration<PluginText>;

  // What its menu was built from, to rebuild the menu only when that changes.
  menuKey: string;
}

/** The projects and builds of one workspace. */
interface WorkspaceEntries {
  // The workspace's UE projects, in the daemon's order.
  projects: UnrealProject[];

  // The workspace's builds.
  builds: UnrealBuildState[];
}

/**
 * The header button ID of a workspace. The app accepts only IDs matching
 * `^[a-z][a-z0-9-]*$`, and workspace IDs carry an underscore (`wks_...`).
 */
function buttonIdOf(workspaceId: string): string {
  return `unreal-tasks-${workspaceId.toLowerCase().replace(/[^a-z0-9-]/g, '-')}`;
}

/** Groups a snapshot by workspace. */
function entriesByWorkspace(snapshot: UnrealBuildSnapshot): Map<string, WorkspaceEntries> {
  const grouped = new Map<string, WorkspaceEntries>();
  const entriesOf = (workspaceId: string): WorkspaceEntries => {
    const entries = grouped.get(workspaceId) ?? { projects: [], builds: [] };
    grouped.set(workspaceId, entries);
    return entries;
  };

  for (const project of snapshot.projects ?? []) {
    entriesOf(project.workspaceId).projects.push(project);
  }

  for (const build of snapshot.builds) {
    entriesOf(build.workspaceId).builds.push(build);
  }

  return grouped;
}

/**
 * Shows the UE projects and builds the daemon watches: a badge on each
 * workspace row that has a build, and on each workspace that holds a UE
 * project a header button whose menu starts the build, editor, tests and
 * clean in a Paseo terminal, and stops running tasks. The badges open log tabs.
 * The daemon sends the whole list on every change; one subscription feeds
 * every badge and popover, and each event adds, updates and removes buttons.
 */
export default function contribute(client: PluginClientContext): () => void {
  const store = new BuildStore();

  // The header button of each workspace that shows a project or a build, by workspace ID.
  const buttons = new Map<string, ShownButton>();

  // The popover components by what they act on, made once so an updated menu does not remount them.
  const popovers = new Map<string, ComponentType<PluginButtonContentProps>>();

  // Each workspace panel has one identity. Register only the logs the user opens.
  const logs = new Map<string, {
    // Paseo's panel identity.
    id: string;

    // Release the registration and subscriptions together.
    dispose: () => void;
  }>();
  let nextLog = 0;
  const openLog = (task: UnrealBuildState): void => {
    const key = taskKeyOf(task);
    const { workspaceId } = task;
    const known = logs.get(key);
    if (known) {
      client.openPanel(known.id, { workspaceId, location: 'workspace' });
      return;
    }

    const id = 'log-' + Date.now() + '-' + ++nextLog;
    const layout = client.workspaceLayout(workspaceId);
    const matches = (candidate: UnrealBuildState): boolean => taskKeyOf(candidate) === key;
    let latest = task;
    const removePanel = client.addWorkspacePanel({
      id,
      title: taskTitle(task),
      icon: 'ScrollText',
      locations: ['workspace'],
      Component({ theme, layout: panelLayout, workspaceId: owner }: PluginWorkspacePanelProps) {
        if (owner !== workspaceId) {
          return null;
        }

        return (
          <BuildDetail
            store={store}
            initial={latest}
            matches={matches}
            colors={theme.colors}
            isCompact={panelLayout.compact}
          />
        );
      },
    });

    // A background tab may unmount before the final snapshot arrives.
    const stopTracking = store.listen(() => {
      latest = store.read().builds.find(matches) ?? latest;
    });
    const dispose = (): void => {
      stopWatching();
      stopTracking();
      logs.delete(key);
      removePanel();
    };
    // Navigation may change the focused workspace before it adds the tab.
    const hasTab = (): boolean => layout.get().tabs.some((tab) => tab.panelId === 'unreal-tasks/' + id);
    let hasOpened = false;
    const stopWatching = layout.subscribe(() => {
      if (hasTab()) {
        hasOpened = true;
      } else if (hasOpened) {
        dispose();
      }
    });
    logs.set(key, { id, dispose });
    try {
      client.openPanel(id, { workspaceId, location: 'workspace' });
      hasOpened = hasOpened || hasTab();
    } catch (error) {
      dispose();
      throw error;
    }
  };

  const removeBadge = client.addWorkspaceRowBadgeItem({
    id: 'unreal-tasks',
    title: messages.message('header.title'),
    icon: ITEM_ICON,
    Component: buildBadge(store, openLog),
  });

  const popoverOf = (
    key: string,
    make: () => ComponentType<PluginButtonContentProps>,
  ): ComponentType<PluginButtonContentProps> => {
    const known = popovers.get(key);
    if (known !== undefined) {
      return known;
    }

    const made = make();
    // Registrations retain their own references while open. Bound cached factories for expired runs.
    if (popovers.size >= 256) {
      popovers.delete(popovers.keys().next().value!);
    }
    popovers.set(key, made);
    return made;
  };

  const testPopover = (project: UnrealProject): ComponentType<PluginButtonContentProps> => (
    popoverOf(`test|${project.workspaceId}|${project.projectRoot}`, () => (
      function UnrealTestPopover({ theme, layout, close }: PluginButtonContentProps): ReactElement {
        return (
          <TestForm
            store={store}
            workspaceId={project.workspaceId}
            project={project}
            colors={theme.colors}
            isCompact={layout.compact}
            close={close}
          />
        );
      }
    ))
  );

  const stopPopover = (project: UnrealProject): ComponentType<PluginButtonContentProps> => (
    popoverOf(`stop|${project.workspaceId}|${project.projectRoot}|${project.taskKey}`, () => (
      function UnrealStopPopover({ theme, layout, close }: PluginButtonContentProps): ReactElement {
        return (
          <StopForm
            store={store}
            workspaceId={project.workspaceId}
            project={project}
            colors={theme.colors}
            isCompact={layout.compact}
            close={close}
          />
        );
      }
    ))
  );

  // Starts a task that needs no input. Its terminal joins the workspace's tabs
  // without taking the front, so a conversation with the agent is never interrupted.
  const run = (project: UnrealProject, action: UnrealTaskAction): void => {
    client.rpc(unrealTaskRun, { workspaceId: project.workspaceId, projectRoot: project.projectRoot, action }).catch(
      (error: unknown) => console.error(`[unreal-tasks] could not start ${action}:`, error),
    );
  };

  // The menu entries of one project; while its build runs, every task gives way to the stop.
  const projectItems = (
    project: UnrealProject,
    build: UnrealBuildState | undefined,
  ): PluginButtonMenuEntry<PluginText>[] => {
    const isBuildLive = (build !== undefined && isLive(build));

    return [
      (
        isBuildLive ?
        {
          kind: 'item',
          id: 'stop',
          title: messages.message('menu.stopTask', { label: taskTitle(build) }),
          icon: 'OctagonX',
          behavior: { kind: 'popover', Content: stopPopover(project) },
        } :
        {
          kind: 'item',
          id: 'build',
          title: messages.message('menu.build'),
          icon: 'Hammer',
          behavior: { kind: 'action', onPress: () => run(project, 'build') },
        }
      ),
      {
        kind: 'item',
        id: 'build-and-launch',
        title: messages.message('menu.buildAndLaunch'),
        icon: 'Play',
        disabled: isBuildLive,
        behavior: { kind: 'action', onPress: () => run(project, 'build-and-launch') },
      },
      {
        kind: 'item',
        id: 'launch',
        title: messages.message('menu.launch'),
        icon: 'AppWindow',
        disabled: isBuildLive,
        behavior: { kind: 'action', onPress: () => run(project, 'launch') },
      },
      {
        kind: 'item',
        id: 'test',
        title: messages.message('menu.runTests'),
        icon: 'FlaskConical',
        disabled: isBuildLive,
        behavior: { kind: 'popover', Content: testPopover(project) },
      },
      { kind: 'separator', id: 'clean-separator' },
      {
        kind: 'item',
        id: 'clean',
        title: messages.message('menu.clean'),
        icon: 'Eraser',
        disabled: isBuildLive,
        behavior: { kind: 'action', onPress: () => run(project, 'clean') },
      },
    ];
  };

  type Entry = PluginButtonMenuEntry<PluginText>;
  const menuOf = (entries: WorkspaceEntries): Entry[] => {
    const items: Entry[] = [];
    const tasks = entries.builds;
    const sorted = [...entries.projects].sort((left, right) => Number(!!right.isCurrent) - Number(!!left.isCurrent));
    const trees = [...new Set(sorted.map((project) => project.treeRoot))];
    const hasMultipleTrees = trees.length > 1;
    // Keep stop actions for concurrent runs and projects outside the launch list.
    for (const task of tasks) {
      const primary = tasks.find((candidate) => candidate.projectRoot === task.projectRoot);
      if (primary === task && entries.projects.some((project) => project.projectRoot === task.projectRoot)) {
        continue;
      }

      if (task.kind === 'native' && !task.acceptsStopRequest) {
        continue;
      }

      const taskKey = task.runId ?? task.projectRoot + task.startedAt;
      items.push({
        kind: 'item',
        id: 'stop-' + taskKey,
        title: messages.message('menu.stopTask', { label: taskTitle(task) }),
        icon: 'OctagonX',
        behavior: { kind: 'popover', Content: stopPopover({
          workspaceId: task.workspaceId,
          projectRoot: task.projectRoot,
          projectName: task.projectName,
          taskKey,
        }) },
      });
    }

    for (const root of trees) {
      const projects = entries.projects.filter((project) => project.treeRoot === root);
      const treeItems = projects.flatMap((project): Entry[] => {
        const live = tasks.find((task) => task.projectRoot === project.projectRoot && isLive(task));
        const actions = projectItems({
          ...project,
          taskKey: live?.runId ?? (live && live.projectRoot + live.startedAt),
        }, live);
        if (hasMultipleTrees || projects.length > 1) {
          actions.unshift({
            kind: 'item',
            id: 'path',
            title: project.projectRoot,
            disabled: true,
            icon: 'Folder',
            behavior: { kind: 'action', onPress: () => undefined },
          });
        }

        return (projects.length === 1 ? actions : [{
          kind: 'item',
          id: 'project-' + project.projectRoot,
          title: project.projectName,
          icon: ITEM_ICON,
          behavior: { kind: 'menu', items: actions },
        }]);
      });
      if (hasMultipleTrees) {
        items.push({
          kind: 'item',
          id: 'tree-' + root,
          title: projects[0].tree ?? root ?? '',
          icon: 'GitBranch',
          behavior: { kind: 'menu', items: treeItems },
        });
      } else {
        items.push(...treeItems);
      }
    }

    return items;
  };

  const unsubscribe = client.subscribe(unrealBuildWatch, {}, (event) => {
    store.receive(event);
    const grouped = entriesByWorkspace(event);

    for (const [workspaceId, entries] of grouped) {
      // Only changes to available actions should replace an open menu.
      entries.builds = mostPressingFirst(entries.builds.filter(isLive));
      if (!entries.projects.length && !entries.builds.some((task) => task.kind !== 'native' || task.acceptsStopRequest)) {
        grouped.delete(workspaceId);
        continue;
      }

      const menuKey = JSON.stringify({
        projects: entries.projects,
        tasks: entries.builds.map((task) => [
          task.runId, task.projectRoot, task.environment, task.startedAt, task.kind, task.acceptsStopRequest,
        ]),
      });
      const shown = buttons.get(workspaceId);

      if (shown === undefined) {
        const registration = client.addHeaderButton({
          id: buttonIdOf(workspaceId),
          workspaceId,
          button: {
            title: messages.message('header.title'),
            label: messages.message('header.idleLabel'),
            icon: ITEM_ICON,
            behavior: { kind: 'menu', items: menuOf(entries) },
          },
        });
        buttons.set(workspaceId, { registration, menuKey });
        continue;
      }

      if (shown.menuKey !== menuKey) {
        shown.registration.update({ behavior: { kind: 'menu', items: menuOf(entries) } });
        shown.menuKey = menuKey;
      }
    }

    for (const [workspaceId, shown] of buttons) {
      if (!grouped.has(workspaceId)) {
        shown.registration.remove();
        buttons.delete(workspaceId);
      }
    }
  });

  return () => {
    unsubscribe();
    removeBadge();
    for (const log of logs.values()) {
      log.dispose();
    }
    for (const shown of buttons.values()) {
      shown.registration.remove();
    }
    buttons.clear();
    popovers.clear();
  };
}
