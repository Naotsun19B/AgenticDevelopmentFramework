// The plugin's tab under Settings > Plugins. Each change is sent at once to the
// daemon side, which hands it to the peer pack's peer.py; the tab then draws
// the routing peer.py printed after the change, so it never shows a value the
// file does not hold.

import { type PluginSurfaceProps, useRpc } from '@getpaseo/plugin/client';
import { Loading, ScrollView, SettingsSection, SettingsSwitch } from '@getpaseo/plugin/client/ui';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { type ReactElement, type ReactNode, useState } from 'react';
import { Pressable, Text, View } from 'react-native';

import {
  type PeerDefinitionView,
  type PeerRouting,
  type RoutingAnswer,
  type RoutingChange,
  type UseView,
  peerRoutingChange,
  peerRoutingRead,
} from '../shared/contracts';
import { PeerListEditor, type ThemeColors } from './peer-list-editor';
import { cellSummary, effectiveCell, isStuckOnSameHarness } from './routing-cells';

/** The query key of the routing. */
const ROUTING_QUERY_KEY = ['peer-settings', 'routing'] as const;

/** The text size of the body. */
const BODY_FONT_SIZE = 13;

/** The text size of the notes. */
const NOTE_FONT_SIZE = 12;

/** The text size of a use's heading inside a section. */
const USE_TITLE_FONT_SIZE = 14;

/** What the tab passes down to each block. */
interface BlockServices {
  // Every defined peer.
  peers: readonly PeerDefinitionView[];

  // Whether the controls ignore presses.
  isDisabled: boolean;

  // The colours to draw with.
  colors: ThemeColors;

  // Sends one change.
  send: (change: RoutingChange) => void;
}

/** A use's heading: its name and what it is for. */
function UseHeading({ use, colors }: { use: UseView; colors: ThemeColors }): ReactElement {
  const details = [use.description, (use.mode !== null ? `${use.mode} requests` : '')].filter((text) => text !== '');
  return (
    <View style={{ gap: 2 }}>
      <Text style={{ color: colors.foreground, fontSize: USE_TITLE_FONT_SIZE, fontWeight: '600' }}>{use.name}</Text>
      {details.length > 0 && (
        <Text style={{ color: colors.foregroundMuted, fontSize: NOTE_FONT_SIZE }}>{details.join(' · ')}</Text>
      )}
    </View>
  );
}

/** A box around one use's controls. */
function UseBox({ colors, children }: { colors: ThemeColors; children: ReactNode }): ReactElement {
  return (
    <View style={{ gap: 8, padding: 12, borderRadius: 8, borderWidth: 1, borderColor: colors.border }}>
      {children}
    </View>
  );
}

/** The default of one use: its switch, its peers, and its permission for the same harness. */
function UseDefaultBlock({ services, use }: { services: BlockServices; use: UseView }): ReactElement {
  const { peers, isDisabled, colors, send } = services;
  return (
    <UseBox colors={colors}>
      <UseHeading use={use} colors={colors} />
      <SettingsSwitch
        label='On'
        hint='Off sends these requests to no peer, whatever is set below and per harness.'
        value={use.enabled}
        disabled={isDisabled}
        onValueChange={(value) => send({ use: use.name, enabled: value })}
      />
      <PeerListEditor
        peers={peers}
        chosen={use.peer}
        mode={use.mode}
        isDisabled={isDisabled}
        colors={colors}
        onChange={(names) => send({ use: use.name, peer: names })}
      />
      <SettingsSwitch
        label='Allow a peer of the asking harness'
        hint='Asking your own kind is not a second view, so this is off unless you turn it on.'
        value={use.allowSameHarness}
        disabled={isDisabled}
        onValueChange={(value) => send({ use: use.name, allowSameHarness: value })}
      />
    </UseBox>
  );
}

