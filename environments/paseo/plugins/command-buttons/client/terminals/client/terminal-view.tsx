// The output of a block's terminal, read about every 0.6 seconds. While the terminal runs, a
// press on the output focuses a hidden input field, and the keys typed there go straight to
// the terminal.

import { useSettings, useTranslation, type PluginTimelineItemProps, type usePaseo } from '@getpaseo/plugin/client';
import { TextInput } from '@getpaseo/plugin/client/ui';
import { type ReactElement, useCallback, useEffect, useRef, useState } from 'react';
import {
  AppState,
  type NativeScrollEvent,
  type NativeSyntheticEvent,
  Platform,
  Pressable,
  ScrollView,
  Text,
  type TextInput as NativeTextInput,
  type TextInputKeyPressEventData,
  View,
} from 'react-native';

import { LINE_START, type LineCursor, afterKey, afterText, cursorColumn, trailingSpaces } from '../shared/cursor';
import { withoutHiddenCharacters } from '../shared/hidden';
import { type KeyPress, terminalBytesOf } from '../shared/keys';
import { DEFAULT_VISIBLE_LINES, displaySettings } from '../shared/settings';
import { messages } from './translations';
import { hasTextSelection, watchComposition } from './web';

type Colors = PluginTimelineItemProps['theme']['colors'];
type Paseo = ReturnType<typeof usePaseo>;

const LINE_HEIGHT = 17;
const OUTPUT_PADDING = 8;

/** How often the output is read while it is on screen. */
const POLL_MS = 600;

/** Reads soon after a key press, so the echo shows without waiting for the next tick. */
const ECHO_READ_DELAYS_MS = [60, 200] as const;

/** The most output lines kept on screen. */
const MAX_LINES = 2000;

const IS_WEB = Platform.OS === 'web';

/**
 * Paseo's own code font stack on the web. A bare `monospace` falls back to a Japanese font on
 * Japanese Windows, which draws `\` as `¥`. Native platforms take one family name.
 */
const MONO_FONT = Platform.select({
  web: "SFMono-Regular, Menlo, Monaco, Consolas, 'Liberation Mono', 'Courier New', monospace",
  ios: 'Menlo',
  default: 'monospace',
});

function hasLineBreak(text: string): boolean {
  return /[\r\n]/.test(text);
}

function trimTrailingBlank(lines: readonly string[]): string[] {
  let end = lines.length;
  while (end > 0 && (lines[end - 1] ?? '').trim() === '') {
    end--;
  }
  return lines.slice(Math.max(0, end - MAX_LINES), end);
}

/** Reads in a row that may fail or come back empty before the terminal is looked up. */
const READS_BEFORE_LOOKUP = 3;

