import type { PluginTheme } from '@getpaseo/plugin';
import { useRef, useState, type ReactElement } from 'react';
import { Platform, Pressable, ScrollView, Text, View } from 'react-native';

import type { Fields } from '../shared/protocol';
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

/** A single data model drives the wide and stacked layouts. */
export function Graph({ view, colors, japanese, select, menu, marks }: {
  view: MobileView;
  colors: PluginTheme['colors'];
  japanese: boolean;
  select(id: number): void;
  menu(value: NodeMenu): void;
  marks: Map<string, number>;
}): ReactElement {
  const [width, setWidth] = useState(0);
  const isStacked = width < 660;
  const columns = graphColumns(view);
  const [expanded, setExpanded] = useState<string[]>([]);
  const source = useRef<ScrollView>(null);
  const lines = view.source?.split(/\r?\n/) ?? [];
  const marked = lines.findIndex((line) => line.startsWith('>'));
  const color = colors.foreground;
  const muted = colors.foregroundMuted;
  const selected = view.rows[view.selected ?? -1];
  function column(title: string, items: unknown[], side: 'left' | 'center' | 'right'): ReactElement {
    const limit = !view.graph ? items.length : side === 'center' || isStacked ? 1 : 3;
    const isOpen = expanded.includes(side);
    const currentId = side === 'center' ? columns.focus : view.selected;
    const ordered = items.slice();
    const selectedIndex = ordered.findIndex((entry) => (typeof entry === 'number' ? entry : (entry as Fields)?.id) === currentId);
    if (selectedIndex > 0 && !isOpen) {
      ordered.unshift(...ordered.splice(selectedIndex, 1));
    }
    return (
      <View style={{ gap: 8, flex: isStacked ? undefined : 1, minWidth: 0 }}>
        <Text style={{ color: muted, fontSize: 12 }}>{title} · {items.length}</Text>
        {!items.length && <Text style={{ color: muted }}>—</Text>}
        {(isOpen ? items : ordered.slice(0, limit)).map((item, position) => {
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
          return (
            <View key={position + '-' + id} style={{ borderRadius: 10, borderWidth: 1,
              borderColor: active ? colors.accent || color : colors.surface2, backgroundColor: active ? colors.surface2 : colors.surface1 }}>
              <Pressable {...trigger} accessibilityRole="button" accessibilityState={{ selected: active }}
                disabled={view.pending} onPress={() => select(id)} style={{ gap: 5, padding: 12, paddingRight: 36 }}>
                <Text numberOfLines={1} style={{ color: muted, fontSize: 12 }}>
                  {step ? '#' + step + '  ' : ''}{parts.join('::') || String(row.kind)}
                </Text>
                <Text style={{ color, fontSize: 15, fontWeight: '600' }}>{symbol}</Text>
                {side === 'center' && Boolean(row.parameters) && (
                  <Text numberOfLines={2} style={{ color: muted, fontSize: 12 }}>{String(row.parameters).replace(/\s+/g, ' ')}</Text>
                )}
                <Text style={{ color: muted, fontSize: 12 }}>
                  {String(row.path).split(/[\\/]/).pop()} · {String(row.line)}
                  {row.stale ? (japanese ? ' · 要更新' : ' · stale') :
                    row.definition ? (japanese ? ' · 定義' : ' · definition') : ' · ' + String(row.resolution || row.kind)}
                </Text>
              </Pressable>
              <Pressable disabled={view.pending} accessibilityRole="button" accessibilityLabel={name + ' …'}
                onPress={open} style={{ position: 'absolute', top: 0, right: 0, padding: 10 }}>
                <Text style={{ color, fontSize: 18 }}>⋯</Text>
              </Pressable>
            </View>
          );
        })}
        {items.length > limit && (
          <Pressable accessibilityRole="button" accessibilityState={{ expanded: isOpen }}
            onPress={() => setExpanded(isOpen ? expanded.filter((item) => item !== side) : [...expanded, side])}
            style={{ padding: 8, alignSelf: 'flex-start' }}>
            <Text style={{ color: muted }}>
              {isOpen ? (japanese ? '− 折りたたむ' : '− Collapse') :
                '+ ' + (items.length - limit) + (japanese ? ' 件を表示' : ' more')}
            </Text>
          </Pressable>
        )}
      </View>
    );
  }
  const arrow = !isStacked && <Text style={{ color: muted, marginTop: 60, fontSize: 18 }}>⟶</Text>;
  const center = column(japanese ? '検索結果' : 'Matches', columns.matches, 'center');
  return (
    <View style={{ flex: 1 }} onLayout={(event) => setWidth(event.nativeEvent.layout.width)}>
      <ScrollView contentContainerStyle={{ padding: 12, flexGrow: 1, justifyContent: 'center' }}>
        {view.lookup ? (
          <View style={{ gap: 10, flexDirection: isStacked ? 'column' : 'row' }}>
            {isStacked && center}
            {view.graph && column(view.graph.related ? (japanese ? '関連元' : 'Sources') : (japanese ? '呼び出し元・候補' : 'Caller candidates'), columns.incoming, 'left')}
            {view.graph && arrow}
            {!isStacked && center}
            {view.graph && arrow}
            {view.graph && column(view.graph.related ? (japanese ? '関連先' : 'Targets') : (japanese ? '呼び出し先' : 'Callees'), columns.outgoing, 'right')}
          </View>
        ) : (
          <Text style={{ color: muted, textAlign: 'center' }}>
            {japanese ? 'シンボル名または UCG リンクを入力してください' : 'Search for a symbol or paste a UCG link'}
          </Text>
        )}
      </ScrollView>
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
            onContentSizeChange={() => source.current?.scrollTo({ y: Math.max(0, marked - 2) * 21, animated: false })}
            style={{ backgroundColor: colors.surface1 }}>
            <ScrollView horizontal contentContainerStyle={{ padding: 10 }}>
              <Text selectable style={{ color, fontFamily: 'monospace', fontSize: 13, lineHeight: 21 }}>
                {lines.map((line, index) => (
                  <Text key={index} style={index === marked ? { backgroundColor: colors.surface2, fontWeight: 'bold' } : undefined}>
                    {line}{index < lines.length - 1 ? '\n' : ''}
                  </Text>
                ))}
              </Text>
            </ScrollView>
          </ScrollView>
        </View>
      )}
    </View>
  );
}
