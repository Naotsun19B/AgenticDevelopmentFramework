// The Folders panel: the workspace's own folder and its added folders in one
// tree, as VS Code's Explorer shows a multi-root workspace. Folders expand in
// place; pressing a file opens it in Paseo's own file tab. Entries are coloured
// and marked by their Git state. A right click on an entry opens the menu of Paseo's
// own Files panel, whose New file, New folder and Rename take a name in the tree.

import {
  type PluginWorkspacePanelProps,
  useRpc,
  useSubscription,
  useTabState,
  useTranslation,
  useWorkspace,
  useWorkspaceLayout,
} from '@getpaseo/plugin/client';
import { Icon, ScrollView, TextInput } from '@getpaseo/plugin/client/ui';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { type ReactElement, useMemo, useState, useSyncExternalStore } from 'react';
import { Pressable, Text, View } from 'react-native';
import { z } from 'zod';

import { useForeground } from './vendored-modules/use-foreground';

import {
  folderBrowse,
  type FolderEntry,
  foldersSettingsWatch,
  listFolders,
  rootAdd,
  rootMove,
  rootRemove,
  type RootsView,
  rootsWatch,
  type RootView,
} from '../shared/contracts';
import { DEFAULT_FOLDERS_SETTINGS, type FoldersSettings } from '../shared/vendored-modules/folders-settings/settings';
import { EntryIcon, IGNORED_OPACITY, nameColorOf } from './entry-icon';
import { type MenuAnchor, type MenuTarget, menuTriggerProps, useEntryMenu } from './entry-menu';
import { type EntryEditingHandle, NameInputRow, useEntryEditing } from './entry-name-input';
import { createFolderReader, folderRefreshInterval } from './folder-reader';
import { type Translate, messages } from './translations';
import { openFileTab } from './vendored-modules/file-tab/open-file-tab';
import { canPickFolderNatively, FolderDialogError, pickFolderNatively } from './web';

/** The app's theme, as the host hands it to a panel. */
type PanelTheme = PluginWorkspacePanelProps['theme'];

/** What the tab remembers across reloads: which folders are open and which roots are folded. */
const TAB_STATE_SCHEMA = z.object({
  expanded: z.array(z.string()),
  collapsedRoots: z.array(z.string()),
});

/** The tab's remembered state. */
type TabState = z.infer<typeof TAB_STATE_SCHEMA>;

/** A new tab opens every root and no folder inside them. */
const DEFAULT_TAB_STATE: TabState = { expanded: [], collapsedRoots: [] };

/** The row's text size and height, and the indent of each level. */
const ROW_FONT_SIZE = 13;
const ROW_MIN_HEIGHT = 24;
const INDENT_PER_LEVEL = 12;
const ROW_PADDING = 8;

/** The size of the row icons. */
const ICON_SIZE = 14;

/** The tallest the folder browser's list grows before it scrolls. */
const BROWSER_MAX_HEIGHT = 240;

/** The query key of one folder's listing; the workspace's prefix refreshes all of them. */
function folderQueryKey(workspaceId: string, folder: string): readonly string[] {
  return ['multi-root', workspaceId, folder];
}

/** The services the rows share, handed down instead of threaded through every row. */
interface TreeServices {
  // Retained tabs should not poll their expanded directories.
  isVisible: boolean;

  // The shared reader for this panel's open folders.
  readFolder: ReturnType<typeof createFolderReader>;

  // The colours to draw with.
  theme: PanelTheme;

  // The workspace whose roots the tree shows.
  workspaceId: string;

  // The tab's remembered state.
  tabState: TabState;

  // Opens or closes a folder inside a root.
  toggleFolder: (folder: string) => void;

  // Opens a file in Paseo's own file tab.
  openFile: (filePath: string) => void;

  // The person's choices for the panel, such as the size of the Git state marks.
  settings: Readonly<FoldersSettings>;

  // Opens the context menu of a file, folder or root at the pointer.
  openMenu: (target: MenuTarget, anchor: MenuAnchor) => void;

  // The name input's state and its commit, for New file, New folder and Rename.
  entryEditing: EntryEditingHandle;
}

/** The indent of a file row at `depth`, past the space a folder's chevron takes. */
function fileRowPadding(depth: number): number {
  return ROW_PADDING + depth * INDENT_PER_LEVEL + ICON_SIZE + 4;
}