export function TerminalView({
  paseo,
  workspaceId,
  terminalId,
  live,
  acceptsInput,
  colors,
  onEnded,
  onLineInput,
}: {
  paseo: Paseo;
  workspaceId: string;
  terminalId: string;
  live: boolean;
  /** False while the block is typing itself into the terminal. */
  acceptsInput: boolean;
  colors: Colors;
  onEnded: (ended: boolean) => void;
  /** Whether the shell's input line may hold text that was typed here and not entered. */
  onLineInput: (hasInput: boolean) => void;
}): ReactElement {
  const [lines, setLines] = useState<string[]>([]);
  const [focused, setFocused] = useState(false);
  const [pending, setPending] = useState('');
  const [cursor, setCursor] = useState<LineCursor>(LINE_START);
  const [inputStart, setInputStart] = useState(0);
  const { t } = useTranslation(messages);
  const settings = useSettings(displaySettings);
  const visibleLines = settings.status === 'ready' ? settings.values.visibleLines : DEFAULT_VISIBLE_LINES;

  const scrollRef = useRef<ScrollView>(null);
  const inputRef = useRef<NativeTextInput>(null);
  const stickToBottom = useRef(true);
  const readNow = useRef<() => void>(() => {});
  const pendingRef = useRef('');
  const composing = useRef(false);

  useEffect(() => {
    if (!live) {
      return undefined;
    }
    let alive = true;
    let previous = '';
    let missedReads = 0;
    const handle = paseo.terminals.ref(terminalId);

    // An empty or failed read may mean the terminal is gone: after a few, look it up among the
    // workspace's terminals, and report the end when it is not there.
    const missed = async (): Promise<void> => {
      missedReads++;
      if (missedReads < READS_BEFORE_LOOKUP) {
        return;
      }
      missedReads = 0;
      try {
        const { entries } = await paseo.terminals.list({ workspaceId });
        if (alive && !entries.some((entry) => entry.id === terminalId)) {
          onEnded(true);
        }
      } catch {
        // The host cannot be reached; later reads try again.
      }
    };

    const read = async (): Promise<void> => {
      // Nothing is read while the app is in the background.
      if (AppState.currentState != null && AppState.currentState !== 'active') {
        return;
      }
      try {
        const capture = await handle.capture({ start: -MAX_LINES, stripAnsi: true });
        if (!alive) {
          return;
        }
        if (capture.lines.length === 0) {
          await missed();
          return;
        }
        missedReads = 0;
        const next = trimTrailingBlank(capture.lines);
        const joined = next.join('\n');
        if (joined !== previous) {
          previous = joined;
          setLines(next);
        }
      } catch {
        if (alive) {
          await missed();
        }
      }
    };

    readNow.current = () => void read();
    void read();
    const timer = setInterval(() => void read(), POLL_MS);
    return () => {
      alive = false;
      readNow.current = () => {};
      clearInterval(timer);
    };
  }, [paseo, workspaceId, terminalId, onEnded, live]);

  useEffect(() => {
    if (!live || !acceptsInput) {
      inputRef.current?.blur();
    }
  }, [live, acceptsInput]);

  // Text typed and not entered, or a line edited in a way the plugin cannot follow.
  useEffect(() => {
    onLineInput(cursor.text === null || cursor.text.length > 0 || pending !== '');
  }, [cursor, pending, onLineInput]);

  // Before anything is typed, the line holds the prompt, and the input starts after it.
  const lastLineLength = Array.from(lines[lines.length - 1] ?? '').length;
  useEffect(() => {
    if (cursor.text?.length === 0) {
      setInputStart(lastLineLength);
    }
  }, [cursor.text, lastLineLength]);

  const setPendingText = useCallback((text: string) => {
    pendingRef.current = text;
    setPending(text);
  }, []);

  const send = useCallback(
    (data: string) => {
      if (data === '') {
        return;
      }
      try {
        paseo.terminals.ref(terminalId).write(data);
      } catch {
        // The host is not connected; the input is dropped.
        return;
      }
      stickToBottom.current = true;
      for (const delay of ECHO_READ_DELAYS_MS) {
        setTimeout(() => readNow.current(), delay);
      }
    },
    [paseo, terminalId],
  );

  const flushPending = useCallback(
    (suffix: string) => {
      const text = withoutHiddenCharacters(pendingRef.current).replace(/\r\n|\n/g, '\r');
      setPendingText('');
      const data = text + suffix;
      if (data !== '') {
        setCursor((current) => afterText(current, data));
      }
      send(data);
    },
    [send, setPendingText],
  );

  // On the web, composed text (Japanese and other input methods) goes out once it is committed.
  const inputNode = useCallback(
    (node: NativeTextInput | null) => {
      inputRef.current = node;
    },
    [],
  );
  useEffect(() => {
    return watchComposition(inputRef.current, (isComposing) => {
      composing.current = isComposing;
      if (!isComposing) {
        setTimeout(() => {
          if (!hasLineBreak(pendingRef.current)) {
            flushPending('');
          }
        }, 0);
      }
    });
  }, [flushPending, live]);

  const onChangeText = useCallback(
    (text: string) => {
      pendingRef.current = text;
      // Text with a line break was pasted: it waits in the field until Enter, as a terminal's
      // bracketed paste does, so no line runs before the user has seen it.
      if (IS_WEB && !composing.current && !hasLineBreak(text)) {
        flushPending('');
        return;
      }
      setPending(text);
    },
    [flushPending],
  );

  const onKeyPress = useCallback(
    (event: NativeSyntheticEvent<TextInputKeyPressEventData>) => {
      const press = event.nativeEvent as TextInputKeyPressEventData & Partial<KeyPress> & { isComposing?: boolean };
      if (composing.current || press.isComposing === true) {
        return;
      }
      if (press.key === 'Enter') {
        if (IS_WEB) {
          event.preventDefault();
          flushPending('\r');
        }
        return;
      }
      if (press.key === 'Escape' && hasLineBreak(pendingRef.current)) {
        event.preventDefault();
        setPendingText('');
        return;
      }
      // While pasted text waits, the field edits it; keys do not go to the terminal.
      if (hasLineBreak(pendingRef.current) || (press.key === 'Backspace' && pendingRef.current !== '')) {
        return;
      }
      const bytes = terminalBytesOf(press);
      if (bytes !== null) {
        event.preventDefault();
        setCursor((current) => afterKey(current, press as KeyPress));
        send(bytes);
      }
    },
    [flushPending, send, setPendingText],
  );

  const focusInput = useCallback(() => {
    if (live && acceptsInput && !hasTextSelection()) {
      inputRef.current?.focus();
    }
  }, [live, acceptsInput]);

  const onScroll = useCallback((event: NativeSyntheticEvent<NativeScrollEvent>) => {
    const { contentOffset, contentSize, layoutMeasurement } = event.nativeEvent;
    stickToBottom.current = contentOffset.y + layoutMeasurement.height >= contentSize.height - LINE_HEIGHT;
  }, []);

  const onContentSizeChange = useCallback(() => {
    if (stickToBottom.current) {
      scrollRef.current?.scrollToEnd({ animated: false });
    }
  }, []);

  const typing = live && focused;
  const head = lines.length > 1 ? `${lines.slice(0, -1).join('\n')}\n` : '';
  // The API drops spaces at the end of a line; the ones just typed are put back.
  const lastChars = [
    ...Array.from(lines[lines.length - 1] ?? ''),
    ...Array<string>(typing ? trailingSpaces(cursor) : 0).fill(' '),
  ];
  const column = cursorColumn(cursor, lastChars.length, inputStart);
  const beforeCursor = typing ? lastChars.slice(0, column).join('') : lastChars.join('');
  const underCursor = lastChars[column] ?? ' ';
  const afterCursor = lastChars.slice(column + 1).join('');

  return (
    <View>
      <Pressable
        accessibilityLabel={t('terminal.output')}
        disabled={!live}
        onPress={focusInput}
        style={{
          borderRadius: 6,
          borderWidth: 1,
          borderColor: typing ? colors.accent : colors.border,
          backgroundColor: colors.surface1,
        }}
      >
        <ScrollView
          ref={scrollRef}
          nestedScrollEnabled
          onScroll={onScroll}
          scrollEventThrottle={32}
          onContentSizeChange={onContentSizeChange}
          style={{ maxHeight: visibleLines * LINE_HEIGHT + OUTPUT_PADDING * 2 }}
          contentContainerStyle={{ padding: OUTPUT_PADDING }}
        >
          <Text
            selectable
            style={{ color: colors.foreground, fontFamily: MONO_FONT, fontSize: 12, lineHeight: LINE_HEIGHT }}
          >
            {head}
            {beforeCursor}
            {typing ? (
              <>
                {pending === '' ? null : <Text style={{ color: colors.accent }}>{pending}</Text>}
                <Text style={{ color: colors.surface1, backgroundColor: colors.foreground }}>{underCursor}</Text>
                {afterCursor}
              </>
            ) : null}
          </Text>
        </ScrollView>
      </Pressable>
      {live ? (
        <TextInput
          ref={inputNode}
          editable={acceptsInput}
          value={pending}
          onChangeText={onChangeText}
          onKeyPress={onKeyPress}
          onSubmitEditing={IS_WEB ? undefined : () => flushPending('\r')}
          submitBehavior='submit'
          multiline={IS_WEB}
          onFocus={() => setFocused(true)}
          onBlur={() => setFocused(false)}
          caretHidden
          contextMenuHidden
          autoCapitalize='none'
          autoCorrect={false}
          autoComplete='off'
          spellCheck={false}
          accessibilityLabel={t('terminal.input')}
          style={{
            position: 'absolute',
            left: 0,
            bottom: 0,
            width: 1,
            height: 1,
            padding: 0,
            borderWidth: 0,
            opacity: 0,
          }}
        />
      ) : null}
    </View>
  );
}
