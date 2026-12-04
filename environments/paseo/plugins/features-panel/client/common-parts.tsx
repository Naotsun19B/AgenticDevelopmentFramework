import { useTranslation } from '@getpaseo/plugin/client';
import { Markdown, ScrollView } from '@getpaseo/plugin/client/ui';
import type { ReactElement, ReactNode } from 'react';
import { Pressable, Text, View } from 'react-native';

import { usePanelServices } from './panel-context';
import { toneColor, type Tone } from './panel-styles';
import { messages } from './translations';

/**
 * The tallest an unfolded list grows before it scrolls inside itself, the same cap
 * as the VS Code panel's. Without it one long Tasks.md pushes every other feature
 * a screen or more down.
 */
const UNFOLDED_LIST_MAX_HEIGHT = 420;

/** Props of {@link CappedList}. */
export interface CappedListProps {
  /** The rows of the unfolded list. */
  children: ReactNode;
}

/** The body of an unfolded list, scrolling inside itself once it reaches the cap. */
export function CappedList({ children }: CappedListProps): ReactElement {
  return (
    <ScrollView
      style={{ maxHeight: UNFOLDED_LIST_MAX_HEIGHT }}
      contentContainerStyle={{ gap: 6 }}
      // Android scrolls an inner ScrollView only when asked to; the panel itself scrolls too.
      nestedScrollEnabled
    >
      {children}
    </ScrollView>
  );
}

/** Props of {@link ProgressBar}. */
export interface ProgressBarProps {
  /** How full the bar is, from 0 to 100. */
  percent: number;
}

/** A thin bar; a sliver stays visible at 0% so the row still reads as progress. */
export function ProgressBar({ percent }: ProgressBarProps): ReactElement {
  const { styles, colors } = usePanelServices();
  const tone: Tone = (percent >= 100 ? 'success' : (percent === 0 ? 'danger' : 'accent'));
  return (
    <View style={styles.barTrack}>
      <View
        style={{
          width: `${Math.max(percent, 2)}%`,
          height: '100%',
          backgroundColor: toneColor(colors, tone),
        }}
      />
    </View>
  );
}

/** Props of {@link Pill}. */
export interface PillProps {
  /** The pill's text. */
  label: string;

  /** The color the pill is outlined and written in. */
  tone?: Tone;
}

/** A short outlined label such as "✗ 2" or "Current". */
export function Pill({ label, tone = 'muted' }: PillProps): ReactElement {
  const { colors } = usePanelServices();
  const color = toneColor(colors, tone);
  return (
    <View style={{ borderWidth: 1, borderColor: color, borderRadius: 9, paddingHorizontal: 6, paddingVertical: 1 }}>
      <Text style={{ color, fontSize: 11 }}>{label}</Text>
    </View>
  );
}

/** Props of {@link CommandButton}. */
export interface CommandButtonProps {
  /** The slash command the button offers. */
  command: string;

  /** The text on the button; defaults to the command itself. */
  label?: string;
}

/**
 * A next-step button. Pressing it opens a new chat with the slash command waiting in
 * its composer, so Enter sends it; the small button beside it copies the command, to
 * paste into a chat that is already open. Where the panel cannot start chats, the
 * button itself copies.
 */
export function CommandButton({ command, label }: CommandButtonProps): ReactElement {
  const { styles, colors, copyCommand, startChat } = usePanelServices();
  const { t } = useTranslation(messages);
  const buttonStyle = { borderRadius: 5, paddingHorizontal: 8, paddingVertical: 3 };
  if (startChat === undefined) {
    return (
      <Pressable
        accessibilityRole='button'
        accessibilityLabel={t('common.copyCommandLabel', { command })}
        onPress={() => copyCommand(command)}
        style={[buttonStyle, { backgroundColor: colors.accent }]}
      >
        <Text style={{ color: colors.accentForeground, fontSize: 12 }}>{`→ ${label ?? command}`}</Text>
      </Pressable>
    );
  }

  return (
    <View style={[styles.inline, { gap: 2, flexWrap: 'nowrap' }]}>
      <Pressable
        accessibilityRole='button'
        accessibilityLabel={t('common.startChatLabel', { command })}
        onPress={() => startChat(command)}
        style={[buttonStyle, { backgroundColor: colors.accent }]}
      >
        <Text style={{ color: colors.accentForeground, fontSize: 12 }}>{`→ ${label ?? command}`}</Text>
      </Pressable>
      <Pressable
        accessibilityRole='button'
        accessibilityLabel={t('common.copyCommandLabel', { command })}
        onPress={() => copyCommand(command)}
        hitSlop={4}
        style={[buttonStyle, { borderWidth: 1, borderColor: colors.accent }]}
      >
        <Text style={{ color: colors.accent, fontSize: 12 }}>{t('common.copy')}</Text>
      </Pressable>
    </View>
  );
}

