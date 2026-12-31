import type { PluginTheme } from '@getpaseo/plugin';
import { useMemo, useState, type ReactElement } from 'react';
import { Platform, Pressable, ScrollView, Text, View } from 'react-native';

import { record, type Fields } from '../shared/protocol';
import { Canvas, Connection, paletteOf } from './canvas';
import { differenceColumns, neighborName, type DifferenceKind, type DifferenceRow } from './difference';
import type { Message } from './messages';

/** What the comparison view currently shows. */
export type ComparisonState = {
  /** Number of the latest request. Replies to earlier ones are ignored. */
  request: number;

  /** Symbol to compare. */
  name: string;

  /** Labels offered as the older side, once the daemon has listed them. */
  baselines?: string[];

  /** Chosen older side. */
  baseline?: string;

  /** Result of the latest request. */
  report?: Fields;

  /** Whether a reply is outstanding. */
  isPending: boolean;

  /** Whether the latest request failed. */
  hasFailed: boolean;
};

const KINDS = {
  added: { sign: '+', message: 'diffAdded', color: 'string' },
  not_found_on_right: { sign: '−', message: 'diffMissing', color: 'number' },
  candidates: { sign: '?', message: 'diffCandidates', color: 'macro' },
  common: { sign: '', message: 'diffCommon', color: 'borderStrong' },
} as const satisfies Record<DifferenceKind, { sign: string; message: Message; color: string }>;
const STATUSES: Record<string, Message> = {
  common: 'diffCommon',
  candidates: 'diffCandidates',
  not_found: 'diffNeither',
  not_found_on_left: 'diffOnlyAfter',
  not_found_on_right: 'diffMissing',
};

const NODE_WIDTH = 170;
const NODE_HEIGHT = 48;
const ROW_HEIGHT = 58;
// Matches the width that Connection draws.
const GUTTER = 64;
const HEADING = 34;
const GRAPH_WIDTH = NODE_WIDTH * 3 + GUTTER * 2;
const GRAPH_GAP = 36;
// Below this width both graphs would shrink too far to read next to each other.
const SIDE_BY_SIDE_WIDTH = 820;

/** Apply a reply from the daemon, or keep the state when it answers an earlier request. */
export function receiveComparison(state: ComparisonState | undefined, message: Fields): ComparisonState | undefined {
  if (!state || message.request !== state.request) {
    return state;
  }

  if (message.hasFailed === true) {
    return { ...state, isPending: false, hasFailed: true };
  }

  if (Array.isArray(message.baselines)) {
    return { ...state, isPending: false, baselines: message.baselines.map(String) };
  }
  return { ...state, isPending: false, report: record(message.report) };
}

