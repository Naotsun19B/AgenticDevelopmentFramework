import {
  type PluginButtonContentProps,
  type PluginButtonMenuEntry,
  type PluginButtonRegistration,
  type PluginClientContext,
  type PluginText,
  type PluginWorkspaceRowBadgeItemProps,
  useTranslation,
} from '@getpaseo/plugin/client';
import { WorkspaceRowBadge } from '@getpaseo/plugin/client/ui';
import type { ComponentType, ReactElement } from 'react';

import { View } from 'react-native';

import { BuildDetail } from './client/build-detail';
import { BuildStore, mostPressingFirst, useWorkspaceBuilds } from './client/build-store';
import { type Wording, iconOf, isLive, shortLabelOf, toneOf } from './client/build-text';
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
function buildBadge(store: BuildStore): ComponentType<PluginWorkspaceRowBadgeItemProps> {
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
          <WorkspaceRowBadge
            key={task.runId ?? task.projectRoot + task.startedAt}
            icon={iconOf(task)}
            label={labelOf(task)}
            tone={toneOf(task)}
          />
        ))}
      </View>
    );
  };
}

/** The popover with every build of the workspace. */
function buildPopover(store: BuildStore, taskKey?: string): ComponentType<PluginButtonContentProps> {
  return function UnrealBuildPopover({ workspaceId, theme, layout }: PluginButtonContentProps): ReactElement {
    return <BuildDetail taskKey={taskKey} store={store} workspaceId={workspaceId} colors={theme.colors} isCompact={layout.compact} />;
  };
}

/** One header button on screen. */
interface ShownButton {
  // The handle that updates or removes it.
  registration: PluginButtonRegistration<PluginText>;

  // The label it shows, as its message key and values, to skip updates that change nothing.
  labelKey: string;

