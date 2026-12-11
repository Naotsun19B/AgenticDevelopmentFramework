// The ordered list of peers of one cell: the chosen peers in the order they
// are tried, each movable and removable, and the offered peers not yet in the
// list, each added at the end with one press.

import { type PluginSurfaceProps, useTranslation } from '@getpaseo/plugin/client';
import { Icon } from '@getpaseo/plugin/client/ui';
import type { ReactElement } from 'react';
import { Pressable, Text, View } from 'react-native';

import type { PeerDefinitionView } from '../../shared/peer-contracts';
import { type Translate, messages } from './translations';

/** The theme colours the tab draws with. */
export type ThemeColors = PluginSurfaceProps['theme']['colors'];

/** The size of the row icons. */
const ICON_SIZE = 14;

/** The text size of the rows. */
const ROW_FONT_SIZE = 13;

/** The text size of the notes under a name. */
const NOTE_FONT_SIZE = 11;

/** A small icon button. */
function IconButton({ colors, icon, label, isDisabled, onPress }: {
  // The colours to draw with.
  colors: ThemeColors;

  // The Lucide icon.
  icon: string;

  // What the button does, for screen readers.
  label: string;

  // Whether presses are ignored.
  isDisabled: boolean;

  // What a press does.
  onPress: () => void;
}): ReactElement {
  return (
    <Pressable
      accessibilityRole='button'
      accessibilityLabel={label}
      disabled={isDisabled}
      onPress={onPress}
      style={{ padding: 4, opacity: (isDisabled ? 0.4 : 1) }}
    >
      <Icon name={icon} size={ICON_SIZE} color={colors.foregroundMuted} />
    </Pressable>
  );
}

/** What is said under a chosen peer's name: its harness, and why it cannot take the use's requests. */
function peerNotes(peer: PeerDefinitionView | undefined, mode: string | null, t: Translate): string[] {
  if (peer === undefined) {
    return [t('list.notDefined')];
  }

  if (peer.problem !== '') {
    return [peer.problem];
  }

  const notes = [(peer.harness !== null ? t('list.harness', { harness: peer.harness }) : t('list.noHarness'))];
  if (mode === 'read' && peer.readArguments === null) {
    notes.push(t('list.noReadRequests'));
  }

  if (mode === 'write' && peer.writeArguments === null) {
    notes.push(t('list.noWriteRequests'));
  }

  if (!peer.isFound) {
    notes.push(t('list.commandNotFound'));
  }

  return notes;
}

/** Returns the list with the item at `index` moved by `offset`, or the list itself when it cannot move. */
function moved(names: readonly string[], index: number, offset: number): string[] {
  const target = index + offset;
  if (target < 0 || target >= names.length) {
    return [...names];
  }

  const reordered = [...names];
  [reordered[index], reordered[target]] = [reordered[target], reordered[index]];
  return reordered;
}

/** The properties of the editor. */
export interface PeerListEditorProps {
  /** Every peer a chosen name can stand for. */
  peers: readonly PeerDefinitionView[];

  /** The peers that can be added. */
  offeredPeers: readonly PeerDefinitionView[];

  /** The chosen peers in the order they are tried. */
  chosen: readonly string[];

  /** The direction of the use's requests, or null when it is not known. */
  mode: string | null;

  /** Whether the editor ignores presses, while a change is saved or when the settings cannot be written. */
  isDisabled: boolean;

  /** The colours to draw with. */
  colors: ThemeColors;

  /** Saves the new order. */
  onChange: (names: string[]) => void;
}

/** The ordered list of peers of one cell, with the buttons that change it. */
export function PeerListEditor(
  { peers, offeredPeers, chosen, mode, isDisabled, colors, onChange }: PeerListEditorProps,
): ReactElement {
  const { t } = useTranslation(messages);
  const addable = offeredPeers.filter((peer) => peer.problem === '' && !chosen.includes(peer.name));
  return (
    <View style={{ gap: 4 }}>
      {chosen.length === 0 && (
        <Text style={{ color: colors.foregroundMuted, fontSize: ROW_FONT_SIZE }}>{t('list.empty')}</Text>
      )}
      {chosen.map((peerName, index) => {
        const peer = peers.find((candidate) => candidate.name === peerName);
        const notes = peerNotes(peer, mode, t);
        // Only the harness is said of a peer that can take the use's requests.
        const isUsable = (peer !== undefined && peer.problem === '' && notes.length === 1);
        const noteColor = (isUsable ? colors.foregroundMuted : colors.statusWarning);
        return (
          <View key={peerName} style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
            <Text style={{ color: colors.foregroundMuted, fontSize: ROW_FONT_SIZE, minWidth: 16 }}>{index + 1}.</Text>
            <View style={{ flex: 1 }}>
              <Text style={{ color: colors.foreground, fontSize: ROW_FONT_SIZE }}>{peerName}</Text>
              <Text style={{ color: noteColor, fontSize: NOTE_FONT_SIZE }}>{notes.join('; ')}</Text>
            </View>
            <IconButton
              colors={colors}
              icon='ArrowUp'
              label={t('list.moveEarlier', { peer: peerName })}
              isDisabled={isDisabled || index === 0}
              onPress={() => onChange(moved(chosen, index, -1))}
            />
            <IconButton
              colors={colors}
              icon='ArrowDown'
              label={t('list.moveLater', { peer: peerName })}
              isDisabled={isDisabled || index === chosen.length - 1}
              onPress={() => onChange(moved(chosen, index, 1))}
            />
            <IconButton
              colors={colors}
              icon='X'
              label={t('list.remove', { peer: peerName })}
              isDisabled={isDisabled}
              onPress={() => onChange(chosen.filter((name) => name !== peerName))}
            />
          </View>
        );
      })}
      {addable.length > 0 && (
        <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6, marginTop: 2 }}>
          {addable.map((peer) => (
            <Pressable
              key={peer.name}
              accessibilityRole='button'
              accessibilityLabel={t('list.add', { peer: peer.name })}
              disabled={isDisabled}
              onPress={() => onChange([...chosen, peer.name])}
              style={{
                flexDirection: 'row',
                alignItems: 'center',
                gap: 4,
                paddingVertical: 4,
                paddingHorizontal: 8,
                borderRadius: 6,
                borderWidth: 1,
                borderColor: colors.border,
                backgroundColor: colors.surface1,
                opacity: (isDisabled ? 0.4 : 1),
              }}
            >
              <Icon name='Plus' size={ICON_SIZE} color={colors.foregroundMuted} />
              <Text style={{ color: colors.foreground, fontSize: ROW_FONT_SIZE }}>{peer.name}</Text>
            </Pressable>
          ))}
        </View>
      )}
    </View>
  );
}
