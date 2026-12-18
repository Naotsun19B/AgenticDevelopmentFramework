// The latest build list the daemon sent, shared by every badge and header
// popover of this client. One subscription feeds it; components read it through
// useSyncExternalStore, so a new list redraws only what reads it.

import { useSyncExternalStore } from 'react';

import {
  LIVE_PHASES,
  type UnrealBuildSnapshot,
  type UnrealBuildState,
  type UnrealProject,
} from '../shared/contracts';

/** The list as received, with the local time it arrived. */
export interface ReceivedBuilds {
  /** The builds of every workspace. */
  builds: readonly UnrealBuildState[];

  /** The UE projects of every workspace. */
  projects: readonly UnrealProject[];

  /**
   * This device's clock when the list arrived. A live build's elapsed time is
   * counted on from here, so the daemon's clock never has to agree with the phone's.
   */
  receivedAtMs: number;
}

/** Holds the latest list and tells its readers when it changes. */
export class BuildStore {
  // The latest list; starts empty until the first event.
  private received: ReceivedBuilds = { builds: [], projects: [], receivedAtMs: 0 };

  // The callbacks of the components that read the list.
  private readonly listeners = new Set<() => void>();

  /** Takes a new list from the daemon. */
  public receive(snapshot: UnrealBuildSnapshot): void {
    this.received = { builds: snapshot.builds, projects: snapshot.projects ?? [], receivedAtMs: Date.now() };
    for (const listener of this.listeners) {
      listener();
    }
  }

  /** The latest list; the same object until the next one arrives. */
  public readonly read = (): ReceivedBuilds => this.received;

  /** Registers a reader; returns the function that unregisters it. */
  public readonly listen = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };
}

/** The builds of one workspace, live first, then the newest; with the time the list arrived. */
export function useWorkspaceBuilds(store: BuildStore, workspaceId: string): {
  builds: UnrealBuildState[];
  receivedAtMs: number;
} {
  const received = useSyncExternalStore(store.listen, store.read);
  const builds = received.builds.filter((build) => build.workspaceId === workspaceId);

  return { builds: mostPressingFirst(builds), receivedAtMs: received.receivedAtMs };
}

/** Orders builds for showing: live builds first, then by start time, newest first. */
export function mostPressingFirst(builds: readonly UnrealBuildState[]): UnrealBuildState[] {
  const isLive = (build: UnrealBuildState): boolean => LIVE_PHASES.includes(build.phase);

  return [...builds].sort((left, right) => {
    if (isLive(left) !== isLive(right)) {
      return (isLive(left) ? -1 : 1);
    }

    return Date.parse(right.startedAt) - Date.parse(left.startedAt);
  });
}
