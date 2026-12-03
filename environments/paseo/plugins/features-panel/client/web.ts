// Web-only pieces of the panel. The desktop app renders React Native through
// react-native-web, which passes a View's click and pointer handlers through to
// its div (onClick, onPointerUp and the like, but not the capture-phase
// onClickCapture); native platforms get nothing from here.

import { Platform, type ViewProps } from 'react-native';

/** How long a click handler waits, so the clicked element acts first. */
const CLICK_HANDLER_DELAY_MS = 300;

/**
 * Props that run `handler` once after a click inside a View, on the web only.
 * The click bubbles up from the element inside, which acts on it first; the
 * handler still waits a moment so a link has opened before the handler tears the
 * View down. Both the pointer release and the click are listened to, in case the
 * element inside stops one of them; whichever comes first schedules the handler.
 * On native this is empty and the View behaves as before.
 */
export function clickProps(handler: () => void): ViewProps {
  if (Platform.OS !== 'web') {
    return {};
  }

  let timer: ReturnType<typeof setTimeout> | undefined;
  const schedule = (): void => {
    if (timer === undefined) {
      timer = setTimeout(handler, CLICK_HANDLER_DELAY_MS);
    }
  };
  const props = { onClick: schedule, onPointerUp: schedule };
  return props as ViewProps;
}
