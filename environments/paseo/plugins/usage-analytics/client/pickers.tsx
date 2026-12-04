import { type PluginScreenProps, useTranslation } from '@getpaseo/plugin/client';
import { Icon, Modal, TextInput } from '@getpaseo/plugin/client/ui';
import { useState, type ReactElement } from 'react';
import { Pressable, Text, View } from 'react-native';

import { messages } from './translations';

type Theme = PluginScreenProps['theme'];

/** One choice offered by a dropdown. */
export interface DropdownOption {
  /** Value reported to the owner when the user chooses this option. */
  value: string;

  /** Text shown for this option, already localized. */
  label: string;
}

// Lists longer than this get a search box so that long project lists stay usable.
const SEARCH_THRESHOLD = 10;

// Calendar columns start on Monday, matching the usage heatmap.
const WEEKDAYS = ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'] as const;

// Six weeks cover every month regardless of the weekday it starts on.
const CALENDAR_CELLS = 42;

/** Build an ISO calendar date in UTC so that the client's timezone never shifts the day. */
function isoDate(year: number, month: number, day: number): string {
  return new Date(Date.UTC(year, month, day)).toISOString().slice(0, 10);
}

/** Return the ISO date a number of days before or after a valid ISO date. */
export function shiftDate(value: string, days: number): string {
  const [year, month, day] = value.split('-').map(Number);
  return isoDate(year, month - 1, day + days);
}

/** Return today's date on this client's calendar. */
function todayDate(): string {
  const now = new Date();
  return isoDate(now.getFullYear(), now.getMonth(), now.getDate());
}

/** Format an ISO date for display without letting the client's timezone change the day. */
function displayDate(value: string, locale: string): string {
  return new Intl.DateTimeFormat(locale, { dateStyle: 'medium', timeZone: 'UTC' }).format(new Date(`${value}T00:00:00Z`));
}

/** Whether a date lies within optional inclusive limits. */
function isWithin(value: string, minimum: string | undefined, maximum: string | undefined): boolean {
  return (minimum === undefined || value >= minimum) && (maximum === undefined || value <= maximum);
}

/** A labeled button that looks like a form field and opens a picker. */
function FieldButton({
  theme, label, text, isPlaceholder, icon, onPress, isDisabled,
}: {
  theme: Theme;
  label: string;
  text: string;
  isPlaceholder: boolean;
  icon: string;
  onPress: () => void;
  isDisabled?: boolean;
}): ReactElement {
  return (
    <View style={{ gap: 4, minWidth: 160, flexGrow: 1 }}>
      <Text style={{ color: theme.colors.foregroundMuted }}>{label}</Text>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={`${label}: ${text}`}
        accessibilityState={{ disabled: isDisabled }}
        disabled={isDisabled}
        onPress={onPress}
        style={{
          flexDirection: 'row', alignItems: 'center', gap: 8, paddingHorizontal: 10, minHeight: 40,
          backgroundColor: theme.colors.surface1, borderColor: theme.colors.border, borderWidth: 1, borderRadius: 8,
          opacity: (isDisabled ? 0.55 : 1),
        }}
      >
        <Text numberOfLines={1} style={{
          flex: 1, color: (isPlaceholder ? theme.colors.foregroundMuted : theme.colors.foreground),
        }}>{text}</Text>
        <Icon name={icon} size={16} color={theme.colors.foregroundMuted} />
      </Pressable>
    </View>
  );
}

/** A compact text button used inside picker dialogs. */
function DialogButton({
  theme, label, onPress, isDisabled,
}: {
  theme: Theme;
  label: string;
  onPress: () => void;
  isDisabled?: boolean;
}): ReactElement {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityState={{ disabled: isDisabled }}
      disabled={isDisabled}
      onPress={onPress}
      style={{
        paddingHorizontal: 12, minHeight: 36, justifyContent: 'center', borderRadius: 8, borderWidth: 1,
        borderColor: theme.colors.border, backgroundColor: theme.colors.surface1, opacity: (isDisabled ? 0.55 : 1),
      }}
    >
      <Text style={{ color: theme.colors.foreground }}>{label}</Text>
    </Pressable>
  );
}

/** An icon-only button with a spoken label, used for calendar navigation. */
function IconButton({
  theme, icon, label, onPress,
}: {
  theme: Theme;
  icon: string;
  label: string;
  onPress: () => void;
}): ReactElement {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      onPress={onPress}
      style={{ width: 36, height: 36, alignItems: 'center', justifyContent: 'center', borderRadius: 8 }}
    >
      <Icon name={icon} size={18} color={theme.colors.foreground} />
    </Pressable>
  );
}

