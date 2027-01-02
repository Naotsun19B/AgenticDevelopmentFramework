import {
  type PluginClientContext,
  type PluginPopoverProps,
  type PluginSidebarItemProps,
  openExternalUrl,
  useTranslation,
} from '@getpaseo/plugin/client';
import { Icon } from '@getpaseo/plugin/client/ui';
import { type ReactElement, useSyncExternalStore } from 'react';
import { Pressable, Text, View } from 'react-native';

import { messages, type Translate } from './client/translations';
import { interceptUpdateNotice } from './client/update-notice';
import { createUpdateStore, offerToShow, type UpdateSnapshot, type UpdateStore } from './client/update-store';
import { registerMeter } from './client/vendored-modules/sidebar-meters/register';
import {
  cancelUpdate,
  chooseProvider,
  dismissOffer,
  readUpdate,
  startUpdate,
  type UpdateStatus,
} from './shared/contracts';

const ITEM_ID = 'paseo-updater';
const POPOVER_WIDTH = 320;
const RELEASE_PAGE = 'https://github.com/getpaseo/paseo/releases/tag/v';

/** The part of the desktop app's own bridge that names the computer the app runs on. */
interface DesktopWindow {
  paseoDesktop?: { deviceName?: string | null };
}

/** Whether the daemon updates the very installation this app runs from. */
function isOwnComputer(status: UpdateStatus): boolean {
  const deviceName = (globalThis as unknown as DesktopWindow).paseoDesktop?.deviceName;
  return typeof deviceName === 'string' && deviceName.toLowerCase() === status.deviceName.toLowerCase();
}

/** The label and the explanation of what the update is doing. */
function describe(t: Translate, snapshot: UpdateSnapshot): { label: string; detail: string } {
  const state = snapshot.status?.state ?? null;
  if (snapshot.failure !== null) {
    const isSwitching = snapshot.failure.includes('PASEO_UPDATER_SWITCHING');
    if (isSwitching) {
      return { label: t('switching'), detail: t('cannotCancel') };
    }

    const isNotSetUp = snapshot.failure.includes('PASEO_UPDATER_NOT_SET_UP');
    const hasNoProvider = snapshot.failure.includes('PASEO_UPDATER_NO_PROVIDER');
    return {
      label: t('startFailed'),
      detail: (isNotSetUp ? t('notSetUp') : (hasNoProvider ? t('noProvider') : snapshot.failure)),
    };
  }

  if (state === null) {
    return { label: t('starting'), detail: '' };
  }

  if (snapshot.status?.isStalled) {
    return { label: t('stalled'), detail: t('stalledDetail') };
  }

  return { label: t(state.phase), detail: t(`${state.phase}Detail`) };
}