/** The indent of a folder row at `depth`. */
function folderRowPadding(depth: number): number {
  return ROW_PADDING + depth * INDENT_PER_LEVEL;
}

/** The name input in place of `entry` while it is being renamed; null otherwise. */
function renameInputOf(services: TreeServices, entry: FolderEntry, depth: number): ReactElement | null {
  const { editing, commit, cancel } = services.entryEditing;
  if (editing?.type !== 'rename' || editing.path !== entry.path) {
    return null;
  }

  return (
    <NameInputRow
      theme={services.theme}
      isDirectory={entry.isDirectory}
      initialName={entry.name}
      paddingLeft={(entry.isDirectory ? folderRowPadding(depth) + ICON_SIZE + 4 : fileRowPadding(depth))}
      onCommit={commit}
      onCancel={cancel}
    />
  );
}

/** One file: a row that opens the file's tab. */
function FileRow({ services, entry, depth }: {
  // What the rows share.
  services: TreeServices;

  // The file.
  entry: FolderEntry;

  // How deep the file sits under its root.
  depth: number;
}): ReactElement {
  const { theme, openFile, settings, openMenu } = services;
  const renameInput = renameInputOf(services, entry, depth);
  if (renameInput !== null) {
    return renameInput;
  }

  const target: MenuTarget = {
    path: entry.path,
    name: entry.name,
    isDirectory: false,
    isRoot: false,
    isExpanded: false,
  };
  return (
    <Pressable
      accessibilityRole='button'
      accessibilityLabel={entry.name}
      onPress={() => openFile(entry.path)}
      {...menuTriggerProps((anchor) => openMenu(target, anchor))}
      style={{
        flexDirection: 'row',
        alignItems: 'center',
        gap: 6,
        minHeight: ROW_MIN_HEIGHT,
        paddingLeft: fileRowPadding(depth),
        paddingRight: ROW_PADDING,
        opacity: (entry.gitStatus === 'ignored' ? IGNORED_OPACITY : 1),
      }}
    >
      <EntryIcon theme={theme} name='File' size={ICON_SIZE} gitStatus={entry.gitStatus} settings={settings} />
      <Text
        numberOfLines={1}
        style={{ flexShrink: 1, color: nameColorOf(theme, entry.gitStatus), fontSize: ROW_FONT_SIZE }}
      >
        {entry.name}
      </Text>
    </Pressable>
  );
}

/** One folder inside a root: a row that opens it in place, and its entries below while open. */
function FolderRow({ services, entry, depth }: {
  // What the rows share.
  services: TreeServices;

  // The folder.
  entry: FolderEntry;

  // How deep the folder sits under its root.
  depth: number;
}): ReactElement {
  const { theme, tabState, toggleFolder, settings, openMenu } = services;
  const isOpen = tabState.expanded.includes(entry.path);
  const target: MenuTarget = {
    path: entry.path,
    name: entry.name,
    isDirectory: true,
    isRoot: false,
    isExpanded: isOpen,
  };
  const renameInput = renameInputOf(services, entry, depth);
  return (
    <>
      {(
        renameInput ??
        (
          <Pressable
            accessibilityRole='button'
            accessibilityLabel={entry.name}
            onPress={() => toggleFolder(entry.path)}
            {...menuTriggerProps((anchor) => openMenu(target, anchor))}
            style={{
              flexDirection: 'row',
              alignItems: 'center',
              gap: 4,
              minHeight: ROW_MIN_HEIGHT,
              paddingLeft: folderRowPadding(depth),
              paddingRight: ROW_PADDING,
              opacity: (entry.gitStatus === 'ignored' ? IGNORED_OPACITY : 1),
            }}
          >
            <Icon
              name={(isOpen ? 'ChevronDown' : 'ChevronRight')}
              size={ICON_SIZE}
              color={theme.colors.foregroundMuted}
            />
            <EntryIcon
              theme={theme}
              name={(isOpen ? 'FolderOpen' : 'Folder')}
              size={ICON_SIZE}
              gitStatus={entry.gitStatus}
              settings={settings}
            />
            <Text
              numberOfLines={1}
              style={{ flexShrink: 1, color: nameColorOf(theme, entry.gitStatus), fontSize: ROW_FONT_SIZE }}
            >
              {entry.name}
            </Text>
          </Pressable>
        )
      )}
      {(isOpen ? <FolderChildren services={services} folder={entry.path} depth={depth + 1} /> : null)}
    </>
  );
}