/** A labeled on/off choice whose box shows a check mark while it is on. */
export function Checkbox({
  theme, label, isChecked, onChange, isDisabled,
}: {
  theme: Theme;
  label: string;
  isChecked: boolean;
  onChange: (isChecked: boolean) => void;
  isDisabled?: boolean;
}): ReactElement {
  return (
    <Pressable
      accessibilityRole="checkbox"
      accessibilityLabel={label}
      accessibilityState={{ checked: isChecked, disabled: isDisabled }}
      disabled={isDisabled}
      onPress={() => onChange(!isChecked)}
      style={{
        flexDirection: 'row', alignItems: 'center', gap: 8, minHeight: 40, paddingHorizontal: 4,
        opacity: (isDisabled ? 0.55 : 1),
      }}
    >
      <View style={{
        width: 20, height: 20, alignItems: 'center', justifyContent: 'center', borderRadius: 4, borderWidth: 1,
        borderColor: (isChecked ? theme.colors.accent : theme.colors.border),
        backgroundColor: (isChecked ? theme.colors.accent : theme.colors.surface1),
      }}>
        {(isChecked ? <Icon name="Check" size={14} color={theme.colors.accentForeground} /> : null)}
      </View>
      <Text style={{ color: theme.colors.foreground }}>{label}</Text>
    </Pressable>
  );
}

/** Choose one value from a fixed list in a dialog that works on web and native clients. */
export function Dropdown({
  theme, label, value, options, onChange, isDisabled,
}: {
  theme: Theme;
  label: string;
  value: string;
  options: readonly DropdownOption[];
  onChange: (value: string) => void;
  isDisabled?: boolean;
}): ReactElement {
  const { t } = useTranslation(messages);
  const [isOpen, setIsOpen] = useState(false);
  const [search, setSearch] = useState('');
  const selected = options.find((option) => option.value === value);
  const needle = search.trim().toLocaleLowerCase();
  const visibleOptions = (
    needle ?
    options.filter((option) => option.label.toLocaleLowerCase().includes(needle)) :
    options
  );

  function close(): void {
    setIsOpen(false);
    setSearch('');
  }

  return (
    <>
      <FieldButton theme={theme} label={label} text={selected?.label ?? value} isPlaceholder={false}
        icon="ChevronDown" isDisabled={isDisabled} onPress={() => setIsOpen(true)} />
      <Modal title={label} open={isOpen} onOpenChange={(isOpening) => (isOpening ? setIsOpen(true) : close())}>
        <Modal.Content contentContainerStyle={{ padding: 16, gap: 8 }}>
          {(options.length > SEARCH_THRESHOLD ? (
            <TextInput
              accessibilityLabel={t('searchOptions')}
              placeholder={t('searchOptions')}
              placeholderTextColor={theme.colors.foregroundMuted}
              value={search}
              onChangeText={setSearch}
              autoCapitalize="none"
              style={{
                padding: 10, minHeight: 40, color: theme.colors.foreground, backgroundColor: theme.colors.surface1,
                borderColor: theme.colors.border, borderWidth: 1, borderRadius: 8,
              }}
            />
          ) : null)}
          {(visibleOptions.length === 0 ? (
            <Text style={{ color: theme.colors.foregroundMuted }}>{t('noMatches')}</Text>
          ) : null)}
          {visibleOptions.map((option) => {
            const isSelected = option.value === value;
            return (
              <Pressable
                key={`option-${option.value}`}
                accessibilityRole="button"
                accessibilityState={{ selected: isSelected }}
                onPress={() => {
                  onChange(option.value);
                  close();
                }}
                style={({ pressed: isPressed }) => ({
                  flexDirection: 'row', alignItems: 'center', gap: 8, minHeight: 40, paddingHorizontal: 10,
                  borderRadius: 8,
                  backgroundColor: (isSelected || isPressed ? theme.colors.surface2 : 'transparent'),
                })}
              >
                <Text style={{ flex: 1, color: theme.colors.foreground, fontWeight: (isSelected ? '700' : '400') }}>
                  {option.label}
                </Text>
                {(isSelected ? <Icon name="Check" size={16} color={theme.colors.foreground} /> : null)}
              </Pressable>
            );
          })}
        </Modal.Content>
      </Modal>
    </>
  );
}