  // The icon it shows.
  icon: string;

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

/** The header button's label: the build's short label, or the idle label while no build is shown. */
function buttonLabelOf<TText>(build: UnrealBuildState | undefined, word: Wording<TText>): TText {
  return (build === undefined ? word('header.idleLabel') : shortLabelOf(build, word));
}

/** What a message says before it is worded, as text that is equal for equal messages. */
function messageKeyOf(...message: unknown[]): string {
  return JSON.stringify(message);
}

/**
 * Shows the UE projects and builds the daemon watches: a badge on each
 * workspace row that has a build, and on each workspace that holds a UE
 * project a header button whose menu starts the build, editor, tests and
 * clean in a Paseo terminal, stops a running build, and opens the details.
 * The daemon sends the whole list on every change; one subscription feeds
 * every badge and popover, and each event adds, updates and removes buttons.
 */
export default function contribute(client: PluginClientContext): () => void {
  const store = new BuildStore();

  // The header button of each workspace that shows a project or a build, by workspace ID.
  const buttons = new Map<string, ShownButton>();

  // The popover components by what they act on, made once so an updated menu does not remount them.
  const popovers = new Map<string, ComponentType<PluginButtonContentProps>>();

  const removeBadge = client.addWorkspaceRowBadgeItem({
    id: 'unreal-tasks',
    title: messages.message('header.title'),
    icon: ITEM_ICON,
    Component: buildBadge(store),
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
          title: messages.message('menu.stop'),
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
    const tasks = mostPressingFirst(entries.builds);
    const activity = tasks.map((task): Entry => {
      const taskKey = task.runId ?? task.projectRoot + task.startedAt;
      const details = popoverOf('detail|' + taskKey, () => buildPopover(store, taskKey));
      const actions: Entry[] = [{
        kind: 'item',
        id: 'log',
        title: messages.message('menu.log'),
        icon: 'ScrollText',
        behavior: { kind: 'popover', Content: details },
      }];
      if (isLive(task) && (task.kind !== 'native' || task.acceptsStopRequest)) {
        actions.push({
          kind: 'item',
          id: 'cancel',
          title: messages.message('menu.stop'),
          icon: 'OctagonX',
          behavior: { kind: 'popover', Content: stopPopover({
            workspaceId: task.workspaceId,
            projectRoot: task.projectRoot,
            projectName: task.projectName,
            taskKey,
          }) },
        });
      }

      const label = (task.environment?.endsWith('/' + task.projectName) ?
        task.environment :
        [task.environment, task.projectName].filter(Boolean).join(' / ')
      );
      const progress = task.progress;
      const fraction = (progress?.total ? ` ${progress.done}/${progress.total}` : '');
      const state = (task.kind === 'test' ? 'Test' : 'Build') + fraction;
      actions.unshift({
        kind: 'item',
        id: 'phase',
        title: shortLabelOf(task, messages.message),
        disabled: true,
        icon: iconOf(task),
        behavior: { kind: 'action', onPress: () => undefined },
      });
      return {
        kind: 'item',
        id: 'task-' + taskKey,
        title: messages.message('menu.task', { label, state }),
        icon: iconOf(task),
        behavior: { kind: 'menu', items: actions },
      };
    });
    const sorted = [...entries.projects].sort((left, right) => Number(!!right.isCurrent) - Number(!!left.isCurrent));
    const trees = [...new Set(sorted.map((project) => project.treeRoot))];
    const hasMultipleTrees = trees.length > 1;
    if (activity.length > 0 && (hasMultipleTrees || activity.length > 1)) {
      items.push({
        kind: 'item',
        id: 'activity',
        title: messages.message('menu.status'),
        icon: 'Activity',
        behavior: { kind: 'menu', items: activity },
      });
      if (trees.length) {
        items.push({ kind: 'separator', id: 'tasks-separator' });
      }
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

    if (!hasMultipleTrees && activity.length === 1) {
      const task = tasks[0];
      const taskKey = task.runId ?? task.projectRoot + task.startedAt;
      if (trees.length === 1 && entries.projects.some((project) => project.projectRoot === task.projectRoot)) {
        items.push({
          kind: 'item',
          id: 'details',
          title: messages.message(task.kind === 'test' ? 'menu.testDetails' : 'menu.details'),
          icon: 'ScrollText',
          behavior: { kind: 'popover', Content: popoverOf('detail|' + taskKey, () => buildPopover(store, taskKey)) },
        });
      } else {
        items.push(...activity);
      }
    }
    return items;
  };

  const unsubscribe = client.subscribe(unrealBuildWatch, {}, (event) => {
    store.receive(event);
    const grouped = entriesByWorkspace(event);

    for (const [workspaceId, entries] of grouped) {
      // A recent failure stays visible when another command finishes successfully.
      const ordered = mostPressingFirst(entries.builds);
      const build = ordered.find(isLive) ?? ordered.find((task) => task.phase === 'failed') ?? ordered[0];
      const active = entries.builds.filter(isLive);
      const tests = active.filter((task) => task.kind === 'test').length;
      const label = (
        active.length > 1 ?
        messages.message('menu.active', { builds: active.length - tests, tests }) :
        buttonLabelOf(build, messages.message)
      );
      const labelKey = JSON.stringify(label);
      const icon = (build === undefined ? ITEM_ICON : iconOf(build));
      const menuKey = JSON.stringify({
        projects: entries.projects,
        tasks: entries.builds.map((task) => [
          task.runId, task.projectRoot, task.environment, task.startedAt, task.phase, shortLabelOf(task, messageKeyOf),
        ]),
      });
      const shown = buttons.get(workspaceId);

      if (shown === undefined) {
        const registration = client.addHeaderButton({
          id: buttonIdOf(workspaceId),
          workspaceId,
          button: {
            title: messages.message('header.title'),
            label,
            icon,
            behavior: { kind: 'menu', items: menuOf(entries) },
          },
        });
        buttons.set(workspaceId, { registration, labelKey, icon, menuKey });
        continue;
      }

      if (shown.labelKey !== labelKey || shown.icon !== icon) {
        shown.registration.update({ label, icon });
        shown.labelKey = labelKey;
        shown.icon = icon;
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
    for (const shown of buttons.values()) {
      shown.registration.remove();
    }
    buttons.clear();
    popovers.clear();
  };
}
