interface Directory {
  listAsRecords(): { uri: string; isDirectory: boolean }[];
}

interface NativeModules {
  // Expo's native stream copy supports Android document trees.
  readonly FileSystem: {
    readonly cacheDirectory: string;
    readonly FileSystemDirectory: new (uri: string) => Directory;
    readonly FileSystemFile: new (uri: string) => {
      copy(target: Directory, options: { overwrite: false }): Promise<void>;
    };
  };

  // The legacy picker returns a persisted Android tree grant.
  readonly ExponentFileSystem: {
    readonly documentDirectory: string;
    requestDirectoryPermissionsAsync(initial: string | null): Promise<{ granted: boolean; directoryUri?: string }>;
    getInfoAsync(uri: string, options: object): Promise<{
      exists: boolean; isDirectory?: boolean; modificationTime?: number; size?: number;
    }>;
    readAsStringAsync(uri: string, options: object): Promise<string>;
    writeAsStringAsync(uri: string, text: string, options: object): Promise<void>;
  };
}

/** Resolve the existing Android runtime without bundling a second copy of Expo. */
function nativeModules(): NativeModules {
  const host = globalThis as typeof globalThis & { expo?: { modules?: Partial<NativeModules> } };
  const modules = host.expo?.modules;
  if (!modules?.FileSystem?.FileSystemDirectory || !modules.FileSystem.FileSystemFile) {
    throw new Error('この Android 版では Expo FileSystem を利用できません。');
  }

  if (!modules.ExponentFileSystem?.requestDirectoryPermissionsAsync) {
    throw new Error('この Android 版ではフォルダー選択 API を利用できません。');
  }

  return modules as NativeModules;
}

/** Keep the chosen folder on this device only. */
export async function loadFolder(): Promise<string> {
  const legacy = nativeModules().ExponentFileSystem;
  const path = legacy.documentDirectory + 'adf-android-downloads-folder.txt';
  if (!(await legacy.getInfoAsync(path, {})).exists) {
    return '';
  }

  const uri = await legacy.readAsStringAsync(path, {});
  return (uri.startsWith('content://') ? uri : '');
}

/** Cancelling the picker leaves the previous destination intact. */
export async function pickFolder(current: string): Promise<string> {
  const legacy = nativeModules().ExponentFileSystem;
  const result = await legacy.requestDirectoryPermissionsAsync(current || null);
  if (!result.granted || !result.directoryUri?.startsWith('content://')) {
    return current;
  }

  const path = legacy.documentDirectory + 'adf-android-downloads-folder.txt';
  await legacy.writeAsStringAsync(path, result.directoryUri, {});
  return result.directoryUri;
}

/** Apply the same path boundary to notifications and manual exports. */
export function isCandidate(root: string, uri: string): boolean {
  if (!uri.startsWith(root)) {
    return false;
  }

  const name = decodeURIComponent(uri.slice(root.length));
  return !!name && !name.startsWith('.') && !/[\\/]/.test(name) && !/\.(tmp|part|crdownload)$/i.test(name);
}

/** Only offer direct children of the local cache. Do not traverse app-managed directories. */
export function files(): string[] {
  const native = nativeModules().FileSystem;
  const root = native.cacheDirectory;
  return new native.FileSystemDirectory(root).listAsRecords().flatMap(({ uri, isDirectory }) => {
    return (!isDirectory && isCandidate(root, uri) ? [uri] : []);
  });
}

/** Snapshot shown to the user before exporting a file. */
export interface Candidate {
  /** Original cache URI. */
  readonly uri: string;

  /** Display name without the parent directory. */
  readonly name: string;

  /** Size in bytes. */
  readonly size: number;

  /** Android modification timestamp in seconds. */
  readonly modified: number;
}

/** Ignore files evicted between listing and inspection. */
export async function inspect(uri: string): Promise<Candidate | undefined> {
  const info = await nativeModules().ExponentFileSystem.getInfoAsync(uri, {});
  if (!info.exists || info.isDirectory || info.size === undefined || info.modificationTime === undefined) {
    return undefined;
  }

  const name = decodeURIComponent(uri.slice(uri.lastIndexOf('/') + 1));
  return { uri, name, size: info.size, modified: info.modificationTime };
}

/** Reject stale selections and let the native provider refuse duplicate names. */
export async function save(file: Candidate, folder: string): Promise<void> {
  if (!folder.startsWith('content://') || !files().includes(file.uri)) {
    throw new Error('保存先とファイルを選び直してください。');
  }

  const check = async (): Promise<void> => {
    const current = await inspect(file.uri);
    if (!current || current.modified !== file.modified || current.size !== file.size) {
      throw new Error('ファイルが変更されました。受信完了後に一覧を更新してください。');
    }
  };
  await check();
  if (Date.now() - file.modified * 1000 < 2500) {
    throw new Error('受信完了後にもう一度お試しください。');
  }

  const native = nativeModules().FileSystem;
  const directory = new native.FileSystemDirectory(folder);
  await new native.FileSystemFile(file.uri).copy(directory, { overwrite: false });
  await check();
}
