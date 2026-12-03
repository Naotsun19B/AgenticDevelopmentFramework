// The session leases screen: every lease session-coordination keeps on the
// daemon's machine, grouped by repository and shared resource and refreshed
// while the screen is open, and a release by hand behind a confirmation step
// that warns when the holder may still be working.

import { type PluginHostProps, type PluginScreenProps, useRpc, useTranslation } from '@getpaseo/plugin/client';
import { ScrollView, TextInput } from '@getpaseo/plugin/client/ui';
import { useMutation, useQuery } from '@tanstack/react-query';
import { type ReactElement, useEffect, useMemo, useState } from 'react';
import { Pressable, Text, View } from 'react-native';

import {
  type LeaseKeyView,
  type LeasesSnapshot,
  type LeaseState,
  type LeaseView,
  type LiveSessionView,
  sessionLeasesOverview,
  sessionLeasesRelease,
} from '../shared/contracts';
import {
  clockTextOf,
  holderTextOf,
  keyKindLabelOf,
  keyTitleOf,
  liveHolderWarningOf,
  processTextOf,
  releaseMessageOf,
  remainingTextOf,
  stateLabelOf,
} from './lease-text';
import { messages } from './translations';

/** The theme colours the screen draws with. */
type ThemeColors = PluginHostProps['theme']['colors'];

/** How often the list is read again while the screen is open. */
const REFRESH_INTERVAL_MS = 5000;

/** The query the list is cached under. */
const OVERVIEW_QUERY_KEY = ['session-leases-overview'] as const;

/** The text sizes (the app's `fontSize.sm` and `base`). */
const SMALL_FONT_SIZE = 12;
const BASE_FONT_SIZE = 14;

/** The lease a person chose to release, as it was when they chose it. */
interface ChosenLease {
  // The key directory the lease is under.
  key: string;

  // The heading of the lease's repository or shared resource.
  keyTitle: string;

  // The lease as the person saw it; its holder and acquisition time name it to the pack.
  lease: LeaseView;
}

/** The line shown after a release, until the next one. */
interface ReleaseNotice {
  // What happened.
  message: string;

  // Whether a lease was released.
  isReleased: boolean;
}

/** What the rows need to choose, confirm and cancel a release. */
interface ReleaseControls {
  // The lease being confirmed, or null when none is.
  chosen: ChosenLease | null;

  // The reason the person typed.
  reason: string;

  // Whether a release is running.
  isPending: boolean;

  // Opens the confirmation step for a lease.
  choose: (chosenLease: ChosenLease) => void;

  // Changes the reason.
  setReason: (text: string) => void;

  // Releases the chosen lease.
  confirm: () => void;

  // Closes the confirmation step.
  cancel: () => void;
}

/** Whether two readings are of the same lease: the same holder took it at the same time. */
function isSameLease(left: LeaseView, right: LeaseView): boolean {
  return (left.holder === right.holder && left.acquiredAt === right.acquiredAt);
}

/** The lease now at a key and resource, or null when the list has none there. */
function leaseAt(snapshot: LeasesSnapshot | undefined, key: string, resource: string): LeaseView | null {
  const keyView = snapshot?.keys.find((candidate) => candidate.key === key);
  return keyView?.leases.find((candidate) => candidate.resource === resource) ?? null;
}

/** The colour of a lease state. */
function stateColorOf(state: LeaseState, colors: ThemeColors): string {
  switch (state) {
    case 'held':
      return colors.statusSuccess;
    case 'holder-gone':
      return colors.statusWarning;
    default:
      return colors.foregroundMuted;
  }
}

/** A message of an error the RPC threw. */
function errorTextOf(error: unknown): string {
  return (error instanceof Error ? error.message : String(error));
}

/** A button of the screen. */
function ActionButton({ title, color, textColor, isDisabled, onPress }: {
  // The label, also read out by screen readers.
  title: string;

  // The background colour.
  color: string;

  // The label's colour.
  textColor: string;

  // Whether presses are ignored.
  isDisabled?: boolean;

  // What a press does.
  onPress: () => void;
}): ReactElement {
  return (
    <Pressable
      accessibilityRole='button'
      accessibilityLabel={title}
      disabled={isDisabled}
      onPress={onPress}
      style={{
        alignSelf: 'flex-start',
        paddingVertical: 6,
        paddingHorizontal: 12,
        borderRadius: 6,
        backgroundColor: color,
        opacity: (isDisabled ? 0.5 : 1),
      }}
    >
      <Text style={{ color: textColor, fontSize: SMALL_FONT_SIZE, fontWeight: '600' }}>{title}</Text>
    </Pressable>
  );
}