/** Draw both graphs on one canvas, so that panning and zooming keep their rows aligned. */
function Graphs({ report, showsCommon, isWide, colors, translate, follow, open }: {
  report: Fields;
  showsCommon: boolean;
  isWide: boolean;
  colors: PluginTheme['colors'];
  translate(message: Message): string;
  follow(name: string): void;
  open(name: string): void;
}): ReactElement {
  const paint = paletteOf(colors);
  const { columns } = useMemo(() => differenceColumns(report, showsCommon), [report, showsCommon]);
  const rowCount = Math.max(1, columns.incoming.length, columns.focus.length, columns.outgoing.length);
  const graphHeight = HEADING + rowCount * ROW_HEIGHT;
  const focusCenter = HEADING + Math.max(1, columns.focus.length) * ROW_HEIGHT / 2;

  function node(row: DifferenceRow, side: 'left' | 'right', column: number, index: number): ReactElement {
    const item = row[side];
    const place = {
      position: 'absolute',
      left: column * (NODE_WIDTH + GUTTER),
      top: HEADING + index * ROW_HEIGHT + (ROW_HEIGHT - NODE_HEIGHT) / 2,
      width: NODE_WIDTH,
      height: NODE_HEIGHT,
      borderRadius: 8,
    } as const;
    if (!item) {
      return (
        <View key={column + '-' + index} style={{ ...place, borderWidth: 1, borderStyle: 'dashed', opacity: 0.6,
          borderColor: paint.borderStrong }} />
      );
    }

    const { sign, message, color } = KINDS[row.kind];
    const name = String(item.name);
    const signature = [name + String(item.parameters ?? '').replace(/\s+/g, ' '), item.qualifiers].filter(Boolean).join(' ');
    const file = (item.path ? String(item.path).split(/[\\/]/).pop() + (item.line ? ':' + item.line : '') : '');
    const isFocus = column === 1;
    const isChanged = row.kind === 'added' || row.kind === 'not_found_on_right';
    const label = [translate(KINDS[row.kind].message), signature, file].filter(Boolean).join(' · ');
    const position = HEADING + (index + 0.5) * ROW_HEIGHT;
    const isIncoming = column === 0;
    return (
      <View key={column + '-' + index} pointerEvents="box-none"
        style={{ position: 'absolute', left: 0, top: 0, right: 0, bottom: 0 }}>
        {!isFocus && (
          <Connection x={(isIncoming ? NODE_WIDTH : NODE_WIDTH * 2 + GUTTER)}
            from={(isIncoming ? position : focusCenter)} to={(isIncoming ? focusCenter : position)}
            active={isChanged} paint={paint} color={paint[color]} />
        )}
        <Pressable {...(Platform.OS === 'web' ? { title: label } : {})} accessibilityRole="button"
          accessibilityLabel={label} disabled={isFocus && side === 'left'}
          onPress={() => (isFocus ? open(name) : follow(neighborName(name)))}
          style={{ ...place, flexDirection: 'row', alignItems: 'center', gap: 6, paddingHorizontal: 8,
            borderWidth: (isChanged || isFocus ? 2 : 1), borderStyle: (row.kind === 'candidates' ? 'dashed' : 'solid'),
            borderColor: (isFocus && row.kind === 'common' ? paint.accent : paint[color]),
            backgroundColor: (isFocus ? paint.accentContainer : paint.bgRaised) }}>
          {Boolean(sign) && <Text style={{ color: paint[color], fontSize: 18, fontWeight: '700' }}>{sign}</Text>}
          <View style={{ flex: 1 }}>
            <Text numberOfLines={1} style={{ color: paint.textPrimary, fontSize: 13, fontWeight: '600' }}>{signature}</Text>
            {Boolean(file) && (
              <Text numberOfLines={1} ellipsizeMode="middle" style={{ color: paint.textSecondary, fontSize: 12 }}>
                {file + (item.path_changed ? ' · ' + translate('diffPath') : '')}
              </Text>
            )}
          </View>
        </Pressable>
      </View>
    );
  }

  const graphs = (['left', 'right'] as const).map((side, index) => (
    <View key={side} style={{ position: 'absolute', width: GRAPH_WIDTH, height: graphHeight,
      left: (isWide ? index * (GRAPH_WIDTH + GRAPH_GAP) : 0), top: (isWide ? 0 : index * (graphHeight + GRAPH_GAP)) }}>
      <Text numberOfLines={1} style={{ color: paint.textPrimary, fontSize: 14, fontWeight: '600', padding: 6 }}>
        {translate((side === 'left' ? 'diffBefore' : 'diffAfter')) + ' · ' + String((report[side] as Fields).label)}
      </Text>
      {[columns.incoming, columns.focus, columns.outgoing].flatMap((rows, column) =>
        rows.map((row, position) => node(row, side, column, position)))}
    </View>
  ));
  return (
    <Canvas width={(isWide ? GRAPH_WIDTH * 2 + GRAPH_GAP : GRAPH_WIDTH)}
      height={(isWide ? graphHeight : graphHeight * 2 + GRAPH_GAP)}
      paint={paint} zoomLabel={translate('diffFit')} startsAtTop>
      {graphs}
    </Canvas>
  );
}

