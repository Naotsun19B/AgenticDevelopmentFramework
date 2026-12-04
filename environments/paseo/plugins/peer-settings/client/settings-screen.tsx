// The plugin's screen, opened from its row at the top of the sidebar. Each
// change is sent at once to the daemon side, which hands it to the peer pack's
// peer.py; the screen then draws the routing peer.py printed after the change,
// so it never shows a value the file does not hold.

import { type PluginSurfaceProps, useRpc, useTranslation } from '@getpaseo/plugin/client';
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
import { type Translate, messages } from './translations';

/** The query key of the routing. */
const ROUTING_QUERY_KEY = ['peer-settings', 'routing'] as const;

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
  // Every defined peer.
  peers: readonly PeerDefinitionView[];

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

/** The default of one use: its switch, its peers, and its permission for the same harness. */
function UseDefaultBlock({ services, use }: { services: BlockServices; use: UseView }): ReactElement {
  const { peers, isDisabled, colors, send } = services;
  const { t } = useTranslation(messages);
  return (
    <UseBox colors={colors}>
      <UseHeading use={use} colors={colors} />
      <SettingsSwitch
        label={t('use.enabledLabel')}
        hint={t('use.enabledHint')}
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
        label={t('use.allowSameHarnessLabel')}
        hint={t('use.allowSameHarnessHint')}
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
            <Text style={{ color: colors.foregroundMuted, fontSize: NOTE_FONT_SIZE }}>{t('cell.peersFromUse')}</Text>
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
            label={t('cell.allowHarnessLabel', { harness })}
            hint={(cell.isSameHarnessFromUse ? t('cell.sameHarnessFromUse') : undefined)}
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

/** One defined peer, shown and not edited. */
function PeerDefinitionRow({ peer, colors }: { peer: PeerDefinitionView; colors: ThemeColors }): ReactElement {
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

/** The screen: the routing by use and by asking harness, and the peers as they are defined. */
export function PeerSettingsScreen({ theme, layout }: PluginSurfaceProps): ReactElement {
  const colors = theme.colors;
  const { t } = useTranslation(messages);
  const readRouting = useRpc(peerRoutingRead);
  const changeRouting = useRpc(peerRoutingChange);
  const queryClient = useQueryClient();
  const routingQuery = useQuery({ queryKey: ROUTING_QUERY_KEY, queryFn: () => readRouting({}) });
  const [isSaving, setIsSaving] = useState(false);
  // Why the last change was not saved, or null when it was; worded when drawn, so it follows the app's language.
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

        setChangeError(answer.reason);
        setIsSaving(false);
      },
      (error: unknown) => {
        setChangeError((error instanceof Error ? error.message : String(error)));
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

  const locked = lockedReason(routing, t);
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
            {routing.uses.map((use) => <UseDefaultBlock key={use.name} services={services} use={use} />)}
          </View>
        </SettingsSection>
        {routing.harnesses.map((harness) => (
          <SettingsSection key={harness} title={t('screen.harnessHeading', { harness })}>
            <View style={{ gap: 12 }}>
              {routing.uses.map((use) => (
                <HarnessCellBlock key={use.name} services={services} use={use} harness={harness} />
              ))}
            </View>
          </SettingsSection>
        ))}
        {routing.harnesses.length === 0 && (
          <Text style={{ color: colors.foregroundMuted, fontSize: NOTE_FONT_SIZE }}>{t('screen.noHarness')}</Text>
        )}
        <SettingsSection title={t('screen.peersHeading')}>
          <View style={{ gap: 8 }}>
            <Text style={{ color: colors.foregroundMuted, fontSize: NOTE_FONT_SIZE }}>{t('screen.peersNote')}</Text>
            {routing.peers.length === 0 && (
              <Text style={{ color: colors.foregroundMuted, fontSize: BODY_FONT_SIZE }}>
                {t('screen.noPeerDefined')}
              </Text>
            )}
            {routing.peers.map((peer) => <PeerDefinitionRow key={peer.name} peer={peer} colors={colors} />)}
          </View>
        </SettingsSection>
      </View>
    </ScrollView>
  );
}