/**
 * A folder's entries, read while the folder is open and read again every few seconds. A new entry's
 * name input shows first, as the Files panel shows it.
 */
function FolderChildren({ services, folder, depth }: {
  // What the rows share.
  services: TreeServices;

  // The folder to list.
  folder: string;

  // How deep the entries sit under their root.
  depth: number;
}): ReactElement {
  const { theme, workspaceId, entryEditing } = services;
  const { t } = useTranslation(messages);
  const listing = useQuery({
    queryKey: folderQueryKey(workspaceId, folder),
    enabled: services.isVisible,
    queryFn: () => services.readFolder(folder),
    retry: false,
    refetchInterval: (query) => folderRefreshInterval(query.state.status === 'error'),
  });
  const noteStyle = {
    paddingLeft: fileRowPadding(depth),
    color: theme.colors.foregroundMuted,
    fontSize: ROW_FONT_SIZE,
  } as const;
  const editing = entryEditing.editing;
  const createInput = (
    editing?.type === 'create' && editing.parentPath === folder ?
    (
      <NameInputRow
        theme={theme}
        isDirectory={editing.kind === 'directory'}
        initialName=''
        paddingLeft={(editing.kind === 'directory' ? folderRowPadding(depth) + ICON_SIZE + 4 : fileRowPadding(depth))}
        onCommit={entryEditing.commit}
        onCancel={entryEditing.cancel}
      />
    ) :
    null
  );

  if (listing.data === undefined) {
    const message = (
      listing.error === null ?
      t('common.loading') :
      t('tree.readFolderFailed', { message: listing.error.message })
    );
    return <>{createInput}<Text style={noteStyle}>{message}</Text></>;
  }

  if (listing.data.entries.length === 0) {
    return <>{createInput ?? <Text style={noteStyle}>{t('tree.emptyFolder')}</Text>}</>;
  }

  return (
    <>
      {createInput}
      {listing.data.entries.map((entry) => (
        entry.isDirectory ?
        <FolderRow key={entry.path} services={services} entry={entry} depth={depth} /> :
        <FileRow key={entry.path} services={services} entry={entry} depth={depth} />
      ))}
    </>
  );
}

/** A small icon button, for the toolbar and the root rows. */
function IconButton({ theme, icon, label, onPress }: {
  // The colours to draw with.
  theme: PanelTheme;

  // The Lucide icon.
  icon: string;

  // What the button does, for screen readers and as a tooltip.
  label: string;

  // What a press does.
  onPress: () => void;
}): ReactElement {
  return (
    <Pressable accessibilityRole='button' accessibilityLabel={label} onPress={onPress} style={{ padding: 4 }}>
      <Icon name={icon} size={ICON_SIZE} color={theme.colors.foregroundMuted} />
    </Pressable>
  );
}

