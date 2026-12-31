import type { PluginTheme } from '@getpaseo/plugin';
import { useMemo, useRef, useState, type ReactElement } from 'react';
import { Platform, processColor, Pressable, ScrollView, Text, View, type TextStyle } from 'react-native';

import type { Fields } from '../shared/protocol';
import { Canvas, Connection } from './canvas';
import { dark, highlight, light } from './syntax';
import type { MobileView } from './native';

export type NodeMenu = { id: number; name: string; x: number; y: number };

/** Keep the focused definition stable while previewing an adjacent call site. */
export function graphColumns(view: MobileView) {
  const graph = view.graph;
  const focus = view.focus ?? Number(graph?.focus ?? 0);
  const incoming = graph?.incoming;
  const outgoing = (graph?.byDefinition as Fields)?.[String(focus)] ?? graph?.outgoing;
  return {
    focus,
    incoming: Array.isArray(incoming) ? incoming : [],
    matches: view.rows.slice(0, view.count).map((_, index) => index),
    outgoing: Array.isArray(outgoing) ? outgoing : [],
  };
}

/** Keep the same graph coordinates at all viewport sizes. */
export function Graph({ view, colors, japanese, select, jump, menu, marks }: {
  view: MobileView;
  colors: PluginTheme['colors'];
  japanese: boolean;
  select(id: number): void;
  jump(name: string): void;
  menu(value: NodeMenu): void;
  marks: Map<string, number>;
}): ReactElement {
  const columns = graphColumns(view);
  const [showMatches, setShowMatches] = useState(view.status === 'candidates');
  const source = useRef<ScrollView>(null);
  const lines = useMemo(() => highlight(view.source ?? ''), [view.source]);
  const marked = lines.findIndex((line) => line.marked);
  const digits = Math.max(...lines.map((line) => line.number.length));
  const font = { fontFamily: (Platform.OS === 'ios' ? 'Menlo' : 'monospace'), fontSize: 13, lineHeight: 21 };
  // React Native Web supports sticky positioning outside the native TextStyle type.
  const gutter = { position: 'sticky', left: 0, zIndex: 1, userSelect: 'none' } as unknown as TextStyle;
  const [metrics, setMetrics] = useState<readonly { y: number; height: number }[]>([]);
  const target = String(view.lookup?.name ?? '').split(/::|->|\./).pop();
  const background = processColor(colors.surface0);
  const paint = (typeof background === 'number' && ((background >> 8) & 255) > 135 ? light : dark);
  const color = paint.textPrimary;
  const muted = paint.textSecondary;
  const tokens = (line: typeof lines[number]): ReactElement[] => line.spans.map(({ value, kind }, key) => (
    <Text key={key} style={[font, {
      color: paint[kind],
      fontStyle: (kind === 'comment' ? 'italic' : 'normal'),
      backgroundColor: (value === target ? paint.accentContainer : 'transparent'),
    }]}>{value}</Text>
  ));
  const selected = view.rows[view.selected ?? -1];
  const nodeWidth = 260;
  const stride = 68;
  const height = Math.max(1, columns.incoming.length, columns.outgoing.length) * stride + 84;
  const middle = height / 2;
  const stepX = nodeWidth + 64;
  const center = 16 + stepX;
  const related = view.graph?.related;

  function node(item: unknown, side: 'left' | 'center' | 'right', index: number, count: number) {
    const edge = typeof item === 'object' && item ? item as Fields : undefined;
    const id = Number(edge?.id ?? item);
    const row = view.rows[id];
    if (!row) {
      return null;
    }
    const name = String(edge?.name || (side === 'left' ? row.caller : (row.clang as Fields)?.name) || row.name);
    const parts = name.split('::');
    const symbol = parts.pop();
    const active = view.selected === id;
    const step = marks.get(name);
    const open = (event: unknown): void => {
      const pointer = event as { preventDefault?(): void; nativeEvent?: { pageX?: number; pageY?: number } };
      pointer.preventDefault?.();
      menu({ id, name, x: pointer.nativeEvent?.pageX ?? 0, y: pointer.nativeEvent?.pageY ?? 0 });
    };
    const trigger = Platform.OS === 'web' ? { onContextMenu: open } : { onLongPress: open };

    const position = middle + (index - (count - 1) / 2) * stride;
    const focus = side === 'center';
    const left = (side === 'left' ? 16 : center + stepX);
    const resolution = String(row.resolution || row.kind);
    const certainty = (japanese ? ({
      static: '静的',
      candidate: '候補',
      unresolved: '未解決',
    } as Record<string, string>)[resolution] ?? resolution : resolution);
    const kind = (row.stale ? (japanese ? '要更新' : 'stale') :
      row.definition ? (japanese ? '定義' : 'definition') : certainty);
    const location = String(row.path).split(/[\\/]/).pop() + ':' + String(row.line);
    const label = name + ' ' + String(row.parameters || '') + ' · ' + location;
    const hint = (Platform.OS === 'web' ? { title: label } : {});
    const list = !view.graph || showMatches;

    return (
      <View key={side + '-' + index + '-' + id} pointerEvents="box-none"
        style={(list ? { marginVertical: 4 } : { position: 'absolute', left: 0, top: 0, right: 0, bottom: 0 })}>
        {!focus && (
          <Connection x={side === 'left' ? left + nodeWidth : center + nodeWidth}
            from={side === 'left' ? position : middle} to={side === 'left' ? middle : position}
            active={active} paint={paint} />
        )}
        <View style={[list ? {} : { position: 'absolute', left: (focus ? center : left), top: position - 27,
          width: nodeWidth, height: 54 }, { borderRadius: 8, borderWidth: (active || (focus && !list) ? 2 : 1),
          borderColor: (active || (focus && !list) ? paint.accent : paint.borderStrong),
          backgroundColor: (active || (focus && !list) ? paint.accentContainer : paint.bgRaised),
          flexDirection: 'row', alignItems: 'center' }]}>
          <Pressable {...trigger} {...hint} accessibilityRole="button" accessibilityLabel={label}
            accessibilityState={{ selected: active }} disabled={view.pending}
            onPress={() => { setShowMatches(false); select(id); }}
            style={{ flex: 1, flexDirection: 'row', alignItems: 'center', padding: 8, gap: 8, minHeight: 48 }}>
            <Text style={{ color: paint.accent, fontSize: 14, fontWeight: 'bold', textAlign: 'center',
              backgroundColor: paint.bgCanvas, minWidth: 19, borderRadius: 5 }}>
              {step ? '#' + step : related ? '↔' : 'ƒ'}
            </Text>
            <View style={{ flex: 1 }}>
              <Text numberOfLines={1} accessibilityRole={list || focus ? undefined : 'link'}
                onPress={list || focus || view.pending ? undefined : (event) => {
                  event.stopPropagation();
                  jump(name);
                }}
                style={{ color, fontSize: 14, fontWeight: '600' }}>
                {list ? name : symbol}
              </Text>
              {list && Boolean(row.parameters) && (
                <Text style={{ color: muted, fontSize: 12 }}>{String(row.parameters).replace(/\s+/g, ' ')}</Text>
              )}
              <Text numberOfLines={1} ellipsizeMode="middle" style={{ color: (active ? paint.accent : muted), fontSize: 12 }}>
                {kind} · {location}
              </Text>
            </View>
          </Pressable>
          <Pressable disabled={view.pending} accessibilityRole="button" accessibilityLabel={name + ' …'}
            onPress={open} style={{ paddingHorizontal: 8, paddingVertical: 12 }}>
            <Text style={{ color, fontSize: 16 }}>⋯</Text>
          </Pressable>
        </View>
      </View>
    );
  }

  return (
    <View style={{ flex: 1 }}>
      {view.graph && (
        <View style={{ flexDirection: 'row', justifyContent: 'space-between', paddingHorizontal: 10, alignItems: 'center' }}>
          <Text style={{ color: muted, fontSize: 12 }}>
            {related ? (japanese ? '関連元' : 'Sources') : (japanese ? '呼び出し元候補' : 'Callers')} · {columns.incoming.length}
          </Text>
          <Pressable accessibilityRole="button" accessibilityState={{ expanded: showMatches }}
            onPress={() => setShowMatches(!showMatches)} style={{ padding: 8 }}>
            <Text style={{ color: paint.accent, fontSize: 13 }}>
              {showMatches ? (japanese ? 'グラフに戻る' : 'Back to graph') :
                (japanese ? '検索結果' : 'Matches') + ' · ' + columns.matches.length + ' ▾'}
            </Text>
          </Pressable>
          <Text style={{ color: muted, fontSize: 12 }}>
            {related ? (japanese ? '関連先' : 'Targets') : (japanese ? '呼び出し先' : 'Callees')} · {columns.outgoing.length}
          </Text>
        </View>
      )}
      {view.graph && !showMatches ? (
        <Canvas width={center * 2 + nodeWidth} height={height} paint={paint} japanese={japanese}>
          {columns.incoming.map((item, index, items) => node(item, 'left', index, items.length))}
          {columns.outgoing.map((item, index, items) => node(item, 'right', index, items.length))}
          {node(columns.focus, 'center', 0, 1)}
        </Canvas>
      ) : (
        <ScrollView contentContainerStyle={{ padding: 12, flexGrow: 1, justifyContent: 'center' }}>
          {columns.matches.map((item, index, items) => node(item, 'center', index, items.length))}
          {!view.lookup && (
            <Text style={{ color: muted, textAlign: 'center' }}>
              {japanese ? 'シンボル名または UCG リンクを入力してください' : 'Search for a symbol or paste a UCG link'}
            </Text>
          )}
        </ScrollView>
      )}
      {selected && (
        <View style={{ height: '36%', minHeight: 110, borderTopWidth: 1, borderColor: colors.surface2 }}>
          <View style={{ flexDirection: 'row', alignItems: 'center', paddingLeft: 10 }}>
            <Text selectable numberOfLines={1} style={{ color, flex: 1 }}>
              {String(selected.path).split(/[\\/]/).pop()} · {String(selected.line)}
            </Text>
            {view.reference && (
              <Pressable accessibilityRole="button" onPress={() => menu({
                id: Number(view.selected), name: String(view.reference?.name), x: 0, y: 0,
              })} style={{ padding: 10 }}>
                <Text style={{ color }}>{japanese ? '共有・操作  ⋯' : 'Share & actions  ⋯'}</Text>
              </Pressable>
            )}
          </View>
          <ScrollView ref={source} key={String(view.generation) + '-' + view.selected}
            style={{ backgroundColor: paint.codeBg }}>
            {Platform.OS === 'web' ? (
              <ScrollView horizontal contentContainerStyle={{ flexGrow: 1, paddingVertical: 6 }}>
                <View style={{ flexGrow: 1 }}>
                  {lines.map((line, index) => (
                    <View key={index}
                      onLayout={index === Math.max(0, marked - 2) ? ({ nativeEvent }) => {
                        source.current?.scrollTo({ y: nativeEvent.layout.y, animated: false });
                      } : undefined}
                      style={{
                        flexDirection: 'row',
                        alignItems: 'baseline',
                        backgroundColor: (line.marked ? paint.current : paint.codeBg),
                      }}>
                      <Text selectable={false} style={[font, gutter, {
                        textAlign: 'right',
                        paddingHorizontal: 9,
                        color: (line.marked ? paint.accent : muted),
                        borderLeftWidth: 3,
                        borderLeftColor: (line.marked ? paint.accent : 'transparent'),
                        backgroundColor: (line.marked ? paint.current : paint.codeBg),
                      }]}>
                        {line.number.padStart(digits)}
                      </Text>
                      <Text selectable style={[font, { paddingHorizontal: 8 }]}>
                        {!line.spans.length && '\n'}
                        {tokens(line)}
                      </Text>
                    </View>
                  ))}
                </View>
              </ScrollView>
            ) : (
              // Native selection cannot cross Text roots. Align the gutter to the measured text lines.
              <View style={{ flexDirection: 'row', paddingVertical: 6 }}>
                <View>
                  <Text style={[font, { paddingHorizontal: 10, opacity: 0 }]}>{'0'.repeat(digits)}</Text>
                  {lines.map((line, index) => metrics[index] && (
                    <View key={index} style={{
                      position: 'absolute', top: metrics[index].y, height: metrics[index].height,
                      left: 0, right: 0, justifyContent: 'center',
                      backgroundColor: (line.marked ? paint.current : paint.codeBg),
                    }}>
                      <Text style={[font, { textAlign: 'right', paddingRight: 8, color: (line.marked ? paint.accent : muted) }]}>
                        {line.number}
                      </Text>
                    </View>
                  ))}
                </View>
                <ScrollView horizontal contentContainerStyle={{ flexGrow: 1 }}>
                  <View style={{ flexGrow: 1 }}>
                    {metrics[marked] && <View pointerEvents="none" style={{
                      position: 'absolute', top: metrics[marked].y, height: metrics[marked].height,
                      left: 0, right: 0, backgroundColor: paint.current,
                    }} />}
                    <Text selectable style={[font, { paddingHorizontal: 8 }]} onTextLayout={({ nativeEvent }) => {
                      const measured = nativeEvent.lines;
                      setMetrics((previous) => (
                        previous.length === measured.length && measured.every((line, index) =>
                          previous[index].y === line.y && previous[index].height === line.height) ?
                        previous :
                        measured.map(({ y, height }) => ({ y, height }))
                      ));
                      source.current?.scrollTo({ y: measured[Math.max(0, marked - 2)]?.y ?? 0, animated: false });
                    }}>
                      {lines.map((line, index) => (
                        <Text key={index}>{tokens(line)}{index < lines.length - 1 ? '\n' : ''}</Text>
                      ))}
                    </Text>
                  </View>
                </ScrollView>
              </View>
            )}
          </ScrollView>
        </View>
      )}
    </View>
  );
}