/** Show the comparison with the limits of its evidence, which a graph of names alone would hide. */
export function Comparison({ state, label, width, colors, translate, choose, follow, open, close }: {
  state: ComparisonState;
  label: string;
  width: number;
  colors: PluginTheme['colors'];
  translate(message: Message): string;
  choose(baseline: string): void;
  follow(name: string): void;
  open(name: string): void;
  close(): void;
}): ReactElement {
  const [showsCommon, setShowsCommon] = useState(true);
  const { baselines, baseline, report } = state;
  const paint = paletteOf(colors);
  const text = { color: colors.foreground };
  const muted = { color: colors.foregroundMuted, fontSize: 12 };
  const symbol = report?.symbol as Fields | undefined;
  const omitted = (report ? differenceColumns(report, showsCommon).omitted : 0);
  const isWide = width >= SIDE_BY_SIDE_WIDTH;
  const chip = { paddingHorizontal: 8, paddingVertical: 6, borderRadius: 6, backgroundColor: colors.surface2 };
  return (
    <View style={{ flex: 1 }}>
      <View style={{ padding: 8, gap: 6 }}>
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
          <Text numberOfLines={2} style={{ ...text, flex: 1, fontWeight: '600' }}>
            {[translate('diffTitle'), state.name, symbol && translate(STATUSES[String(symbol.status)] ?? 'diffCandidates')]
              .filter(Boolean).join(' · ')}
          </Text>
          <Pressable accessibilityRole="button" onPress={close} style={chip}>
            <Text style={text}>{translate('diffClose')}</Text>
          </Pressable>
        </View>
        {baselines && baselines.length > 0 && (
          <ScrollView horizontal contentContainerStyle={{ gap: 6, alignItems: 'center' }}>
            <Text style={muted}>{translate('diffBaseline')}</Text>
            {baselines.map((item) => (
              <Pressable key={item} accessibilityRole="button" accessibilityState={{ selected: item === baseline }}
                disabled={state.isPending} onPress={() => choose(item)} style={chip}>
                <Text style={text}>{(item === baseline ? '✓ ' : '') + item + ' → ' + label}</Text>
              </Pressable>
            ))}
          </ScrollView>
        )}
        {baselines?.length === 0 && (
          <>
            <Text style={text}>{translate('diffNoBaseline')}</Text>
            <Text selectable style={text}>{'ucg --db <DB> freeze ' + label + ' ' + label + '@before'}</Text>
          </>
        )}
        {state.isPending && <Text style={muted}>{translate('diffLoading')}</Text>}
        {state.hasFailed && <Text style={text}>{translate('diffFailed')}</Text>}
        {report && (
          <>
            <Text style={muted}>
              {[report.left as Fields, report.right as Fields].map((side) =>
                [side.label, (side.mode === 'clang' ? 'Clang' : side.mode), side.fallback && translate('diffFallback'),
                  side.truncated && translate('diffTruncated')].filter(Boolean).join(' · ')).join('  →  ')}
            </Text>
            {report.mode_mismatch === true && <Text style={text}>{'⚠ ' + translate('diffMode')}</Text>}
            <View style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 10 }}>
              {(['added', 'not_found_on_right', 'candidates'] as const).map((kind) => (
                <Text key={kind} style={{ color: paint[KINDS[kind].color], fontSize: 12 }}>
                  {KINDS[kind].sign + ' ' + translate(KINDS[kind].message)}
                </Text>
              ))}
              <Pressable accessibilityRole="checkbox" accessibilityState={{ checked: showsCommon }}
                onPress={() => setShowsCommon(!showsCommon)} style={chip}>
                <Text style={text}>{(showsCommon ? '☑ ' : '☐ ') + translate('diffShowCommon')}</Text>
              </Pressable>
              {omitted > 0 && <Text style={muted}>{translate('diffOmitted') + ' · ' + omitted}</Text>}
            </View>
          </>
        )}
      </View>
      {report ? (
        <Graphs key={state.request + '-' + isWide + '-' + showsCommon} report={report} showsCommon={showsCommon}
          isWide={isWide} colors={colors} translate={translate} follow={follow} open={open} />
      ) : <View style={{ flex: 1 }} />}
      {report && <Text style={{ ...muted, padding: 6 }}>{translate('diffNote')}</Text>}
    </View>
  );
}