/** One cell: the requests of a use asked from one harness, following the default or with its own values. */
function HarnessCellBlock({ services, use, harness }: {
  // What the blocks share.
  services: BlockServices;

  // The use of the cell.
  use: UseView;

  // The asking harness of the cell.
  harness: string;
}): ReactElement {
  const { peers, isDisabled, colors, send } = services;
  const cell = effectiveCell(use, harness);
  const isFollowingDefault = (cell.override === null);
  const isStuck = isStuckOnSameHarness(peers, harness, cell);

  const follow = (shouldFollow: boolean): void => {
    if (shouldFollow) {
      send({ use: use.name, harness, inherit: true });
      return;
    }

    // Start the override from the values that apply now, so nothing changes until the user edits it.
    send({ use: use.name, harness, peer: [...cell.peerNames], allowSameHarness: cell.allowsSameHarness });
  };

  return (
    <UseBox colors={colors}>
      <UseHeading use={use} colors={colors} />
      <SettingsSwitch
        label="Follow the use's default"
        hint={(isFollowingDefault ? cellSummary(cell) : 'Off: the values below apply to requests from this harness.')}
        value={isFollowingDefault}
        disabled={isDisabled}
        onValueChange={follow}
      />
      {!isFollowingDefault && (
        <View style={{ gap: 8 }}>
          {cell.isPeerFromUse && (
            <Text style={{ color: colors.foregroundMuted, fontSize: NOTE_FONT_SIZE }}>
              The peers come from the use's default until you change them here.
            </Text>
          )}
          <PeerListEditor
            peers={peers}
            chosen={cell.peerNames}
            mode={use.mode}
            isDisabled={isDisabled}
            colors={colors}
            onChange={(names) => send({ use: use.name, harness, peer: names })}
          />
          <SettingsSwitch
            label={`Allow a peer of ${harness}`}
            hint={(cell.isSameHarnessFromUse ? "From the use's default until you change it here." : undefined)}
            value={cell.allowsSameHarness}
            disabled={isDisabled}
            onValueChange={(value) => send({ use: use.name, harness, allowSameHarness: value })}
          />
        </View>
      )}
      {isStuck && (
        <Text style={{ color: colors.statusWarning, fontSize: NOTE_FONT_SIZE }}>
          {`Every listed peer belongs to ${harness} and a peer of ${harness} is not allowed, ` +
            `so requests from ${harness} find no peer.`}
        </Text>
      )}
    </UseBox>
  );
}

/** One defined peer, shown and not edited. */
function PeerDefinitionRow({ peer, colors }: { peer: PeerDefinitionView; colors: ThemeColors }): ReactElement {
  const lines = (
    peer.problem !== '' ?
    [peer.problem] :
    [
      `harness: ${peer.harness ?? 'none'}`,
      `started with: ${(peer.startedWith.length > 0 ? peer.startedWith.join(' ') : 'no command')}` +
        (peer.isFound ? '' : ' (not found)'),
      `read: ${(peer.readArguments !== null ? peer.readArguments.join(' ') : 'none')}`,
      `write: ${(peer.writeArguments !== null ? peer.writeArguments.join(' ') : 'none')}`,
      `last message: ${peer.lastMessage ?? 'none'}`,
    ]
  );
  return (
    <View style={{ gap: 2, paddingVertical: 4 }}>
      <Text style={{ color: colors.foreground, fontSize: BODY_FONT_SIZE, fontWeight: '600' }}>{peer.name}</Text>
      {lines.map((line) => (
        <Text key={line} style={{ color: colors.foregroundMuted, fontSize: NOTE_FONT_SIZE }} selectable={true}>
          {line}
        </Text>
      ))}
    </View>
  );
}

/** Why the settings cannot be changed, or null when they can. */
function lockedReason(routing: PeerRouting): string | null {
  if (!routing.settings.exists) {
    return "There are no peer settings yet. Create them with the peer pack's settings skill: init (peer.py init).";
  }

  if (!routing.settings.canBeWritten) {
    return `The peer settings cannot be read (${routing.settings.problem}). Fix the file; it is never overwritten.`;
  }

  return null;
}

/** A line of text that reloads the routing when pressed. */
function ReloadLink({ colors, onPress }: { colors: ThemeColors; onPress: () => void }): ReactElement {
  return (
    <Pressable accessibilityRole='button' accessibilityLabel='Reload the peer settings' onPress={onPress}>
      <Text style={{ color: colors.accent, fontSize: NOTE_FONT_SIZE }}>Reload</Text>
    </Pressable>
  );
}

/** Why the routing could not be read, with a way to try again. */
function ReadFailure({ reason, colors, onReload }: {
  // Why the read failed.
  reason: string;

  // The colours to draw with.
  colors: ThemeColors;

  // Reads the routing again.
  onReload: () => void;
}): ReactElement {
  return (
    <View style={{ gap: 8 }}>
      <Text style={{ color: colors.statusDanger, fontSize: BODY_FONT_SIZE }}>
        {`The peer settings could not be read: ${reason}`}
      </Text>
      <Text style={{ color: colors.foregroundMuted, fontSize: NOTE_FONT_SIZE }}>
        The peer pack has to be installed for this tab to work.
      </Text>
      <ReloadLink colors={colors} onPress={onReload} />
    </View>
  );
}

