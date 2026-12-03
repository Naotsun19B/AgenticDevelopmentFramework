// The popover of a pill that holds more than one offer: every offer in full, the
// recommended one marked, and a press on a row that sends it.

import type { PluginHostProps } from '@getpaseo/plugin/client';
import type { ReactElement } from 'react';
import { Pressable, Text, View } from 'react-native';

import type { CommandOffer } from '../shared/contracts';

/** The theme colours the popover draws with. */
type ThemeColors = PluginHostProps['theme']['colors'];

/** The mark on the recommended row. */
const RECOMMENDED_MARK = 'Recommended';

/** The line above the rows. */
const HEADING = 'Next commands';

/** One row: the offer's lines in full, wrapped, and a press that sends them. */
function OfferRow({ offer, colors, onPress }: {
  offer: CommandOffer;
  colors: ThemeColors;
  onPress: () => void;
}): ReactElement {
  return (
    <Pressable
      accessibilityRole='button'
      accessibilityLabel={offer.label}
      onPress={onPress}
      style={{
        gap: 4,
        paddingHorizontal: 10,
        paddingVertical: 8,
        borderRadius: 6,
        borderWidth: 1,
        borderColor: (offer.isRecommended ? colors.accent : colors.border),
      }}
    >
      {(offer.isRecommended ?
        <Text style={{ color: colors.accent, fontSize: 11, fontWeight: '600' }}>{RECOMMENDED_MARK}</Text> :
        null
      )}
      {offer.lines.map((line, lineIndex) => (
        <Text key={`${lineIndex}-${line}`} style={{ color: colors.foreground, fontFamily: 'monospace', fontSize: 12 }}>
          {line}
        </Text>
      ))}
    </Pressable>
  );
}

/** The popover's rows, the recommended one first; a press on a row sends that offer. */
export function OfferList({ offers, colors, onSend }: {
  offers: readonly CommandOffer[];
  colors: ThemeColors;
  onSend: (offer: CommandOffer) => void;
}): ReactElement {
  return (
    <View style={{ gap: 8 }}>
      <Text style={{ color: colors.foregroundMuted, fontSize: 12 }}>{HEADING}</Text>
      {offers.map((offer) => (
        <OfferRow key={offer.label} offer={offer} colors={colors} onPress={() => onSend(offer)} />
      ))}
    </View>
  );
}
