// The panels of Plugin Settings that edit the peer pack's routing: Peer Routing
// (the fields of second opinions), Delegation (work requests) and the delegation
// part of Workflow. Each shows only the uses it is given. Each change is sent at
// once to the daemon side, which hands it to the peer pack's peer.py; the panel
// then draws the routing peer.py printed after the change, so it never shows a
// value the file does not hold. The providers the Paseo host can use are added
// to the asking harnesses, and to the peers when the pack knows how to start them.

import { usePaseo, useRpc, useTranslation } from '@getpaseo/plugin/client';
import { Loading, SettingsSection, SettingsSwitch } from '@getpaseo/plugin/client/ui';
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
} from '../../shared/peer-contracts';
import type { PanelProps } from '../panel-props';
import { PeerListEditor, type ThemeColors } from './peer-list-editor';
import {
  type KnownProviders,
  NO_KNOWN_PROVIDERS,
  knownProvidersOf,
  offeredPeers,
  providersWithoutPeer,
  shownHarnesses,
  undefinedPeers,
} from './peer-providers';
import { cellSummary, effectiveCell, effectiveCellOfUse, isStuckOnSameHarness } from './routing-cells';
import { type Translate, messages } from './translations';

/** The query key of the providers of the Paseo host. */
const PROVIDERS_QUERY_KEY = ['plugin-settings', 'peer-providers'] as const;

/** The start of the query key of the routing; the harnesses asked for follow it. */
const ROUTING_QUERY_KEY = ['plugin-settings', 'peer-routing'] as const;

/** The text size of the body. */
const BODY_FONT_SIZE = 13;

/** The text size of the notes. */
const NOTE_FONT_SIZE = 12;

/** The text size of a use's heading inside a section. */
const USE_TITLE_FONT_SIZE = 14;

/** The peer pack's settings skill that creates the settings. */
const INIT_SKILL = 'init';

/** The command the settings skill runs to create the settings. */
const INIT_COMMAND = 'peer.py init';

/** What the tab passes down to each block. */
interface BlockServices {
  // Every defined peer, then the pack's own definitions the settings lack.
  peers: readonly PeerDefinitionView[];

  // The peers that can be added to a list.
  offeredPeers: readonly PeerDefinitionView[];

  // Whether the controls ignore presses.
  isDisabled: boolean;

  // The colours to draw with.
  colors: ThemeColors;

  // Sends one change.
  send: (change: RoutingChange) => void;
}

/** The direction of a use's requests in words, or an empty string when it is not known. */
function modeText(mode: string | null, t: Translate): string {
  if (mode === null) {
    return '';
  }

  if (mode === 'read') {
    return t('use.readRequests');
  }

  if (mode === 'write') {
    return t('use.writeRequests');
  }

  return t('use.otherRequests', { mode });
}