/** The confirmation step under the row of the chosen lease. */
function ConfirmRelease({ chosen, latest, controls, colors }: {
  // The lease the person chose.
  chosen: ChosenLease;

  // The lease now at the same key and resource, or null when there is none.
  latest: LeaseView | null;

  // What the buttons do.
  controls: ReleaseControls;

  // The colours to draw with.
  colors: ThemeColors;
}): ReactElement {
  const { t } = useTranslation(messages);
  const isStillSame = (latest !== null && isSameLease(latest, chosen.lease));
  const shownLease = (isStillSame && latest !== null ? latest : chosen.lease);
  const warning = liveHolderWarningOf(shownLease, t);

  return (
    <View
      style={{
        gap: 8,
        padding: 10,
        borderRadius: 6,
        borderWidth: 1,
        borderColor: (warning === '' ? colors.border : colors.statusWarning),
        backgroundColor: colors.surface1,
      }}
    >
      <Text style={{ color: colors.foreground, fontSize: BASE_FONT_SIZE, fontWeight: '600' }}>
        {t('confirm.question', { resource: chosen.lease.resource, holder: holderTextOf(chosen.lease, t) })}
      </Text>
      {(
        warning === '' ?
        null :
        <Text style={{ color: colors.statusWarning, fontSize: SMALL_FONT_SIZE }}>{warning}</Text>
      )}
      {(
        isStillSame ?
        null :
        <Text style={{ color: colors.statusWarning, fontSize: SMALL_FONT_SIZE }}>
          {t('confirm.changedSinceChosen')}
        </Text>
      )}
      <TextInput
        value={controls.reason}
        onChangeText={controls.setReason}
        placeholder={t('confirm.reasonPlaceholder')}
        autoCapitalize='none'
        autoCorrect={false}
        style={{
          color: colors.foreground,
          fontSize: SMALL_FONT_SIZE,
          paddingVertical: 6,
          paddingHorizontal: 8,
          borderRadius: 6,
          borderWidth: 1,
          borderColor: colors.border,
          backgroundColor: colors.surface0,
        }}
      />
      <View style={{ flexDirection: 'row', gap: 8 }}>
        <ActionButton
          title={(controls.isPending ? t('confirm.releasing') : t('confirm.release'))}
          color={colors.statusDanger}
          textColor={colors.accentForeground}
          isDisabled={controls.isPending}
          onPress={controls.confirm}
        />
        <ActionButton
          title={t('confirm.cancel')}
          color={colors.surface2}
          textColor={colors.foreground}
          isDisabled={controls.isPending}
          onPress={controls.cancel}
        />
      </View>
    </View>
  );
}

/** One lease: state, holder, purpose and time left, and its release button or confirmation step. */
function LeaseRow({ keyView, keyTitle, lease, controls, colors, isCompact }: {
  // The repository or shared resource the lease is under.
  keyView: LeaseKeyView;

  // The heading of that repository or shared resource.
  keyTitle: string;

  // The lease to draw.
  lease: LeaseView;

  // What the release buttons do.
  controls: ReleaseControls;

  // The colours to draw with.
  colors: ThemeColors;

  // True on phones and narrow windows.
  isCompact: boolean;
}): ReactElement {
  const { t } = useTranslation(messages);
  const isChosen = (
    controls.chosen !== null &&
    controls.chosen.key === keyView.key &&
    controls.chosen.lease.resource === lease.resource
  );
  const mutedText = { color: colors.foregroundMuted, fontSize: SMALL_FONT_SIZE } as const;
  const details = [
    remainingTextOf(lease, t),
    processTextOf(lease, t),
    (lease.isHolderSessionLive ? t('lease.sessionLive') : ''),
  ].filter((part) => part !== '');

  return (
    <View style={{ gap: 8, paddingVertical: 8, borderTopWidth: 1, borderTopColor: colors.border }}>
      <View style={{ flexDirection: (isCompact ? 'column' : 'row'), gap: 8 }}>
        <View style={{ flex: (isCompact ? undefined : 1), gap: 2 }}>
          <View style={{ flexDirection: 'row', alignItems: 'baseline', gap: 8, flexWrap: 'wrap' }}>
            <Text style={{ color: colors.foreground, fontSize: BASE_FONT_SIZE, fontWeight: '600' }}>
              {lease.resource}
            </Text>
            <Text style={{ color: stateColorOf(lease.state, colors), fontSize: SMALL_FONT_SIZE, fontWeight: '600' }}>
              {stateLabelOf(lease.state, t)}
            </Text>
          </View>
          <Text selectable style={{ color: colors.foreground, fontSize: SMALL_FONT_SIZE }}>
            {t('lease.holder', { holder: holderTextOf(lease, t) })}
          </Text>
          {(
            lease.purpose === '' ?
            null :
            <Text style={mutedText}>{t('lease.purpose', { purpose: lease.purpose })}</Text>
          )}
          {(
            lease.projectRoot === null || keyView.kind !== 'shared' ?
            null :
            <Text selectable style={mutedText}>{t('lease.holderWorksIn', { path: lease.projectRoot })}</Text>
          )}
          <Text style={mutedText}>{details.join(' · ')}</Text>
        </View>
        {(
          isChosen ?
          null :
          <ActionButton
            title={t('lease.release')}
            color={colors.surface2}
            textColor={colors.foreground}
            isDisabled={controls.chosen !== null}
            onPress={() => controls.choose({ key: keyView.key, keyTitle, lease })}
          />
        )}
      </View>
      {(
        isChosen && controls.chosen !== null ?
        <ConfirmRelease chosen={controls.chosen} latest={lease} controls={controls} colors={colors} /> :
        null
      )}
    </View>
  );
}

