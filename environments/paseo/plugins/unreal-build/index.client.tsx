import type {
  PluginButtonContentProps,
  PluginButtonMenuEntry,
  PluginButtonRegistration,
  PluginClientContext,
  PluginWorkspaceRowBadgeItemProps,
} from '@getpaseo/plugin/client';
import { WorkspaceRowBadge } from '@getpaseo/plugin/client/ui';
import type { ComponentType, ReactElement } from 'react';

import { BuildDetail } from './client/build-detail';
import { BuildStore, mostPressingFirst, useWorkspaceBuilds } from './client/build-store';
import { iconOf, isLive, shortLabelOf, toneOf } from './client/build-text';
import { StopForm, TestForm } from './client/task-forms';
import {
  unrealBuildWatch,
  unrealTaskRun,
  type UnrealBuildSnapshot,
  type UnrealBuildState,
  type UnrealProject,
  type UnrealTaskAction,
} from './shared/contracts';

/** The header button's tooltip, and the badge's toggle in the sidebar's Show menu. */
const TITLE = 'Unreal Engine';

/** The icon the badge item is listed with, and the header button's icon while no build is shown. */
const ITEM_ICON = 'Hammer';

/** The header button's label while no build is shown. */
const IDLE_LABEL = 'Unreal Engine';

/** The badge on a workspace row: the most pressing build of the workspace, or nothing. */
function buildBadge(store: BuildStore): ComponentType<PluginWorkspaceRowBadgeItemProps> {
  return function UnrealBuildBadge({ workspaceId }: PluginWorkspaceRowBadgeItemProps): ReactElement | null {
    const { builds } = useWorkspaceBuilds(store, workspaceId);
    const shown = builds[0];
    if (shown === undefined) {
      return null;
    }

    return <WorkspaceRowBadge icon={iconOf(shown)} label={shortLabelOf(shown)} tone={toneOf(shown)} />;
  };
}

/** The popover with every build of the workspace. */
function buildPopover(store: BuildStore): ComponentType<PluginButtonContentProps> {
  return function UnrealBuildPopover({ workspaceId, theme, layout }: PluginButtonContentProps): ReactElement {
    return <BuildDetail store={store} workspaceId={workspaceId} colors={theme.colors} isCompact={layout.compact} />;
  };
}

/** One header button on screen. */
interface ShownButton {
  // The handle that updates or removes it.
  registration: PluginButtonRegistration;

  // The label it shows, to skip updates that change nothing.
  label: string;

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
  return `unreal-build-${workspaceId.toLowerCase().replace(/[^a-z0-9-]/g, '-')}`;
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
    id: 'unreal-build',
    title: TITLE,
    icon: ITEM_ICON,
    Component: buildBadge(store),
  });
  const DetailPopover = buildPopover(store);

  const popoverOf = (
    key: string,
    make: () => ComponentType<PluginButtonContentProps>,
  ): ComponentType<PluginButtonContentProps> => {
    const known = popovers.get(key);
    if (known !== undefined) {
      return known;
    }

    const made = make();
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
    popoverOf(`stop|${project.workspaceId}|${project.projectRoot}`, () => (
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
      (error: unknown) => console.error(`[unreal-build] could not start ${action}:`, error),
    );
  };

  // The menu entries of one project; while its build runs, every task gives way to the stop.
  const projectItems = (project: UnrealProject, build: UnrealBuildState | undefined): PluginButtonMenuEntry[] => {
    const isBuildLive = (build !== undefined && isLive(build));

    return [
      (
        isBuildLive ?
        {
          kind: 'item',
          id: 'stop',
          title: 'Cancel Build…',
          icon: 'OctagonX',
          behavior: { kind: 'popover', Content: stopPopover(project) },
        } :
        {
          kind: 'item',
          id: 'build',
          title: 'Build',
          icon: 'Hammer',
          behavior: { kind: 'action', onPress: () => run(project, 'build') },
        }
      ),
      {
        kind: 'item',
        id: 'build-and-launch',
        title: 'Build and Launch Editor',
        icon: 'Play',
        disabled: isBuildLive,
        behavior: { kind: 'action', onPress: () => run(project, 'build-and-launch') },
      },
      {
        kind: 'item',
        id: 'launch',
        title: 'Launch Editor',
        icon: 'AppWindow',
        disabled: isBuildLive,
        behavior: { kind: 'action', onPress: () => run(project, 'launch') },
      },
      {
        kind: 'item',
        id: 'test',
        title: 'Run Automation Tests…',
        icon: 'FlaskConical',
        disabled: isBuildLive,
        behavior: { kind: 'popover', Content: testPopover(project) },
      },
      { kind: 'separator', id: 'clean-separator' },
      {
        kind: 'item',
        id: 'clean',
        title: 'Clean',
        icon: 'Eraser',
        disabled: isBuildLive,
        behavior: { kind: 'action', onPress: () => run(project, 'clean') },
      },
    ];
  };

  // The whole menu of a workspace: one project's entries inline, several projects as submenus.
  const menuOf = (entries: WorkspaceEntries): PluginButtonMenuEntry[] => {
    const buildOf = (project: UnrealProject): UnrealBuildState | undefined => (
      entries.builds.find((build) => build.projectRoot === project.projectRoot)
    );
    const items: PluginButtonMenuEntry[] = (
      entries.projects.length === 1 ?
      projectItems(entries.projects[0], buildOf(entries.projects[0])) :
      entries.projects.map((project, index) => ({
        kind: 'item',
        // Menu entry IDs keep to the same plain form as button IDs.
        id: `project-${index}`,
        title: project.projectName,
        icon: ITEM_ICON,
        behavior: { kind: 'menu', items: projectItems(project, buildOf(project)) },
      }))
    );

    if (entries.builds.length > 0) {
      if (items.length > 0) {
        items.push({ kind: 'separator', id: 'details-separator' });
      }
      items.push({
        kind: 'item',
        id: 'details',
        title: 'Build Details and Log',
        icon: 'ScrollText',
        behavior: { kind: 'popover', Content: DetailPopover },
      });
    }

    return items;
  };

  const unsubscribe = client.subscribe(unrealBuildWatch, {}, (event) => {
    store.receive(event);
    const grouped = entriesByWorkspace(event);

    for (const [workspaceId, entries] of grouped) {
      // The button shows the same build as the badge: the most pressing one.
      const build = mostPressingFirst(entries.builds)[0];
      const label = (build === undefined ? IDLE_LABEL : shortLabelOf(build));
      const icon = (build === undefined ? ITEM_ICON : iconOf(build));
      const menuKey = JSON.stringify({
        projects: entries.projects.map((project) => project.projectRoot),
        liveRoots: entries.builds.filter(isLive).map((liveBuild) => liveBuild.projectRoot),
        hasBuilds: entries.builds.length > 0,
      });
      const shown = buttons.get(workspaceId);

      if (shown === undefined) {
        const registration = client.addHeaderButton({
          id: buttonIdOf(workspaceId),
          workspaceId,
          button: { title: TITLE, label, icon, behavior: { kind: 'menu', items: menuOf(entries) } },
        });
        buttons.set(workspaceId, { registration, label, icon, menuKey });
        continue;
      }

      if (shown.label !== label || shown.icon !== icon) {
        shown.registration.update({ label, icon });
        shown.label = label;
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