/** The row and its popover, bound to one host's store. */
function createUpdateRow(store: UpdateStore): (props: PluginSidebarItemProps) => ReactElement | null {
  function UpdatePopover({ theme, host, navigation, layout, close }: PluginPopoverProps): ReactElement {
    const { t } = useTranslation(messages);
    const snapshot = useSyncExternalStore(store.subscribe, store.getSnapshot);
    const { colors } = theme;
    const state = snapshot.status?.state ?? null;
    const { label, detail } = describe(t, snapshot);
    const agentId = state?.agentId ?? null;
    const isCancellable = state !== null && (state.phase === 'preparing' || state.phase === 'waiting');

    function button(text: string, action: () => void): ReactElement {
      return (
        <Pressable
          key={text}
          accessibilityRole='button'
          disabled={snapshot.isBusy}
          onPress={action}
          style={{
            borderColor: colors.border,
            borderWidth: 1,
            borderRadius: 8,
            paddingHorizontal: 10,
            paddingVertical: (layout.compact ? 10 : 6),
          }}
        >
          <Text style={{ color: colors.foreground, fontSize: 13 }}>{text}</Text>
        </Pressable>
      );
    }

    return (
      <View
        style={{
          width: (layout.compact ? undefined : POPOVER_WIDTH),
          padding: 12,
          gap: 8,
          backgroundColor: colors.surface0,
        }}
      >
        <Text style={{ color: colors.foreground, fontSize: 14, fontWeight: '600' }}>
          {(state === null ? t('title') : `Paseo v${state.version}`)}
        </Text>
        <Text style={{ color: colors.accent, fontSize: 13 }}>{label}</Text>
        {detail !== '' && <Text style={{ color: colors.foregroundMuted, fontSize: 13 }}>{detail}</Text>}
        {!!state?.message && <Text style={{ color: colors.foreground, fontSize: 13 }}>{state.message}</Text>}
        <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
          {agentId !== null && navigation !== undefined && button(t('openChat'), () => {
            navigation.openAgent({ agentId, serverId: host.id });
            close();
          })}
          {(state !== null || snapshot.failure !== null) && state?.phase !== 'switching' && button(
            t((isCancellable ? 'cancel' : 'dismiss')),
            () => { void store.cancel(); },
          )}
        </View>
      </View>
    );
  }

  /** The choice of the AI that prepares the update. */
  function ProviderPopover({ theme, layout, close }: PluginPopoverProps): ReactElement {
    const { t } = useTranslation(messages);
    const { status } = useSyncExternalStore(store.subscribe, store.getSnapshot);
    const { colors } = theme;
    return (
      <View
        style={{ width: (layout.compact ? undefined : POPOVER_WIDTH), padding: 12, backgroundColor: colors.surface0 }}
      >
        <Text style={{ color: colors.foreground, fontSize: 14, fontWeight: '600' }}>{t('providerTitle')}</Text>
        <Text style={{ color: colors.foregroundMuted, fontSize: 12, marginTop: 4, marginBottom: 8 }}>
          {t('providerDetail')}
        </Text>
        {(status?.providers ?? []).map(({ id, label }) => {
          const isChosen = id === status?.provider;
          return (
            <Pressable
              key={id}
              testID={`paseo-updater-provider-${id}`}
              accessibilityRole='radio'
              accessibilityState={{ checked: isChosen }}
              onPress={() => {
                void store.choose(id);
                close();
              }}
              style={({ pressed }) => ({
                flexDirection: 'row',
                alignItems: 'center',
                gap: 8,
                minHeight: (layout.compact ? 44 : 32),
                paddingHorizontal: 8,
                borderRadius: 6,
                backgroundColor: (pressed ? colors.surface2 : 'transparent'),
              })}
            >
              <Text style={{ flex: 1, color: colors.foreground, fontSize: 13 }}>{label}</Text>
              {isChosen && <Icon name='Check' size={14} color={colors.accent} />}
            </Pressable>
          );
        })}
      </View>
    );
  }

  /** The notice of a new version. Its sizes and colors are those of Paseo's own update notice. */
  function UpdateOffer(
    { version, theme, layout, openPopover }: { version: string } & PluginSidebarItemProps,
  ): ReactElement {
    const { t } = useTranslation(messages);
    const { status } = useSyncExternalStore(store.subscribe, store.getSnapshot);
    const { colors } = theme;
    const smallSize = theme.fontSize?.sm ?? 12;
    const provider = status?.providers.find(({ id }) => id === status.provider);

    function button(name: string, text: string, action: () => void, isPrimary = false): ReactElement {
      return (
        <Pressable
          testID={`paseo-updater-offer-${name}`}
          accessibilityRole='button'
          onPress={action}
          style={({ pressed }) => ({
            flex: 1,
            alignItems: 'center',
            justifyContent: 'center',
            paddingHorizontal: 12,
            paddingVertical: (layout.compact ? 12 : 8),
            borderRadius: 6,
            borderWidth: 1,
            borderColor: (isPrimary ? colors.foreground : colors.border),
            backgroundColor: (isPrimary ? colors.foreground : 'transparent'),
            opacity: (pressed ? 0.8 : 1),
          })}
        >
          <Text
            numberOfLines={1}
            style={{ fontSize: smallSize, fontWeight: '500', color: (isPrimary ? colors.surface0 : colors.foreground) }}
          >
            {text}
          </Text>
        </Pressable>
      );
    }

    return (
      <View
        testID='paseo-updater-offer'
        accessibilityRole='alert'
        style={{
          alignSelf: 'stretch',
          gap: 8,
          paddingVertical: 12,
          paddingHorizontal: 8,
          borderTopWidth: 1,
          borderTopColor: colors.border,
        }}
      >
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
          <Icon name='Gift' size={14} color={colors.foregroundMuted} />
          <Text numberOfLines={2} style={{ flex: 1, fontSize: theme.fontSize?.base ?? 14, color: colors.foreground }}>
            {t('offerTitle')}
          </Text>
          <Pressable
            testID='paseo-updater-offer-dismiss'
            accessibilityRole='button'
            accessibilityLabel={t('offerDismiss')}
            hitSlop={8}
            onPress={() => { void store.dismiss(version); }}
          >
            <Icon name='X' size={14} color={colors.foregroundMuted} />
          </Pressable>
        </View>
        <Text style={{ fontSize: smallSize, color: colors.foregroundMuted }}>{t('offerReady', { version })}</Text>
        <Text style={{ fontSize: smallSize, color: colors.foregroundMuted }}>{t('offerDetail')}</Text>
        {provider !== undefined && (
          <Pressable
            testID='paseo-updater-offer-provider'
            accessibilityRole='button'
            hitSlop={4}
            onPress={() => openPopover(ProviderPopover)}
            style={{ flexDirection: 'row', alignItems: 'center', alignSelf: 'flex-start', gap: 4 }}
          >
            <Text style={{ fontSize: smallSize, color: colors.foreground }}>
              {t('offerProvider', { provider: provider.label })}
            </Text>
            <Icon name='ChevronDown' size={12} color={colors.foregroundMuted} />
          </Pressable>
        )}
        <View style={{ flexDirection: 'row', gap: 8, marginTop: 8 }}>
          {button('notes', t('offerNotes'), () => {
            openExternalUrl(RELEASE_PAGE + version).catch((error: unknown) => {
              console.error('[paseo-updater] The release notes did not open.', error);
            });
          })}
          {button('start', t('offerStart'), () => { void store.start(version); }, true)}
        </View>
      </View>
    );
  }

  function UpdateProgress({ theme, layout, openPopover }: PluginSidebarItemProps): ReactElement | null {
    const { t } = useTranslation(messages);
    const snapshot = useSyncExternalStore(store.subscribe, store.getSnapshot);
    const state = snapshot.status?.state ?? null;
    if (state === null && snapshot.failure === null && !snapshot.isStarting) {
      return null;
    }

    const { colors } = theme;
    const { label } = describe(t, snapshot);
    const isProblem = snapshot.failure !== null || snapshot.status?.isStalled === true || state?.phase === 'failed';
    return (
      <Pressable
        testID='paseo-updater-row'
        accessibilityRole='button'
        accessibilityLabel={t('sidebar', { version: state?.version ?? '', phase: label })}
        onPress={() => openPopover(UpdatePopover)}
        style={({ pressed }) => ({
          alignSelf: 'stretch',
          minHeight: (layout.compact ? 44 : 32),
          paddingHorizontal: 10,
          borderRadius: 8,
          flexDirection: 'row',
          alignItems: 'center',
          gap: 7,
          backgroundColor: (pressed ? colors.surface2 : 'transparent'),
        })}
      >
        <Text style={{ fontSize: 12, color: colors.foreground }}>
          {(state === null ? t('title') : `Paseo v${state.version}`)}
        </Text>
        <Text
          numberOfLines={1}
          style={{ flex: 1, fontSize: 12, color: (isProblem ? colors.statusDanger : colors.accent) }}
        >
          {label}
        </Text>
      </Pressable>
    );
  }

  return function UpdateRow(props: PluginSidebarItemProps): ReactElement | null {
    const offer = offerToShow(useSyncExternalStore(store.subscribe, store.getSnapshot));
    return (offer === null ? <UpdateProgress {...props} /> : <UpdateOffer version={offer} {...props} />);
  };
}

/**
 * Offers new versions and shows the progress of an update in every app. In the desktop app, Paseo's
 * own notice starts the same checked update.
 */
export default function contribute(client: PluginClientContext): () => void {
  const store = createUpdateStore({
    read: () => client.rpc(readUpdate, {}),
    start: (version) => client.rpc(startUpdate, { version }),
    cancel: () => client.rpc(cancelUpdate, {}),
    dismiss: (version) => client.rpc(dismissOffer, { version }),
    choose: (provider) => client.rpc(chooseProvider, { provider }),
  });
  const removeRow = registerMeter(client, {
    id: ITEM_ID,
    title: messages.message('title'),
    Component: createUpdateRow(store),
  });

  // Phones have no window to listen on, and no update notice either.
  const isDesktopApp = (globalThis as unknown as DesktopWindow).paseoDesktop !== undefined;
  const removeInterceptor = (
    isDesktopApp ?
    interceptUpdateNotice(
      window,
      () => {
        const { status } = store.getSnapshot();
        return status !== null && status.isAvailable && isOwnComputer(status);
      },
      (version) => { void store.start(version); },
    ) :
    () => {}
  );

  return () => {
    removeInterceptor();
    void removeRow();
    store.stop();
  };
}
