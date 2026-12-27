import { Alert, AppState, Platform } from 'react-native';

import { type Change, monitor } from './client/vendored-modules/android-downloads/monitor';
import { type Candidate, files, save } from './client/vendored-modules/android-downloads/storage';

interface Observer {
  addListener(name: 'change', onChange: (event: Change) => void): { remove(): void };
  start(): void;
  stop(): void;
}

interface Runtime {
  // Paseo can load the same contribution from multiple connected hosts.
  adfAndroidDownloads?: { count: number; dispose(): void };

  // Expo already runs in the client process.
  expo?: { modules?: { FileSystem?: {
    cacheDirectory: string;
    FileSystemWatcher?: new (uri: string, options: { debounce: number }) => Observer;
  } } };
}

const RUNTIME = globalThis as typeof globalThis & Runtime;

function report(error: unknown): void {
  Alert.alert('Android Downloads', (error instanceof Error ? error.message : String(error)));
}

/** Serialize confirmations so a second download cannot dismiss the first one. */
async function offer(file: Candidate, folder: string): Promise<void> {
  const message = [file.name, file.size.toLocaleString() + ' B', decodeURIComponent(folder)].join('\n');
  const shouldSave = await new Promise<boolean>((resolve) => {
    Alert.alert('このファイルを保存しますか？', message, [
      { text: 'キャンセル', style: 'cancel', onPress: () => resolve(false) },
      { text: '保存', onPress: () => resolve(true) },
    ], { cancelable: true, onDismiss: () => resolve(false) });
  });

  if (shouldSave) {
    await save(file, folder);
    await new Promise<void>((resolve) => {
      Alert.alert('保存しました', file.name, [{ text: 'OK', onPress: () => resolve() }]);
    });
  }
}

function start(): () => void {
  const native = RUNTIME.expo?.modules?.FileSystem;
  if (!native?.cacheDirectory) {
    throw new Error('この Android 版では Expo FileSystem を利用できません。');
  }

  const root = native.cacheDirectory;
  const queue = monitor(root, () => AppState.currentState === 'active', offer, report);
  let observer: Observer | undefined;
  let listener: { remove(): void } | undefined;
  let known: Set<string> | undefined;
  try {
    if (!native.FileSystemWatcher) {
      throw new Error('FileSystemWatcher unavailable');
    }

    observer = new native.FileSystemWatcher(root, { debounce: 300 });
    listener = observer.addListener('change', queue.change);
    observer.start();
  } catch {
    listener?.remove();
    observer?.stop();
    observer = undefined;
    listener = undefined;
    // Older Expo versions can still detect files when returning from Android's share sheet.
    known = new Set(files());
  }

  const state = AppState.addEventListener('change', (next) => {
    if (known && next === 'active') {
      try {
        const current = new Set(files());
        for (const path of current) {
          if (!known.has(path)) {
            queue.change({ type: 'created', path, isDirectory: false });
          }
        }
        known = current;
      } catch (error) {
        report(error);
      }
    }
    queue.schedule();
  });
  return () => {
    queue.stop();
    state.remove();
    listener?.remove();
    observer?.stop();
  };
}

/** Observe once per Android process, independent of the settings panel's lifetime. */
export default function contribute(): () => void {
  if (Platform.OS !== 'android') {
    return () => {};
  }

  const shared = RUNTIME.adfAndroidDownloads ??= { count: 0, dispose: start() };
  shared.count++;
  return () => {
    if (--shared.count === 0) {
      shared.dispose();
      delete RUNTIME.adfAndroidDownloads;
    }
  };
}