/** The tab: the routing by use and by asking harness, and the peers as they are defined. */
export function PeerSettingsScreen({ theme, layout }: PluginSurfaceProps): ReactElement {
  const colors = theme.colors;
  const readRouting = useRpc(peerRoutingRead);
  const changeRouting = useRpc(peerRoutingChange);
  const queryClient = useQueryClient();
  const routingQuery = useQuery({ queryKey: ROUTING_QUERY_KEY, queryFn: () => readRouting({}) });
  const [isSaving, setIsSaving] = useState(false);
  const [changeError, setChangeError] = useState<string | null>(null);

  const reload = (): void => {
    void queryClient.invalidateQueries({ queryKey: ROUTING_QUERY_KEY });
  };

  const send = (change: RoutingChange): void => {
    setIsSaving(true);
    setChangeError(null);
    changeRouting({ changes: [change] }).then(
      (answer: RoutingAnswer) => {
        if (answer.routing !== null) {
          queryClient.setQueryData(ROUTING_QUERY_KEY, answer);
        }

        setChangeError((answer.reason === null ? null : `Not saved: ${answer.reason}`));
        setIsSaving(false);
      },
      (error: unknown) => {
        setChangeError(`Not saved: ${(error instanceof Error ? error.message : String(error))}`);
        setIsSaving(false);
      },
    );
  };

  const padding = (layout.compact ? 16 : 24);
  const answer = routingQuery.data;
  const routing = answer?.routing ?? null;
  if (routing === null) {
    const readError = (
      answer?.reason ??
      (routingQuery.error !== null ? String(routingQuery.error) : null)
    );
    return (
      <View style={{ flex: 1, padding, gap: 8, backgroundColor: colors.surface0 }}>
        {(readError === null ? <Loading /> : <ReadFailure reason={readError} colors={colors} onReload={reload} />)}
      </View>
    );
  }

  const locked = lockedReason(routing);
  const services: BlockServices = {
    peers: routing.peers,
    isDisabled: (isSaving || locked !== null),
    colors,
    send,
  };

  return (
    <ScrollView style={{ flex: 1, backgroundColor: colors.surface0 }}>
      <View style={{ padding, gap: 16 }}>
        <View style={{ gap: 4 }}>
          <Text style={{ color: colors.foregroundMuted, fontSize: NOTE_FONT_SIZE }} selectable={true}>
            {`Settings: ${routing.settings.path}`}
          </Text>
          {locked !== null && (
            <Text style={{ color: colors.statusWarning, fontSize: BODY_FONT_SIZE }}>{locked}</Text>
          )}
          {changeError !== null && (
            <Text style={{ color: colors.statusDanger, fontSize: BODY_FONT_SIZE }}>{changeError}</Text>
          )}
          <ReloadLink colors={colors} onPress={reload} />
        </View>
        <SettingsSection title='Default of each use'>
          <View style={{ gap: 12 }}>
            <Text style={{ color: colors.foregroundMuted, fontSize: NOTE_FONT_SIZE }}>
              Applies to requests from every harness that has no values of its own below. Peers are tried in
              order; the first that can take the request does.
            </Text>
            {routing.uses.map((use) => <UseDefaultBlock key={use.name} services={services} use={use} />)}
          </View>
        </SettingsSection>
        {routing.harnesses.map((harness) => (
          <SettingsSection key={harness} title={`Requests from ${harness}`}>
            <View style={{ gap: 12 }}>
              {routing.uses.map((use) => (
                <HarnessCellBlock key={use.name} services={services} use={use} harness={harness} />
              ))}
            </View>
          </SettingsSection>
        ))}
        {routing.harnesses.length === 0 && (
          <Text style={{ color: colors.foregroundMuted, fontSize: NOTE_FONT_SIZE }}>
            No peer names a harness, so there is nothing to set per asking harness.
          </Text>
        )}
        <SettingsSection title='Peers'>
          <View style={{ gap: 8 }}>
            <Text style={{ color: colors.foregroundMuted, fontSize: NOTE_FONT_SIZE }}>
              Shown only. Change a peer's command or arguments in the settings file.
            </Text>
            {routing.peers.length === 0 && (
              <Text style={{ color: colors.foregroundMuted, fontSize: BODY_FONT_SIZE }}>No peer is defined.</Text>
            )}
            {routing.peers.map((peer) => <PeerDefinitionRow key={peer.name} peer={peer} colors={colors} />)}
          </View>
        </SettingsSection>
      </View>
    </ScrollView>
  );
}