/** A month grid that reports the ISO date the user taps. */
function Calendar({
  theme, value, minimum, maximum, onPick,
}: {
  theme: Theme;
  value: string;
  minimum?: string;
  maximum?: string;
  onPick: (value: string) => void;
}): ReactElement {
  const { t, locale } = useTranslation(messages);
  const today = todayDate();
  // Open on the chosen date, or else on the nearest month the limits allow.
  const initial = value || (isWithin(today, minimum, maximum) ? today : (minimum ?? maximum ?? today));
  const [shown, setShown] = useState(() => ({
    year: Number(initial.slice(0, 4)), month: Number(initial.slice(5, 7)) - 1,
  }));
  const firstWeekday = (new Date(Date.UTC(shown.year, shown.month, 1)).getUTCDay() + 6) % 7;
  const title = new Intl.DateTimeFormat(locale, { year: 'numeric', month: 'long', timeZone: 'UTC' })
    .format(new Date(Date.UTC(shown.year, shown.month, 1)));

  function move(months: number): void {
    const target = new Date(Date.UTC(shown.year, shown.month + months, 1));
    setShown({ year: target.getUTCFullYear(), month: target.getUTCMonth() });
  }

  return (
    <View style={{ gap: 8, alignSelf: 'center' }}>
      <View style={{ flexDirection: 'row', alignItems: 'center' }}>
        <IconButton theme={theme} icon="ChevronsLeft" label={t('previousYear')} onPress={() => move(-12)} />
        <IconButton theme={theme} icon="ChevronLeft" label={t('previousMonth')} onPress={() => move(-1)} />
        <Text accessibilityRole="header" style={{
          flex: 1, textAlign: 'center', color: theme.colors.foreground, fontWeight: '700',
        }}>{title}</Text>
        <IconButton theme={theme} icon="ChevronRight" label={t('nextMonth')} onPress={() => move(1)} />
        <IconButton theme={theme} icon="ChevronsRight" label={t('nextYear')} onPress={() => move(12)} />
      </View>
      <View style={{ flexDirection: 'row', gap: 2 }}>
        {WEEKDAYS.map((day) => (
          <Text key={day} style={{ width: 38, textAlign: 'center', color: theme.colors.foregroundMuted }}>
            {t(`weekday.${day}`)}
          </Text>
        ))}
      </View>
      <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 2, width: 38 * 7 + 2 * 6 }}>
        {Array.from({ length: CALENDAR_CELLS }, (_, cell) => {
          const date = isoDate(shown.year, shown.month, cell - firstWeekday + 1);
          const isInMonth = Number(date.slice(5, 7)) - 1 === shown.month;
          const isSelected = date === value;
          const isEnabled = isWithin(date, minimum, maximum);
          if (!isInMonth) {
            return <View key={date} style={{ width: 38, height: 36 }} />;
          }

          return (
            <Pressable
              key={date}
              accessibilityRole="button"
              accessibilityLabel={displayDate(date, locale)}
              accessibilityState={{ selected: isSelected, disabled: !isEnabled }}
              disabled={!isEnabled}
              onPress={() => onPick(date)}
              style={{
                width: 38, height: 36, alignItems: 'center', justifyContent: 'center', borderRadius: 8,
                borderWidth: (date === today ? 1 : 0), borderColor: theme.colors.border,
                backgroundColor: (isSelected ? theme.colors.accent : 'transparent'),
                opacity: (isEnabled ? 1 : 0.35),
              }}
            >
              <Text style={{ color: (isSelected ? theme.colors.accentForeground : theme.colors.foreground) }}>
                {Number(date.slice(8, 10))}
              </Text>
            </Pressable>
          );
        })}
      </View>
    </View>
  );
}

/** Choose an ISO date, or clear it, from a calendar dialog. */
export function DateField({
  theme, label, value, onChange, minimum, maximum,
}: {
  theme: Theme;
  label: string;
  value: string;
  onChange: (value: string) => void;
  minimum?: string;
  maximum?: string;
}): ReactElement {
  const { t, locale } = useTranslation(messages);
  const [isOpen, setIsOpen] = useState(false);
  const today = todayDate();

  function pick(next: string): void {
    onChange(next);
    setIsOpen(false);
  }

  return (
    <>
      <FieldButton theme={theme} label={label} text={(value ? displayDate(value, locale) : t('notSet'))}
        isPlaceholder={!value} icon="Calendar" onPress={() => setIsOpen(true)} />
      <Modal title={label} open={isOpen} onOpenChange={setIsOpen}>
        <Modal.Content contentContainerStyle={{ padding: 16, gap: 12 }}>
          {/* Mount the grid only while open so that it starts from the current value each time. */}
          {(isOpen ? <Calendar theme={theme} value={value} minimum={minimum} maximum={maximum} onPick={pick} /> : null)}
          <View style={{ flexDirection: 'row', gap: 8, justifyContent: 'flex-end' }}>
            <DialogButton theme={theme} label={t('pickToday')} isDisabled={!isWithin(today, minimum, maximum)}
              onPress={() => pick(today)} />
            <DialogButton theme={theme} label={t('clearDate')} isDisabled={!value} onPress={() => pick('')} />
          </View>
        </Modal.Content>
      </Modal>
    </>
  );
}
