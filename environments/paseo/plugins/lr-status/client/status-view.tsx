// The pill's label and its popover: the agent's latest lightweight-router
// verdicts, each with what it means, for a host that cannot show the Mod's
// status line.

import type { PluginHostProps } from '@getpaseo/plugin/client';
import type { ReactElement } from 'react';
import { Text, View } from 'react-native';

import type { LrAgentStatus, LrGuardStatus, LrRouteStatus } from '../shared/contracts';

/** The theme colours the popover draws with. */
type ThemeColors = PluginHostProps['theme']['colors'];

/** What each guard block means, in the words the person sees. */
const GUARD_BLOCK_TEXT: Readonly<Record<string, string>> = {
  ask: 'Blocked: the turn was about to end on a question in prose (asked again through AskUserQuestion)',
  declare: 'Blocked: the turn was about to end on an announcement (made to act before ending)',
};

/** What each recommended route means. */
const ROUTE_TEXT: Readonly<Record<string, string>> = {
  'primary': 'The main model handles it as is',
  'read-only': 'A read-only investigation is enough',
  'source-explorer': 'UE source research can go to a subagent',
  'impl-worker': 'The implementation can go to a worker',
  'verify': 'The build and test checks can be delegated',
  'ask-user': 'A decision for the user',
  'no-action': 'Nothing needs doing',
};

/** The pill's short label, such as "LR primary · pass". */
export function pillLabelOf(status: LrAgentStatus): string {
  const parts: string[] = [];
  if (status.route !== undefined) {
    parts.push(status.route.route);
  }

  if (status.guard !== undefined) {
    parts.push((status.guard.block === null ? 'pass' : `blocked:${status.guard.block}`));
  }

  return (parts.length === 0 ? 'LR idle' : `LR ${parts.join(' · ')}`);
}

/** A local clock time, such as 14:05:32. */
function clockOf(isoTime: string): string {
  const time = new Date(isoTime);
  return (Number.isNaN(time.getTime()) ? '' : time.toLocaleTimeString());
}

/** One verdict: a heading, the status line as Claude Code shows it, and what it means. */
function VerdictBlock({ heading, line, at, meaning, colors }: {
  heading: string;
  line: string;
  at: string;
  meaning: string;
  colors: ThemeColors;
}): ReactElement {
  return (
    <View style={{ gap: 4 }}>
      <View style={{ flexDirection: 'row', justifyContent: 'space-between', gap: 8 }}>
        <Text style={{ color: colors.foreground, fontSize: 14, fontWeight: '600' }}>{heading}</Text>
        <Text style={{ color: colors.foregroundMuted, fontSize: 12 }}>{clockOf(at)}</Text>
      </View>
      <Text style={{ color: colors.foreground, fontSize: 13 }}>{meaning}</Text>
      <Text selectable style={{ color: colors.foregroundMuted, fontFamily: 'monospace', fontSize: 11 }}>{line}</Text>
    </View>
  );
}

/** What a routing verdict means. */
function routeMeaning(route: LrRouteStatus): string {
  const confidence = (
    route.confidence === null ?
    'the classifier failed, so the default' :
    `confidence ${route.confidence.toFixed(2)}`
  );
  return `${ROUTE_TEXT[route.route] ?? route.route} (${confidence}). Recorded only; the main model is not steered (shadow)`;
}

/** What a turn-ending verdict means. */
function guardMeaning(guard: LrGuardStatus): string {
  const decidedBy = (guard.source === 'model' ? 'Decided by Haiku' : 'Low confidence, so decided by regex');
  const verdict = (
    guard.block === null ?
    'The last sentence is fine; the turn was allowed to end' :
    (GUARD_BLOCK_TEXT[guard.block] ?? `Blocked (${guard.block})`)
  );
  return `${verdict}. ${decidedBy}`;
}

/** The popover: the agent's latest routing and turn-ending verdicts. */
export function StatusView({ status, colors }: { status: LrAgentStatus; colors: ThemeColors }): ReactElement {
  return (
    <View style={{ gap: 14 }}>
      <Text style={{ color: colors.foregroundMuted, fontSize: 12 }}>
        lightweight-router (LR) is a Mod that judges each Claude turn with a cheap model (Haiku). This shows what
        Claude Desktop shows in its status line.
      </Text>
      {(status.idle !== undefined ?
        (
          <VerdictBlock
            heading='Settings'
            line={status.idle.line}
            at={status.idle.at}
            meaning='The mode, whether the turn-end guard is on, and the model that judges'
            colors={colors}
          />
        ) :
        null
      )}
      {(status.route !== undefined ?
        (
          <VerdictBlock
            heading='Routing'
            line={status.route.line}
            at={status.route.at}
            meaning={routeMeaning(status.route)}
            colors={colors}
          />
        ) :
        null
      )}
      {(status.guard !== undefined ?
        (
          <VerdictBlock
            heading='Turn-end guard'
            line={status.guard.line}
            at={status.guard.at}
            meaning={guardMeaning(status.guard)}
            colors={colors}
          />
        ) :
        null
      )}
    </View>
  );
}