/** One repository or shared resource: its heading, its leases and the sessions present there. */
function KeySection({ keyView, controls, colors, isCompact }: {
  // The repository or shared resource to draw.
  keyView: LeaseKeyView;

  // What the release buttons do.
  controls: ReleaseControls;

  // The colours to draw with.
  colors: ThemeColors;

  // True on phones and narrow windows.
  isCompact: boolean;
}): ReactElement {
  const { t } = useTranslation(messages);
  const keyTitle = keyTitleOf(keyView, t);
  const presentNames = keyView.presentSessions.map((presence) => {
    const name = presence.name ?? presence.session;
    return (presence.isLive ? name : t('keySection.noLiveRecord', { name }));
  });

  return (
    <View style={{ gap: 4, padding: 12, borderRadius: 8, backgroundColor: colors.surface1 }}>
      <Text style={{ color: colors.foregroundMuted, fontSize: SMALL_FONT_SIZE }}>{keyKindLabelOf(keyView, t)}</Text>
      <Text selectable style={{ color: colors.foreground, fontSize: BASE_FONT_SIZE, fontWeight: '600' }}>
        {keyTitle}
      </Text>
      {(
        presentNames.length === 0 ?
        null :
        <Text style={{ color: colors.foregroundMuted, fontSize: SMALL_FONT_SIZE }}>
          {t('keySection.present', { names: presentNames.join(', ') })}
        </Text>
      )}
      {(
        keyView.leases.length === 0 ?
        <Text style={{ color: colors.foregroundMuted, fontSize: SMALL_FONT_SIZE }}>{t('keySection.noLeases')}</Text> :
        keyView.leases.map((lease) => (
          <LeaseRow
            key={lease.resource}
            keyView={keyView}
            keyTitle={keyTitle}
            lease={lease}
            controls={controls}
            colors={colors}
            isCompact={isCompact}
          />
        ))
      )}
    </View>
  );
}

/** The live agent sessions the agents' own records list. */
function SessionsSection({ sessions, colors }: {
  // The sessions to list.
  sessions: readonly LiveSessionView[];

  // The colours to draw with.
  colors: ThemeColors;
}): ReactElement {
  const { t } = useTranslation(messages);
  const mutedText = { color: colors.foregroundMuted, fontSize: SMALL_FONT_SIZE } as const;

  return (
    <View style={{ gap: 6, padding: 12, borderRadius: 8, backgroundColor: colors.surface1 }}>
      <Text style={{ color: colors.foreground, fontSize: BASE_FONT_SIZE, fontWeight: '600' }}>
        {t('sessions.heading', { sessionCount: sessions.length })}
      </Text>
      {(
        sessions.length === 0 ?
        <Text style={mutedText}>{t('sessions.empty')}</Text> :
        sessions.map((liveSession) => (
          <View key={liveSession.session} style={{ gap: 2 }}>
            <Text selectable style={{ color: colors.foreground, fontSize: SMALL_FONT_SIZE }}>
              {[liveSession.name ?? liveSession.session, liveSession.status]
                .filter((part) => part !== null)
                .join(' · ')}
            </Text>
            {(liveSession.cwd === null ? null : <Text selectable style={mutedText}>{liveSession.cwd}</Text>)}
          </View>
        ))
      )}
    </View>
  );
}