/** Props of {@link Notice}. */
export interface NoticeProps {
  /** The message. */
  text: string;
}

/** A muted line shown in place of an empty list. */
export function Notice({ text }: NoticeProps): ReactElement {
  const { styles } = usePanelServices();
  return <Text style={styles.notice}>{text}</Text>;
}

/** Props of {@link LinkText}. */
export interface LinkTextProps {
  /** The link's text. */
  label: string;

  /** What pressing the link does. */
  onPress(): void;
}

/** Pressable accent-colored text. */
export function LinkText({ label, onPress }: LinkTextProps): ReactElement {
  const { styles } = usePanelServices();
  return (
    <Pressable accessibilityRole='link' onPress={onPress} hitSlop={6}>
      <Text style={styles.link}>{label}</Text>
    </Pressable>
  );
}

/** Props of {@link ExpandableItem}. */
export interface ExpandableItemProps {
  /** The folding key; unique across the panel. */
  itemKey: string;

  /** The mark before the text, such as ☐ or ✔. */
  mark?: string;

  /** The item's ID, shown before the text. */
  identifier?: string | null;

  /** The item's text. */
  text: string;

  /** Pills and tags after the text. */
  trailing?: ReactNode;

  /** The item's body as Markdown; empty when it has none. */
  detail?: string;

  /** The document that holds the item, offered from the unfolded body. */
  file?: string;

  /** The zero-based line of the item in that document, for the reader's link to the file tab. */
  line?: number;

  /** Dims the row, as for a finished or out-of-scope item. */
  isDimmed?: boolean;
}

/**
 * A list row that unfolds its body in place when pressed. Reading the item where
 * it is listed is what works on a phone; the whole document is one press further.
 */
export function ExpandableItem({
  itemKey,
  mark,
  identifier,
  text,
  trailing,
  detail,
  file,
  line,
  isDimmed = false,
}: ExpandableItemProps): ReactElement {
  const { styles, isExpanded, toggleExpanded, openDocument } = usePanelServices();
  const { t } = useTranslation(messages);
  const isOpen = isExpanded(itemKey);
  return (
    <View>
      <Pressable
        accessibilityRole='button'
        accessibilityState={{ expanded: isOpen }}
        onPress={() => toggleExpanded(itemKey)}
        style={[styles.itemRow, { opacity: (isDimmed ? 0.55 : 1) }]}
      >
        {(mark !== undefined ? <Text style={styles.text}>{mark}</Text> : null)}
        <View style={{ flex: 1, gap: 2 }}>
          <Text style={styles.text}>
            {(identifier ? <Text style={styles.identifier}>{`${identifier}  `}</Text> : null)}
            {text}
          </Text>
          {(trailing !== undefined ? <View style={styles.inline}>{trailing}</View> : null)}
        </View>
      </Pressable>
      {(isOpen ?
        (
          <View style={styles.itemDetail}>
            {(detail ? <Markdown>{detail}</Markdown> : <Text style={styles.muted}>{t('common.noBodyText')}</Text>)}
            {(file !== undefined ? <LinkText label={t('common.openWholeDocument')} onPress={() => openDocument(file, line)} /> : null)}
          </View>
        ) :
        null
      )}
    </View>
  );
}

/** Props of {@link FoldHeader}. */
export interface FoldHeaderProps {
  /** The folding key; unique across the panel. */
  foldKey: string;

  /** True when the block starts unfolded; the stored key then folds it instead. */
  isOpenByDefault?: boolean;

  /** What the header shows beside its chevron. */
  children: ReactNode;
}

/** The pressable header of a foldable block; returns whether the block is open through `useFold`. */
export function FoldHeader({ foldKey, isOpenByDefault = false, children }: FoldHeaderProps): ReactElement {
  const { styles, toggleExpanded } = usePanelServices();
  const isOpen = useFold(foldKey, isOpenByDefault);
  return (
    <Pressable
      accessibilityRole='button'
      accessibilityState={{ expanded: isOpen }}
      onPress={() => toggleExpanded(foldKey)}
      style={[styles.inline, { flexWrap: 'nowrap' }]}
    >
      <Text style={styles.muted}>{(isOpen ? '▼' : '▶')}</Text>
      <View style={[styles.inline, { flex: 1 }]}>{children}</View>
    </Pressable>
  );
}

/**
 * True when the block under `foldKey` is open. A stored key flips the default, so a
 * block that starts open (such as an unfinished stage) is folded by pressing it.
 */
export function useFold(foldKey: string, isOpenByDefault: boolean): boolean {
  const { isExpanded } = usePanelServices();
  const isToggled = isExpanded(foldKey);
  return (isOpenByDefault ? !isToggled : isToggled);
}
