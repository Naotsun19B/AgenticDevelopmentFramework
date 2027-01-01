import { useEffect, useState } from 'react';
import { AppState, Platform } from 'react-native';

/** Defer nonessential Android queries until the foreground transition has settled. */
export function useForeground(delay = 0): boolean {
  const [isReady, setReady] = useState(Platform.OS !== 'android');
  useEffect(() => {
    if (Platform.OS !== 'android') {
      return;
    }

    let timer: ReturnType<typeof setTimeout>;
    const update = (state: string): void => {
      clearTimeout(timer);
      if (state === 'active') {
        timer = setTimeout(() => setReady(true), delay);
      } else {
        setReady(false);
      }
    };
    const listener = AppState.addEventListener('change', update);
    update(AppState.currentState);
    return () => {
      clearTimeout(timer);
      listener.remove();
    };
  }, [delay]);
  return isReady;
}