/** One root: a bold row that folds it, the move and remove buttons while editing, and its entries. */
function RootNode({ services, root, isEditing, onMove, onRemove, onToggle }: {
  // What the rows share.
  services: TreeServices;

  // The root.
  root: RootView;

  // Whether the move and remove buttons show.
  isEditing: boolean;

  // Moves the root one place up or down among the added ones.
  onMove: (offset: -1 | 1) => void;

  // Removes the root from the workspace.
  onRemove: () => void;

  // Folds or unfolds the root.
  onToggle: () => void;
}): ReactElement {
  const { theme, tabState, openMenu } = services;
  const { t } = useTranslation(messages);
  const isOpen = !tabState.collapsedRoots.includes(root.path);
  const chevron = (isOpen ? 'ChevronDown' : 'ChevronRight');
  // A missing root has nothing on disk to act on, so it opens no menu.
  const menuProps = (
    root.isMissing ?
    {} :
    menuTriggerProps((anchor) => openMenu(
      { path: root.path, name: root.name, isDirectory: true, isRoot: true, isExpanded: isOpen },
      anchor,
    ))
  );
  return (
    <>
      <View
        style={{ flexDirection: 'row', alignItems: 'center', minHeight: ROW_MIN_HEIGHT, paddingRight: ROW_PADDING }}
      >
        <Pressable
          accessibilityRole='button'
          accessibilityLabel={root.path}
          onPress={onToggle}
          {...menuProps}
          style={{ flex: 1, minWidth: 0, flexDirection: 'row', alignItems: 'center', gap: 4, paddingLeft: ROW_PADDING }}
        >
          <Icon name={chevron} size={ICON_SIZE} color={theme.colors.foregroundMuted} />
          <Text
            numberOfLines={1}
            style={{
              flexShrink: 1,
              color: (root.isMissing ? theme.colors.foregroundMuted : theme.colors.foreground),
              fontSize: ROW_FONT_SIZE,
              fontWeight: '700',
            }}
          >
            {(root.isMissing ? t('tree.rootNotFound', { name: root.name }) : root.name)}
          </Text>
        </Pressable>
        {(
          isEditing && !root.isPrimary ?
          (
            <>
              <IconButton theme={theme} icon='ArrowUp' label={t('tree.moveUp')} onPress={() => onMove(-1)} />
              <IconButton theme={theme} icon='ArrowDown' label={t('tree.moveDown')} onPress={() => onMove(1)} />
              <IconButton theme={theme} icon='X' label={t('tree.removeRoot')} onPress={onRemove} />
            </>
          ) :
          null
        )}
      </View>
      {(isOpen && !root.isMissing ? <FolderChildren services={services} folder={root.path} depth={1} /> : null)}
    </>
  );
}

/**
 * The folder a path sits in, worked out on the client to open the browser one
 * level above the workspace's folder: `F:\Projects\Game` gives `F:\Projects`,
 * `F:\Projects` gives `F:\`, and `/home/me` gives `/home`.
 */
function parentFolderOf(folder: string): string {
  const trimmed = folder.replace(/[\\/]+$/, '');
  const parent = trimmed.replace(/[\\/][^\\/]*$/, '');
  if (/^[A-Za-z]:$/.test(parent)) {
    return `${parent}\\`;
  }

  return (parent === '' ? (folder.startsWith('/') ? '/' : folder) : parent);
}

/** The message of a thrown value; a folder dialog failure is worded in the app's language. */
function messageOf(error: unknown, t: Translate): string {
  if (error instanceof FolderDialogError) {
    return (error.failure === 'unavailable' ? t('addForm.dialogUnavailable') : t('addForm.dialogNotAPath'));
  }

  return (error instanceof Error ? error.message : String(error));
}

/** A text button, for the add form's actions. */
function TextButton({ theme, label, isPrimary, isDisabled, onPress }: {
  // The colours to draw with.
  theme: PanelTheme;

  // The button's text.
  label: string;

  // Whether the button is drawn in the accent colour.
  isPrimary?: boolean;

  // Whether presses are ignored.
  isDisabled?: boolean;

  // What a press does.
  onPress: () => void;
}): ReactElement {
  const textColor = (isPrimary ? theme.colors.accent : theme.colors.foregroundMuted);
  return (
    <Pressable
      accessibilityRole='button'
      accessibilityLabel={label}
      disabled={isDisabled}
      onPress={onPress}
      style={{ padding: 4, opacity: (isDisabled ? 0.5 : 1) }}
    >
      <Text style={{ color: textColor, fontSize: ROW_FONT_SIZE }}>{label}</Text>
    </Pressable>
  );
}

/**
 * Browses the daemon's folders to pick one: the folder shown, a row that goes up,
 * and its subfolders. Works on every device, since the daemon does the listing.
 */
