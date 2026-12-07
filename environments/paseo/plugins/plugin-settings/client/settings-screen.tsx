// The Plugin Settings screen: the settings of every feature ADF adds to Paseo in one
// place, like an editor's preferences. A column on the left lists the
// categories under their groups; the right side shows the chosen category's
// panel. On a narrow window the list and the panel take the screen in turn.

import { type PluginScreenProps, useTranslation } from '@getpaseo/plugin/client';
import { ScrollView } from '@getpaseo/plugin/client/ui';
import { type ReactElement, useState } from 'react';
import { Pressable, Text, View } from 'react-native';

import { CATEGORIES, CATEGORY_GROUPS, type Category, categoryOf } from './categories';
import { messages } from './hub/translations';
import type { PanelProps, ThemeColors } from './panel-props';

/** The width of the column of categories on a wide window. */
const CATEGORY_COLUMN_WIDTH = 220;

/** The text size of a category in the column. */
const CATEGORY_FONT_SIZE = 13;

/** The text size of a group's heading in the column. */
const GROUP_FONT_SIZE = 11;

/** The text size of the panel's heading. */
const PANEL_TITLE_FONT_SIZE = 18;

/** The text size of the panel's description and the back link. */
const NOTE_FONT_SIZE = 12;

/** The column of categories, under the headings of their groups. */
function CategoryList({ chosenId, colors, onChoose }: {
  // The category shown on the right, or null when none is.
  chosenId: string | null;

  // The colours to draw with.
  colors: ThemeColors;

  // Shows the category pressed.
  onChoose: (category: Category) => void;
}): ReactElement {
  const { t } = useTranslation(messages);
  return (
    <View style={{ gap: 16 }}>
      {CATEGORY_GROUPS.map((group) => (
        <View key={group} style={{ gap: 2 }}>
          <Text
            style={{
              color: colors.foregroundMuted,
              fontSize: GROUP_FONT_SIZE,
              fontWeight: '600',
              textTransform: 'uppercase',
              paddingHorizontal: 10,
              paddingBottom: 4,
            }}
          >
            {t(`groups.${group}`)}
          </Text>
          {CATEGORIES.filter((category) => category.group === group).map((category) => {
            const isChosen = (category.id === chosenId);
            return (
              <Pressable
                key={category.id}
                accessibilityRole='button'
                accessibilityState={{ selected: isChosen }}
                onPress={() => onChoose(category)}
                style={{
                  paddingHorizontal: 10,
                  paddingVertical: 6,
                  borderRadius: 6,
                  backgroundColor: (isChosen ? colors.surface2 : 'transparent'),
                }}
              >
                <Text
                  style={{
                    color: (isChosen ? colors.foreground : colors.foregroundMuted),
                    fontSize: CATEGORY_FONT_SIZE,
                    fontWeight: (isChosen ? '600' : '400'),
                  }}
                >
                  {t(`categories.${category.messageKey}.title`)}
                </Text>
              </Pressable>
            );
          })}
        </View>
      ))}
    </View>
  );
}

/** The chosen category's heading, description and panel. */
function CategoryPanel({ category, panelProps }: { category: Category; panelProps: PanelProps }): ReactElement {
  const { t } = useTranslation(messages);
  const colors = panelProps.theme.colors;
  const { Panel } = category;
  return (
    <View style={{ gap: 16 }}>
      <View style={{ gap: 4 }}>
        <Text style={{ color: colors.foreground, fontSize: PANEL_TITLE_FONT_SIZE, fontWeight: '600' }}>
          {t(`categories.${category.messageKey}.title`)}
        </Text>
        <Text style={{ color: colors.foregroundMuted, fontSize: NOTE_FONT_SIZE }}>
          {t(`categories.${category.messageKey}.description`)}
        </Text>
      </View>
      <Panel {...panelProps} />
    </View>
  );
}

/** The screen; its `category` param picks the category shown first. */
export function SettingsScreen({ theme, layout, params }: PluginScreenProps): ReactElement {
  const { t } = useTranslation(messages);
  const colors = theme.colors;
  const isCompact = layout.compact;

  // The category shown on the right; on a narrow window, null shows the list instead.
  const [chosen, setChosen] = useState<Category | null>(
    categoryOf(params.category) ?? (isCompact ? null : CATEGORIES[0]),
  );
  const panelProps: PanelProps = { theme, layout };

  if (isCompact) {
    return (
      <ScrollView style={{ flex: 1, backgroundColor: colors.surface0 }} contentContainerStyle={{ padding: 16, gap: 16 }}>
        {(
          chosen === null ?
          <CategoryList chosenId={null} colors={colors} onChoose={setChosen} /> :
          <View style={{ gap: 12 }}>
            <Pressable accessibilityRole='button' onPress={() => setChosen(null)}>
              <Text style={{ color: colors.accent, fontSize: NOTE_FONT_SIZE }}>{`‹ ${t('backToCategories')}`}</Text>
            </Pressable>
            <CategoryPanel category={chosen} panelProps={panelProps} />
          </View>
        )}
      </ScrollView>
    );
  }

  const shown = chosen ?? CATEGORIES[0];
  return (
    <View style={{ flex: 1, flexDirection: 'row', backgroundColor: colors.surface0 }}>
      <ScrollView
        style={{ width: CATEGORY_COLUMN_WIDTH, flexGrow: 0, borderRightWidth: 1, borderRightColor: colors.border }}
        contentContainerStyle={{ padding: 16 }}
      >
        <CategoryList chosenId={shown.id} colors={colors} onChoose={setChosen} />
      </ScrollView>
      <ScrollView style={{ flex: 1 }} contentContainerStyle={{ padding: 24 }}>
        <CategoryPanel key={shown.id} category={shown} panelProps={panelProps} />
      </ScrollView>
    </View>
  );
}