/** A use's heading: its name and what it is for. */
function UseHeading({ use, colors }: { use: UseView; colors: ThemeColors }): ReactElement {
  const { t } = useTranslation(messages);
  const details = [use.description, modeText(use.mode, t)].filter((text) => text !== '');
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

/** Whether every value of `use` comes from the use it inherits from, with no override of its own. */
function isFollowingInherited(use: UseView): boolean {
  return (
    use.inheritsFrom !== undefined &&
    use.inheritsFrom !== null &&
    use.valueFrom !== undefined &&
    use.valueFrom.peer === 'inherited' &&
    use.valueFrom.allowSameHarness === 'inherited' &&
    use.valueFrom.enabled === 'inherited' &&
    Object.keys(use.byHarness).length === 0
  );
}

/** The default of one use: its switch, its peers, and its permission for the same harness. */
function UseDefaultBlock({ services, use }: { services: BlockServices; use: UseView }): ReactElement {
  const { peers, isDisabled, colors, send } = services;
  const { t } = useTranslation(messages);
  const parentUse = use.inheritsFrom ?? null;
  const isFollowing = isFollowingInherited(use);
  const inheritedHint = (isInherited: boolean): string | undefined => (
    parentUse !== null && isInherited ? t('use.inheritedValue', { use: parentUse }) : undefined
  );

  const follow = (shouldFollow: boolean): void => {
    if (shouldFollow) {
      send({ use: use.name, inherit: true });
      return;
    }

    // Start the field's own values from the ones that apply now, so nothing changes until the user edits them.
    send({ use: use.name, peer: [...use.peer], allowSameHarness: use.allowSameHarness, enabled: use.enabled });
  };

  return (
    <UseBox colors={colors}>
      <UseHeading use={use} colors={colors} />
      {parentUse !== null && (
        <SettingsSwitch
          label={t('use.followLabel', { use: parentUse })}
          hint={(
            isFollowing ?
            t('use.followHint', { use: parentUse, summary: cellSummary(effectiveCellOfUse(use), t) }) :
            t('use.followOffHint', { use: parentUse })
          )}
          value={isFollowing}
          disabled={isDisabled}
          onValueChange={follow}
        />
      )}
      {!isFollowing && (
        <View style={{ gap: 8 }}>
          <SettingsSwitch
            label={t('use.enabledLabel')}
            hint={inheritedHint(use.valueFrom?.enabled === 'inherited') ?? t('use.enabledHint')}
            value={use.enabled}
            disabled={isDisabled}
            onValueChange={(value) => send({ use: use.name, enabled: value })}
          />
          {use.valueFrom?.peer === 'inherited' && parentUse !== null && (
            <Text style={{ color: colors.foregroundMuted, fontSize: NOTE_FONT_SIZE }}>
              {t('cell.peersInherited', { use: parentUse })}
            </Text>
          )}
          <PeerListEditor
            peers={peers}
            offeredPeers={services.offeredPeers}
            chosen={use.peer}
            mode={use.mode}
            isDisabled={isDisabled}
            colors={colors}
            onChange={(names) => send({ use: use.name, peer: names })}
          />
          <SettingsSwitch
            label={t('use.allowSameHarnessLabel')}
            hint={inheritedHint(use.valueFrom?.allowSameHarness === 'inherited') ?? t('use.allowSameHarnessHint')}
            value={use.allowSameHarness}
            disabled={isDisabled}
            onValueChange={(value) => send({ use: use.name, allowSameHarness: value })}
          />
        </View>
      )}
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
  const { t } = useTranslation(messages);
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
        label={t('cell.followLabel')}
        hint={(isFollowingDefault ? cellSummary(cell, t) : t('cell.followOffHint'))}
        value={isFollowingDefault}
        disabled={isDisabled}
        onValueChange={follow}
      />
      {!isFollowingDefault && (
        <View style={{ gap: 8 }}>
          {cell.isPeerFromUse && (
            <Text style={{ color: colors.foregroundMuted, fontSize: NOTE_FONT_SIZE }}>
              {(
                cell.isPeerInherited && use.inheritsFrom ?
                t('cell.peersInherited', { use: use.inheritsFrom }) :
                t('cell.peersFromUse')
              )}
            </Text>
          )}
          <PeerListEditor
            peers={peers}
            offeredPeers={services.offeredPeers}
            chosen={cell.peerNames}
            mode={use.mode}
            isDisabled={isDisabled}
            colors={colors}
            onChange={(names) => send({ use: use.name, harness, peer: names })}
          />
          <SettingsSwitch
            label={t('cell.allowHarnessLabel', { harness })}
            hint={(
              cell.isSameHarnessFromUse ?
              (
                cell.isSameHarnessInherited && use.inheritsFrom ?
                t('cell.sameHarnessInherited', { use: use.inheritsFrom }) :
                t('cell.sameHarnessFromUse')
              ) :
              undefined
            )}
            value={cell.allowsSameHarness}
            disabled={isDisabled}
            onValueChange={(value) => send({ use: use.name, harness, allowSameHarness: value })}
          />
        </View>
      )}
      {isStuck && (
        <Text style={{ color: colors.statusWarning, fontSize: NOTE_FONT_SIZE }}>{t('cell.stuck', { harness })}</Text>
      )}
    </UseBox>
  );
}

/** One peer, shown and not edited. */
function PeerDefinitionRow({ peer, isDefined, colors }: {
  // The peer.
  peer: PeerDefinitionView;

  // Whether the settings define the peer, rather than only the pack.
  isDefined: boolean;

  // The colours to draw with.
  colors: ThemeColors;
}): ReactElement {
  const { t } = useTranslation(messages);
  const none = t('peer.none');
  const command = (peer.startedWith.length > 0 ? peer.startedWith.join(' ') : t('peer.noCommand'));
  const lines = (
    peer.problem !== '' ?
    [peer.problem] :
    [
      t('peer.harness', { harness: peer.harness ?? none }),
      (peer.isFound ? t('peer.startedWith', { command }) : t('peer.startedWithNotFound', { command })),
      t('peer.read', { arguments: (peer.readArguments !== null ? peer.readArguments.join(' ') : none) }),
      t('peer.write', { arguments: (peer.writeArguments !== null ? peer.writeArguments.join(' ') : none) }),
      t('peer.lastMessage', { lastMessage: peer.lastMessage ?? none }),
    ]
  );
  return (
    <View style={{ gap: 2, paddingVertical: 4 }}>
      <Text style={{ color: colors.foreground, fontSize: BODY_FONT_SIZE, fontWeight: '600' }}>{peer.name}</Text>
      {!isDefined && (
        <Text style={{ color: colors.foregroundMuted, fontSize: NOTE_FONT_SIZE }}>{t('peer.notInSettings')}</Text>
      )}
      {lines.map((line) => (
        <Text key={line} style={{ color: colors.foregroundMuted, fontSize: NOTE_FONT_SIZE }} selectable={true}>
          {line}
        </Text>
      ))}
    </View>
  );
}

/** Why the settings cannot be changed, or null when they can. */
function lockedReason(routing: PeerRouting, t: Translate): string | null {
  if (!routing.settings.exists) {
    return t('screen.noSettings', { skill: INIT_SKILL, command: INIT_COMMAND });
  }

  if (!routing.settings.canBeWritten) {
    return t('screen.unreadableSettings', { problem: routing.settings.problem });
  }

  return null;
}

/** A line of text that reloads the routing when pressed. */
function ReloadLink({ colors, onPress }: { colors: ThemeColors; onPress: () => void }): ReactElement {
  const { t } = useTranslation(messages);
  return (
    <Pressable accessibilityRole='button' accessibilityLabel={t('screen.reloadLabel')} onPress={onPress}>
      <Text style={{ color: colors.accent, fontSize: NOTE_FONT_SIZE }}>{t('screen.reload')}</Text>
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
  const { t } = useTranslation(messages);
  return (
    <View style={{ gap: 8 }}>
      <Text style={{ color: colors.statusDanger, fontSize: BODY_FONT_SIZE }}>{t('screen.readFailed', { reason })}</Text>
      <Text style={{ color: colors.foregroundMuted, fontSize: NOTE_FONT_SIZE }}>{t('screen.packRequired')}</Text>
      <ReloadLink colors={colors} onPress={onReload} />
    </View>
  );
}

/** The props of a panel that edits some of the peer pack's uses. */
export interface PeerRoutingPanelProps extends PanelProps {
  /** Whether the panel shows the use of this name. */
  isUseShown: (useName: string) => boolean;

  /** Whether the panel lists the peers and how they are started below the routing. */
  showsPeers: boolean;
}

/** The panel: the routing of the given uses by use and by asking harness, and optionally the peers as defined. */
export function PeerRoutingPanel({ theme, isUseShown, showsPeers }: PeerRoutingPanelProps): ReactElement {
  const colors = theme.colors;
  const { t } = useTranslation(messages);
  const readRouting = useRpc(peerRoutingRead);
  const changeRouting = useRpc(peerRoutingChange);
  const queryClient = useQueryClient();
  const paseo = usePaseo();
  const providersQuery = useQuery({
    queryKey: PROVIDERS_QUERY_KEY,
    queryFn: async (): Promise<KnownProviders> => knownProvidersOf((await paseo.providers.snapshot()).entries),
    retry: false,
  });

  // Without the providers the routing is still shown, as the settings alone describe it.
  const providers = providersQuery.data ?? NO_KNOWN_PROVIDERS;
  const routingQueryKey = [...ROUTING_QUERY_KEY, providers.usable];
  const routingQuery = useQuery({
    queryKey: routingQueryKey,
    queryFn: () => readRouting({ harnesses: providers.usable }),
    enabled: !providersQuery.isPending,
  });
  const [isSaving, setIsSaving] = useState(false);
  // Why the last change was not saved, or null when it was; worded when drawn, so it follows the app's language.
  const [changeError, setChangeError] = useState<string | null>(null);

  const reload = (): void => {
    void queryClient.invalidateQueries({ queryKey: PROVIDERS_QUERY_KEY });
    void queryClient.invalidateQueries({ queryKey: ROUTING_QUERY_KEY });
  };

  const send = (change: RoutingChange): void => {
    setIsSaving(true);
    setChangeError(null);
    changeRouting({ changes: [change], harnesses: providers.usable }).then(
      (answer: RoutingAnswer) => {
        if (answer.routing !== null) {
          queryClient.setQueryData(routingQueryKey, answer);
        }

        setChangeError(answer.reason);
        setIsSaving(false);
      },
      (error: unknown) => {
        setChangeError((error instanceof Error ? error.message : String(error)));
        setIsSaving(false);
      },
    );
  };

  const answer = routingQuery.data;
  const routing = answer?.routing ?? null;
  if (routing === null) {
    const readError = (
      answer?.reason ??
      (routingQuery.error !== null ? String(routingQuery.error) : null)
    );
    return (
      <View style={{ gap: 8 }}>
        {(readError === null ? <Loading /> : <ReadFailure reason={readError} colors={colors} onReload={reload} />)}
      </View>
    );
  }

  const locked = lockedReason(routing, t);
  const uses = routing.uses.filter((use) => isUseShown(use.name));
  const harnesses = shownHarnesses(routing.harnesses, uses, providers);
  const peerlessProviders = providersWithoutPeer(routing, providers);
  const services: BlockServices = {
    peers: [...routing.peers, ...(routing.availablePeers ?? [])],
    offeredPeers: offeredPeers(routing, providers),
    isDisabled: (isSaving || locked !== null),
    colors,
    send,
  };

  return (
    <View style={{ gap: 16 }}>
      <View style={{ gap: 4 }}>
        <Text style={{ color: colors.foregroundMuted, fontSize: NOTE_FONT_SIZE }} selectable={true}>
          {t('screen.settingsPath', { path: routing.settings.path })}
        </Text>
        {locked !== null && (
          <Text style={{ color: colors.statusWarning, fontSize: BODY_FONT_SIZE }}>{locked}</Text>
        )}
        {changeError !== null && (
          <Text style={{ color: colors.statusDanger, fontSize: BODY_FONT_SIZE }}>
            {t('screen.notSaved', { reason: changeError })}
          </Text>
        )}
        <ReloadLink colors={colors} onPress={reload} />
      </View>
      <SettingsSection title={t('screen.defaultsHeading')}>
        <View style={{ gap: 12 }}>
          <Text style={{ color: colors.foregroundMuted, fontSize: NOTE_FONT_SIZE }}>{t('screen.defaultsNote')}</Text>
          {uses.map((use) => <UseDefaultBlock key={use.name} services={services} use={use} />)}
        </View>
      </SettingsSection>
      {harnesses.map((harness) => (
        <SettingsSection key={harness} title={t('screen.harnessHeading', { harness })}>
          <View style={{ gap: 12 }}>
            {uses.map((use) => (
              <HarnessCellBlock key={use.name} services={services} use={use} harness={harness} />
            ))}
          </View>
        </SettingsSection>
      ))}
      {harnesses.length === 0 && (
        <Text style={{ color: colors.foregroundMuted, fontSize: NOTE_FONT_SIZE }}>{t('screen.noHarness')}</Text>
      )}
      {showsPeers && (
        <SettingsSection title={t('screen.peersHeading')}>
          <View style={{ gap: 8 }}>
            <Text style={{ color: colors.foregroundMuted, fontSize: NOTE_FONT_SIZE }}>{t('screen.peersNote')}</Text>
            {routing.peers.length === 0 && (
              <Text style={{ color: colors.foregroundMuted, fontSize: BODY_FONT_SIZE }}>
                {t('screen.noPeerDefined')}
              </Text>
            )}
            {routing.peers.map((peer) => (
              <PeerDefinitionRow key={peer.name} peer={peer} isDefined={true} colors={colors} />
            ))}
            {undefinedPeers(routing, providers).map((peer) => (
              <PeerDefinitionRow key={peer.name} peer={peer} isDefined={false} colors={colors} />
            ))}
            {peerlessProviders.length > 0 && (
              <Text style={{ color: colors.foregroundMuted, fontSize: NOTE_FONT_SIZE }}>
                {t('screen.providersWithoutPeer', { providers: peerlessProviders.join(', ') })}
              </Text>
            )}
          </View>
        </SettingsSection>
      )}
    </View>
  );
}