function FolderBrowser({ theme, browsePath, onNavigate }: {
  // The colours to draw with.
  theme: PanelTheme;

  // The folder shown; empty for the list of drives.
  browsePath: string;

  // Shows another folder.
  onNavigate: (folder: string) => void;
}): ReactElement {
  const { t } = useTranslation(messages);
  const browse = useRpc(folderBrowse);
  const listing = useQuery({
    queryKey: ['multi-root-browse', browsePath],
    queryFn: () => browse({ path: browsePath }),
  });
  const rowStyle = { flexDirection: 'row', alignItems: 'center', gap: 6, minHeight: ROW_MIN_HEIGHT } as const;
  const noteStyle = { color: theme.colors.foregroundMuted, fontSize: ROW_FONT_SIZE } as const;
  // A folder that cannot be read still leads up, to the top, so a mistyped path is not a dead end.
  const parent = (listing.error !== null ? '' : (listing.data?.parent ?? null));
  const loadingNote = (
    listing.error === null ?
    t('common.loading') :
    t('browser.readFailed', { message: listing.error.message })
  );
  const isEmpty = (listing.data !== undefined && listing.data.folders.length === 0);

  return (
    <View style={{ gap: 4, borderRadius: 6, borderWidth: 1, borderColor: theme.colors.border, padding: 6 }}>
      <Text numberOfLines={1} style={{ color: theme.colors.foreground, fontSize: ROW_FONT_SIZE, fontWeight: '600' }}>
        {(browsePath === '' ? t('browser.drives') : (listing.data?.path ?? browsePath))}
      </Text>
      <ScrollView style={{ maxHeight: BROWSER_MAX_HEIGHT }}>
        {(
          parent === null ?
          null :
          (
            <Pressable
              accessibilityRole='button'
              accessibilityLabel={t('browser.up')}
              onPress={() => onNavigate(parent)}
              style={rowStyle}
            >
              <Icon name='CornerLeftUp' size={ICON_SIZE} color={theme.colors.foregroundMuted} />
              <Text style={noteStyle}>..</Text>
            </Pressable>
          )
        )}
        {(listing.data === undefined ? <Text style={noteStyle}>{loadingNote}</Text> : null)}
        {(isEmpty ? <Text style={noteStyle}>{t('browser.noSubfolders')}</Text> : null)}
        {(listing.data?.folders ?? []).map((entry) => (
          <Pressable
            key={entry.path}
            accessibilityRole='button'
            accessibilityLabel={entry.name}
            onPress={() => onNavigate(entry.path)}
            style={rowStyle}
          >
            <Icon name='Folder' size={ICON_SIZE} color={theme.colors.foregroundMuted} />
            <Text numberOfLines={1} style={{ flexShrink: 1, color: theme.colors.foreground, fontSize: ROW_FONT_SIZE }}>
              {entry.name}
            </Text>
          </Pressable>
        ))}
      </ScrollView>
    </View>
  );
}

/**
 * The form that adds a folder: a path field, a folder browser that fills it, the
 * system's folder dialog in the desktop app, and the reason when the daemon
 * refuses the folder.
 */
function AddRootForm({ theme, workspaceId, startFolder, onDone }: {
  // The colours to draw with.
  theme: PanelTheme;

  // The workspace to add the folder to.
  workspaceId: string;

  // The workspace's own folder; the browser opens one level above it.
  startFolder: string | null;

  // Closes the form.
  onDone: () => void;
}): ReactElement {
  const { t } = useTranslation(messages);
  const add = useRpc(rootAdd);
  const [folder, setFolder] = useState('');
  const [reason, setReason] = useState<string | null>(null);
  const [isAdding, setIsAdding] = useState(false);

  // The folder the browser shows, or null while it is closed.
  const [browsePath, setBrowsePath] = useState<string | null>(null);
  const canPickNatively = canPickFolderNatively();

  const addFolder = (target: string): void => {
    if (target.trim() === '' || isAdding) {
      return;
    }

    setIsAdding(true);
    void add({ workspaceId, path: target })
      .then((result) => {
        if (result.isAdded) {
          onDone();
          return;
        }

        setReason(result.reason);
      })
      .catch((error: unknown) => setReason(messageOf(error, t)))
      .finally(() => setIsAdding(false));
  };

  const openBrowser = (): void => {
    if (browsePath !== null) {
      setBrowsePath(null);
      return;
    }

    const typed = folder.trim();
    setBrowsePath((typed !== '' ? typed : (startFolder === null ? '' : parentFolderOf(startFolder))));
  };

  const navigate = (target: string): void => {
    setBrowsePath(target);
    setFolder(target);
    setReason(null);
  };

  const pickNatively = (): void => {
    void pickFolderNatively()
      .then((picked) => {
        if (picked === null) {
          return;
        }

        setFolder(picked);
        setReason(null);
        addFolder(picked);
      })
      .catch((error: unknown) => setReason(messageOf(error, t)));
  };

  return (
    <View style={{ gap: 6, padding: ROW_PADDING, borderBottomWidth: 1, borderBottomColor: theme.colors.border }}>
      <TextInput
        value={folder}
        onChangeText={(text) => {
          setFolder(text);
          setReason(null);
        }}
        onSubmitEditing={() => addFolder(folder)}
        placeholder={t('addForm.pathPlaceholder')}
        placeholderTextColor={theme.colors.foregroundMuted}
        autoFocus
        autoCapitalize='none'
        autoCorrect={false}
        style={{
          color: theme.colors.foreground,
          fontSize: ROW_FONT_SIZE,
          paddingHorizontal: 8,
          paddingVertical: 6,
          borderRadius: 6,
          borderWidth: 1,
          borderColor: theme.colors.border,
          backgroundColor: theme.colors.surface1,
        }}
      />
      {(
        reason === null ?
        null :
        <Text style={{ color: theme.colors.statusDanger, fontSize: ROW_FONT_SIZE }}>{reason}</Text>
      )}
      {(browsePath === null ? null : <FolderBrowser theme={theme} browsePath={browsePath} onNavigate={navigate} />)}
      <View style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 12 }}>
        <TextButton
          theme={theme}
          label={(browsePath === null ? t('addForm.browse') : t('addForm.hideBrowser'))}
          onPress={openBrowser}
        />
        {(
          canPickNatively ?
          <TextButton theme={theme} label={t('addForm.systemDialog')} onPress={pickNatively} /> :
          null
        )}
        <View style={{ flex: 1 }} />
        <TextButton theme={theme} label={t('addForm.cancel')} onPress={onDone} />
        <TextButton
          theme={theme}
          label={(isAdding ? t('addForm.adding') : t('addForm.add'))}
          isPrimary
          isDisabled={isAdding}
          onPress={() => addFolder(folder)}
        />
      </View>
    </View>
  );
}

