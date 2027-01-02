// The cards that offer provider updates. The app draws its own update as a card
// above the sidebar footer, but offers plugins no such card, so these repeat its
// look: a title with a close button, a description, and the action below.

import { type PluginClientContext, type PluginSidebarItemProps, useTranslation } from '@getpaseo/plugin/client';
import { ExternalLink, Icon, useToast } from '@getpaseo/plugin/client/ui';
import type { ReactElement } from 'react';
import { Pressable, Text, View } from 'react-native';

import { type ProviderUpdateView, providerUpdateDismiss, providerUpdateStart } from '../shared/contracts';
import { messages } from './translations';
import type { UsageTheme } from './usage-line';

/** The text and icon sizes of the app's own card. */
const TITLE_FONT_SIZE = 14;
const BODY_FONT_SIZE = 12;
const ICON_SIZE = 14;

/** Longer failures are cut, so that one card cannot fill the sidebar. */
const MAX_BODY_LINES = 4;

/** The title of each state, as a message key. */
const TITLE_KEYS = {
  available: 'updates.available',
  updating: 'updates.updating',
  succeeded: 'updates.succeeded',
  failed: 'updates.failed',
} as const;

/** One provider's card. */
function UpdateCard({ theme, isCompact, update, onUpdate, onDismiss }: {
  // The colours to draw with.
  theme: UsageTheme;

  // Whether the buttons need the height of a touch target.
  isCompact: boolean;

  // The update to offer.
  update: ProviderUpdateView;

  // Starts the update, or starts it again after a failure.
  onUpdate: () => void;

  // Closes the card.
  onDismiss: () => void;
}): ReactElement {
  const { t } = useTranslation(messages);
  const isUpdating = update.phase === 'updating';
  const hasFailed = update.phase === 'failed';
  const hasAction = update.canUpdate && update.phase !== 'succeeded';
  const isManual = !update.canUpdate && update.phase === 'available';
  const body = (hasFailed ? update.error : null) ?? update.release ?? t('updates.newVersion');

  let actionLabel = t('updates.update');
  if (isUpdating) {
    actionLabel = t('updates.updatingAction');
  } else if (hasFailed) {
    actionLabel = t('updates.retry');
  }

  return (
    <View
      accessibilityRole='alert'
      style={{
        alignSelf: 'stretch',
        gap: 8,
        padding: 12,
        borderRadius: 8,
        borderWidth: 1,
        borderColor: (hasFailed ? theme.colors.statusDanger : theme.colors.border),
      }}
    >
      <View style={{ flexDirection: 'row', alignItems: 'flex-start', gap: 8 }}>
        <View style={{ flex: 1, flexDirection: 'row', alignItems: 'center', gap: 8 }}>
          <Icon
            name={(update.phase === 'succeeded' ? 'Check' : 'Gift')}
            size={ICON_SIZE}
            color={theme.colors.foregroundMuted}
          />
          <Text numberOfLines={2} style={{ flexShrink: 1, color: theme.colors.foreground, fontSize: TITLE_FONT_SIZE }}>
            {t(TITLE_KEYS[update.phase], { provider: update.label })}
          </Text>
        </View>
        {(
          isUpdating ?
          null :
          (
            <Pressable
              accessibilityRole='button'
              accessibilityLabel={t('updates.dismiss')}
              hitSlop={(isCompact ? 14 : 8)}
              onPress={onDismiss}
            >
              <Icon name='X' size={ICON_SIZE} color={theme.colors.foregroundMuted} />
            </Pressable>
          )
        )}
      </View>
      <Text numberOfLines={MAX_BODY_LINES} style={{ color: theme.colors.foregroundMuted, fontSize: BODY_FONT_SIZE }}>
        {body}
      </Text>
      {(
        isManual ?
        (
          <Text style={{ color: theme.colors.foregroundMuted, fontSize: BODY_FONT_SIZE }}>
            {t('updates.manual')}
          </Text>
        ) :
        null
      )}
      {(
        isManual && update.updateUrl !== null ?
        (
          <ExternalLink href={update.updateUrl}>
            <Text style={{ color: theme.colors.foreground, fontSize: BODY_FONT_SIZE }}>
              {t('updates.instructions')}
            </Text>
          </ExternalLink>
        ) :
        null
      )}
      {(
        hasAction ?
        (
          <Pressable
            accessibilityRole='button'
            disabled={isUpdating}
            onPress={onUpdate}
            style={({ pressed }) => ({
              minHeight: (isCompact ? 44 : 32),
              alignItems: 'center',
              justifyContent: 'center',
              borderRadius: 6,
              backgroundColor: theme.colors.foreground,
              opacity: (isUpdating ? 0.5 : (pressed ? 0.8 : 1)),
            })}
          >
            <Text style={{ color: theme.colors.surface0, fontSize: BODY_FONT_SIZE, fontWeight: '500' }}>
              {actionLabel}
            </Text>
          </Pressable>
        ) :
        null
      )}
    </View>
  );
}

/** Makes the sidebar item that draws a card for each offered update, and nothing while there is none. */
export function updateCardsOf(
  client: PluginClientContext,
  useUpdates: () => readonly ProviderUpdateView[],
): (props: PluginSidebarItemProps) => ReactElement | null {
  return function ProviderUpdateCards({ theme, layout }: PluginSidebarItemProps): ReactElement | null {
    const toast = useToast();
    const updates = useUpdates();
    if (updates.length === 0) {
      return null;
    }

    const reportFailure = (error: unknown): void => {
      toast.error((error instanceof Error ? error.message : String(error)));
    };
    const start = async (provider: string): Promise<void> => {
      const { reason } = await client.rpc(providerUpdateStart, { provider });
      if (reason !== null) {
        toast.error(reason);
      }
    };

    return (
      <View style={{ alignSelf: 'stretch', gap: 8 }}>
        {updates.map((update) => (
          <UpdateCard
            key={update.provider}
            theme={theme}
            isCompact={layout.compact}
            update={update}
            onUpdate={() => void start(update.provider).catch(reportFailure)}
            onDismiss={() => {
              const { provider, release } = update;
              void client.rpc(providerUpdateDismiss, { provider, release }).catch(reportFailure);
            }}
          />
        ))}
      </View>
    );
  };
}