/** The screen: the leases of every repository and shared resource, and the live sessions. */
export function LeasesScreen({ theme, layout }: PluginScreenProps): ReactElement {
  const { t } = useTranslation(messages);
  const colors = theme.colors;
  const readOverview = useRpc(sessionLeasesOverview);
  const releaseLease = useRpc(sessionLeasesRelease);
  const overview = useQuery({
    queryKey: OVERVIEW_QUERY_KEY,
    queryFn: () => readOverview({}),
    refetchInterval: REFRESH_INTERVAL_MS,
  });
  const [chosen, setChosen] = useState<ChosenLease | null>(null);
  const [reason, setReason] = useState('');
  const [notice, setNotice] = useState<ReleaseNotice | null>(null);

  const release = useMutation({
    mutationFn: (choice: ChosenLease) => releaseLease({
      key: choice.key,
      resource: choice.lease.resource,
      holder: choice.lease.holder,
      acquiredAt: choice.lease.acquiredAt,
      reason,
    }),
    onSuccess: (result, choice) => {
      setNotice({
        message: releaseMessageOf(choice.lease, choice.keyTitle, result, t),
        isReleased: (result.outcome === 'released'),
      });
      setChosen(null);
      setReason('');
      void overview.refetch();
    },
    onError: (error, choice) => {
      setNotice({
        message: t('result.requestFailed', { resource: choice.lease.resource, error: errorTextOf(error) }),
        isReleased: false,
      });
    },
  });

  // A chosen lease that left the list (given back or expired and taken away) has nothing left to confirm.
  const chosenLatest = (chosen === null ? null : leaseAt(overview.data, chosen.key, chosen.lease.resource));
  useEffect(() => {
    if (chosen === null || overview.data === undefined || chosenLatest !== null || release.isPending) {
      return;
    }

    setNotice({
      message: t('result.noLongerListed', { resource: chosen.lease.resource, keyTitle: chosen.keyTitle }),
      isReleased: false,
    });
    setChosen(null);
    setReason('');
  }, [chosen, chosenLatest, overview.data, release.isPending, t]);

  const controls = useMemo<ReleaseControls>(() => ({
    chosen,
    reason,
    isPending: release.isPending,
    choose: (chosenLease) => {
      setChosen(chosenLease);
      setReason('');
      setNotice(null);
    },
    setReason,
    confirm: () => {
      if (chosen !== null) {
        release.mutate(chosen);
      }
    },
    cancel: () => {
      setChosen(null);
      setReason('');
    },
  }), [chosen, reason, release]);

  const snapshot = overview.data;
  const padding = (layout.compact ? 12 : 24);
  const mutedText = { color: colors.foregroundMuted, fontSize: SMALL_FONT_SIZE } as const;
  const updatedText = (snapshot === undefined ? '' : clockTextOf(snapshot.generatedAt));

  return (
    <ScrollView style={{ flex: 1, backgroundColor: colors.surface0 }} contentContainerStyle={{ padding, gap: 12 }}>
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 12, flexWrap: 'wrap' }}>
        <Text style={{ flexShrink: 1, color: colors.foregroundMuted, fontSize: SMALL_FONT_SIZE }}>
          {(
            updatedText === '' ?
            t('screen.notReadYet') :
            t('screen.updated', { time: updatedText, seconds: REFRESH_INTERVAL_MS / 1000 })
          )}
        </Text>
        <ActionButton
          title={(overview.isFetching ? t('screen.refreshing') : t('screen.refresh'))}
          color={colors.surface2}
          textColor={colors.foreground}
          isDisabled={overview.isFetching}
          onPress={() => {
            void overview.refetch();
          }}
        />
      </View>

      {(
        notice === null ?
        null :
        <Text
          selectable
          style={{
            color: (notice.isReleased ? colors.statusSuccess : colors.statusWarning),
            fontSize: SMALL_FONT_SIZE,
          }}
        >
          {notice.message}
        </Text>
      )}

      {(
        overview.isError ?
        <Text selectable style={{ color: colors.statusDanger, fontSize: SMALL_FONT_SIZE }}>
          {t('screen.readFailed', { error: errorTextOf(overview.error) })}
        </Text> :
        null
      )}

      {(snapshot === undefined && !overview.isError ? <Text style={mutedText}>{t('screen.loading')}</Text> : null)}

      {(
        snapshot !== undefined && snapshot.keys.length === 0 ?
        <Text style={mutedText}>{t('screen.empty')}</Text> :
        null
      )}

      {(snapshot?.keys ?? []).map((keyView) => (
        <KeySection
          key={keyView.key}
          keyView={keyView}
          controls={controls}
          colors={colors}
          isCompact={layout.compact}
        />
      ))}

      {(snapshot === undefined ? null : <SessionsSection sessions={snapshot.sessions} colors={colors} />)}

      {(
        snapshot === undefined ?
        null :
        <Text selectable style={mutedText}>
          {(
            snapshot.idleKeyCount === 0 ?
            t('screen.stateRoot', { path: snapshot.stateRoot }) :
            t('screen.stateRootWithIdleKeys', { path: snapshot.stateRoot, count: snapshot.idleKeyCount })
          )}
        </Text>
      )}
    </ScrollView>
  );
}