/**
 * The Folders panel: a toolbar to add folders, fold every root, refresh and edit
 * the roots, above one tree of all the roots.
 */
export function FoldersPanel({ theme, workspaceId, tab }: PluginWorkspacePanelProps): ReactElement {
  const { t } = useTranslation(messages);
  const [rootsView, setRootsView] = useState<RootsView | null>(null);
  const [settings, setSettings] = useState<FoldersSettings>(DEFAULT_FOLDERS_SETTINGS);
  const [tabState, setTabState] = useTabState(tab, TAB_STATE_SCHEMA, DEFAULT_TAB_STATE);
  const [isAdding, setIsAdding] = useState(false);
  const [isEditing, setIsEditing] = useState(false);
  const queryClient = useQueryClient();
  const workspaceLayout = useWorkspaceLayout(workspaceId);
  const isForeground = useForeground(750);
  const subscribeLayout = useMemo(
    () => (listener: () => void) => workspaceLayout.subscribe(listener),
    [workspaceLayout],
  );
  const isShown = useSyncExternalStore(
    subscribeLayout,
    () => {
      const layout = workspaceLayout.get();
      return layout.focusedTabId === tab.id || layout.panes.some((pane) => pane.activeTabId === tab.id);
    },
  );
  const workspaceDirectory = useWorkspace(workspaceId, (workspace) => workspace.directory);
  const hostId = useWorkspace(workspaceId, (workspace) => workspace.hostId);
  const projectId = useWorkspace(workspaceId, (workspace) => workspace.project?.id ?? null);
  const move = useRpc(rootMove);
  const list = useRpc(listFolders);
  const readFolder = useMemo(
    () => createFolderReader((paths) => list({ workspaceId, paths })),
    [workspaceId, list],
  );
  const remove = useRpc(rootRemove);
  useSubscription(rootsWatch, { workspaceId }, setRootsView);
  useSubscription(foldersSettingsWatch, {}, setSettings);
  const roots = rootsView?.roots ?? [];
  const isRoot = (folder: string): boolean => roots.some((root) => root.path === folder);

  const openFile = (filePath: string): void => {
    try {
      openFileTab(workspaceLayout, workspaceDirectory, filePath);
    } catch (error: unknown) {
      console.error('[multi-root] opening the file tab failed:', error);
    }
  };
  const refresh = (): void => {
    void queryClient.invalidateQueries({ queryKey: ['multi-root', workspaceId] });
  };
  const entryEditing = useEntryEditing({ workspaceId, openFile, refresh });

  const toggleIn = (list: readonly string[], item: string): string[] => (
    list.includes(item) ? list.filter((existing) => existing !== item) : [...list, item]
  );
  // Opens or closes a folder or root in the tree, as `isOpen` says; one already so is left alone.
  const setFolderOpen = (folder: string, isOpen: boolean): void => {
    if (isRoot(folder)) {
      const isRootOpen = !tabState.collapsedRoots.includes(folder);
      if (isRootOpen !== isOpen) {
        setTabState({ ...tabState, collapsedRoots: toggleIn(tabState.collapsedRoots, folder) });
      }
      return;
    }

    if (tabState.expanded.includes(folder) !== isOpen) {
      setTabState({ ...tabState, expanded: toggleIn(tabState.expanded, folder) });
    }
  };
  const entryMenu = useEntryMenu({
    theme,
    workspaceId,
    workspaceDirectory,
    hostId,
    projectId,
    roots,
    layout: workspaceLayout,
    // A new entry's input shows in its folder, so the folder opens first.
    startCreate: (parentPath, kind) => {
      setFolderOpen(parentPath, true);
      entryEditing.startCreate(parentPath, kind);
    },
    startRename: (target) => entryEditing.startRename(target.path, target.name, target.isDirectory),
    collapseFolder: (folderPath) => setFolderOpen(folderPath, false),
    refresh,
  });
  const services: TreeServices = {
    isVisible: isForeground && isShown,
    readFolder,
    theme,
    workspaceId,
    tabState,
    toggleFolder: (folder) => setTabState({ ...tabState, expanded: toggleIn(tabState.expanded, folder) }),
    openFile,
    settings,
    openMenu: entryMenu.openMenu,
    entryEditing,
  };

  const reportFailure = (error: unknown): void => {
    console.error('[multi-root] changing the roots failed:', error);
  };

  return (
    <View style={{ flex: 1, backgroundColor: theme.colors.surface0 }}>
      <View
        style={{
          flexDirection: 'row',
          alignItems: 'center',
          paddingHorizontal: ROW_PADDING,
          paddingVertical: 4,
          borderBottomWidth: 1,
          borderBottomColor: theme.colors.border,
        }}
      >
        <Text style={{ flex: 1, color: theme.colors.foregroundMuted, fontSize: 12 }}>
          {t('toolbar.rootCount', { count: roots.length })}
        </Text>
        <IconButton
          theme={theme}
          icon='FolderPlus'
          label={t('toolbar.addFolder')}
          onPress={() => setIsAdding(true)}
        />
        <IconButton
          theme={theme}
          icon='RefreshCw'
          label={t('toolbar.refresh')}
          onPress={() => void queryClient.invalidateQueries({ queryKey: ['multi-root', workspaceId] })}
        />
        <IconButton
          theme={theme}
          icon='ListCollapse'
          label={t('toolbar.collapseAll')}
          onPress={() => setTabState({ expanded: [], collapsedRoots: roots.map((root) => root.path) })}
        />
        <IconButton
          theme={theme}
          icon={(isEditing ? 'Check' : 'Pencil')}
          label={(isEditing ? t('toolbar.doneEditing') : t('toolbar.editRoots'))}
          onPress={() => setIsEditing(!isEditing)}
        />
      </View>
      {(
        isAdding ?
        (
          <AddRootForm
            theme={theme}
            workspaceId={workspaceId}
            startFolder={roots[0]?.path ?? null}
            onDone={() => setIsAdding(false)}
          />
        ) :
        null
      )}
      <ScrollView contentContainerStyle={{ paddingVertical: 4 }}>
        {(
          rootsView?.error ?
          (
            <Text style={{ padding: ROW_PADDING, color: theme.colors.statusDanger, fontSize: ROW_FONT_SIZE }}>
              {rootsView.error}
            </Text>
          ) :
          null
        )}
        {roots.map((root) => (
          <RootNode
            key={root.path}
            services={services}
            root={root}
            isEditing={isEditing}
            onMove={(offset) => void move({ workspaceId, path: root.path, offset }).catch(reportFailure)}
            onRemove={() => void remove({ workspaceId, path: root.path }).catch(reportFailure)}
            onToggle={() => setTabState({ ...tabState, collapsedRoots: toggleIn(tabState.collapsedRoots, root.path) })}
          />
        ))}
      </ScrollView>
      {entryMenu.menuElement}
    </View>
  );
}
