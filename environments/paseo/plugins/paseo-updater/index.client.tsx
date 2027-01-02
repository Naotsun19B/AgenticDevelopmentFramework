import {
  type PluginClientContext,
  type PluginPopoverProps,
  type PluginSidebarItemProps,
  useTranslation,
} from '@getpaseo/plugin/client';
import { type ReactElement, useSyncExternalStore } from 'react';
import { Pressable, Text, View } from 'react-native';

import { messages, type Translate } from './client/translations';
import { interceptUpdateNotice } from './client/update-notice';
import { createUpdateStore, type UpdateSnapshot, type UpdateStore } from './client/update-store';
import { registerMeter } from './client/vendored-modules/sidebar-meters/register';
import { cancelUpdate, readUpdate, startUpdate, type UpdateStatus } from './shared/contracts';

const ITEM_ID = 'paseo-updater';
const POPOVER_WIDTH = 320;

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
    const isNotSetUp = snapshot.failure.includes('PASEO_UPDATER_NOT_SET_UP');
    return {
      label: (isSwitching ? t('switching') : t('startFailed')),
      detail: (isSwitching ? t('cannotCancel') : (isNotSetUp ? t('notSetUp') : snapshot.failure)),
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
          {state !== null && state.phase !== 'switching' && button(
            t((isCancellable ? 'cancel' : 'dismiss')),
            () => { void store.cancel(); },
          )}
        </View>
      </View>
    );
  }

  return function UpdateRow({ theme, layout, openPopover }: PluginSidebarItemProps): ReactElement | null {
    const { t } = useTranslation(messages);
    const snapshot = useSyncExternalStore(store.subscribe, store.getSnapshot);
    const state = snapshot.status?.state ?? null;
    if (state === null && snapshot.failure === null && !snapshot.isBusy) {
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
  };
}

/** Takes over the notice in the desktop app, and shows the update's progress in every app. */
export default function contribute(client: PluginClientContext): () => void {
  const store = createUpdateStore({
    read: () => client.rpc(readUpdate, {}),
    start: (version) => client.rpc(startUpdate, { version }),
    cancel: () => client.rpc(cancelUpdate, {}),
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
