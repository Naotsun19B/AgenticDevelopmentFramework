// The pill's label and its popover: the agent's latest lightweight-router
// verdicts, each with what it means, for a host that cannot show the Mod's
// status line.

import { type PluginHostProps, useTranslation } from '@getpaseo/plugin/client';
import type { ReactElement } from 'react';
import { Text, View } from 'react-native';

import type { LrAgentStatus, LrGuardStatus, LrRouteStatus } from '../shared/contracts';
import { type Translate, messages } from './translations';

/** The theme colours the popover draws with. */
type ThemeColors = PluginHostProps['theme']['colors'];

/** The message that says what each guard block means, in the words the person sees. */
const GUARD_BLOCK_KEYS = {
  'ask': 'guard.blockedAsk',
  'declare': 'guard.blockedDeclare',
  'next-command': 'guard.blockedNextCommand',
} as const;

/** The message that says what each recommended route means. */
const ROUTE_KEYS = {
  'primary': 'route.primary',
  'read-only': 'route.readOnly',
  'source-explorer': 'route.sourceExplorer',
  'impl-worker': 'route.implWorker',
  'verify': 'route.verify',
  'ask-user': 'route.askUser',
  'no-action': 'route.noAction',
} as const;

/** Whether a value is one of the keys of a table. */
function isKeyOf<TTable extends object>(table: TTable, key: string): key is Extract<keyof TTable, string> {
  return Object.prototype.hasOwnProperty.call(table, key);
}

/** The pill's short label, such as "LR primary · pass". */
export function pillLabelOf(status: LrAgentStatus): string {
  const parts: string[] = [];
  if (status.route !== undefined) {
    parts.push(status.route.route);
  }

  // A block the view does not know, such as a reason an older stop hook wrote, is too long for the pill.
  const block = status.guard?.block;
  if (block === null) {
    parts.push('pass');
  } else if (block !== undefined) {
    parts.push((isKeyOf(GUARD_BLOCK_KEYS, block) ? `blocked:${block}` : 'blocked'));
  }

  return (parts.length === 0 ? 'LR idle' : `LR ${parts.join(' · ')}`);
}

/** A local clock time, such as 14:05:32, in the app's language. */
function clockOf(isoTime: string, locale: string): string {
  const time = new Date(isoTime);
  return (Number.isNaN(time.getTime()) ? '' : time.toLocaleTimeString(locale));
}

/** One verdict: a heading, the status line as Claude Code shows it, and what it means. */
function VerdictBlock({ heading, line, at, meaning, colors }: {
  heading: string;
  line: string;
  at: string;
  meaning: string;
  colors: ThemeColors;
}): ReactElement {
  const { locale } = useTranslation(messages);
  return (
    <View style={{ gap: 4 }}>
      <View style={{ flexDirection: 'row', justifyContent: 'space-between', gap: 8 }}>
        <Text style={{ color: colors.foreground, fontSize: 14, fontWeight: '600' }}>{heading}</Text>
        <Text style={{ color: colors.foregroundMuted, fontSize: 12 }}>{clockOf(at, locale)}</Text>
      </View>
      <Text style={{ color: colors.foreground, fontSize: 13 }}>{meaning}</Text>
      <Text selectable style={{ color: colors.foregroundMuted, fontFamily: 'monospace', fontSize: 11 }}>{line}</Text>
    </View>
  );
}

/** What a routing verdict means. */
function routeMeaning(route: LrRouteStatus, t: Translate): string {
  const confidence = (
    route.confidence === null ?
    t('route.classifierFailed') :
    t('route.confidence', { confidence: route.confidence.toFixed(2) })
  );
  const routeText = (isKeyOf(ROUTE_KEYS, route.route) ? t(ROUTE_KEYS[route.route]) : route.route);
  return t('route.meaning', { route: routeText, confidence });
}

/** What a turn-ending verdict means. */
function guardMeaning(guard: LrGuardStatus, provider: LrAgentStatus['provider'], t: Translate): string {
  // The stop hook of the other harnesses asks the local model when the settings select it, never Haiku.
  let decidedBy: string;
  if (provider !== 'claude') {
    decidedBy = (guard.source === 'model' ? t('guard.decidedByLocalModel') : t('guard.decidedByNative'));
  } else {
    decidedBy = (guard.source === 'model' ? t('guard.decidedByModel') : t('guard.decidedByRegex'));
  }

  let verdict: string;
  if (guard.block === null) {
    verdict = t('guard.allowed');
  } else if (isKeyOf(GUARD_BLOCK_KEYS, guard.block)) {
    verdict = t(GUARD_BLOCK_KEYS[guard.block]);
  } else {
    verdict = t('guard.blockedOther', { block: guard.block });
  }

  return t('guard.meaning', { verdict, decidedBy });
}

/** The popover: the agent's latest routing and turn-ending verdicts. */
export function StatusView({ status, colors }: { status: LrAgentStatus; colors: ThemeColors }): ReactElement {
  const { t } = useTranslation(messages);
  return (
    <View style={{ gap: 14 }}>
      <Text style={{ color: colors.foregroundMuted, fontSize: 12 }}>
        {t(status.provider === 'claude' ? 'status.intro' : 'status.nativeIntro')}
      </Text>
      {status.provider !== 'claude' && status.guard === undefined && (
        <Text style={{ color: colors.foregroundMuted, fontSize: 12 }}>{t('status.awaitingVerdict')}</Text>
      )}
      {(status.idle !== undefined ?
        (
          <VerdictBlock
            heading={t('status.settingsHeading')}
            line={status.idle.line}
            at={status.idle.at}
            meaning={t('status.settingsMeaning')}
            colors={colors}
          />
        ) :
        null
      )}
      {(status.route !== undefined ?
        (
          <VerdictBlock
            heading={t('status.routingHeading')}
            line={status.route.line}
            at={status.route.at}
            meaning={routeMeaning(status.route, t)}
            colors={colors}
          />
        ) :
        null
      )}
      {(status.guard !== undefined ?
        (
          <VerdictBlock
            heading={t('status.turnEndGuardHeading')}
            line={status.guard.line}
            at={status.guard.at}
            meaning={guardMeaning(status.guard, status.provider, t)}
            colors={colors}
          />
        ) :
        null
      )}
    </View>
  );
}
