import {
  type PluginClientContext,
  type PluginScreenProps,
  type PluginSidebarItemProps,
  type PluginWorkspacePanelProps,
  useProjects,
  useRpc,
} from '@getpaseo/plugin/client';
import { Icon, ScrollView, SidebarRow } from '@getpaseo/plugin/client/ui';
import { useQuery } from '@tanstack/react-query';
import { type ReactElement, useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { Pressable, Text, View } from 'react-native';

import { deadlineText, draftFor, editDraft } from './client/drafts';
import { EMPTY_FILTERS, filterBoard } from './client/filters';
import { useWorkspaceTargets } from './client/workspace-targets';
import { Button, Categories, Field, identityColor, useBoard } from './client/vendored-modules/todo/controls';
import { PROJECT_KEYS } from './shared/project-keys';
import { type Board, localDeadline, resolveProject, type Todo } from './shared/vendored-modules/todo/model';

const ROW = { flexDirection: 'row', flexWrap: 'wrap', gap: 6, alignItems: 'center' } as const;
const PANEL = 'todo-panel';

/** Share the picker, drop zone and validation between creation and inline editing. */
function TodoComposer(props: Pick<PluginScreenProps, 'theme'> & Pick<ReturnType<typeof useBoard>, 'run' | 'isBusy'> & {
  // Current board for category choices and attachment destination.
  state: Board;

  // Project labels for this host.
  names: ReadonlyMap<string, string>;

  // Resolve colors against the current project identities.
  projectColor: (id: string) => string;

  // Independent draft for each form.
  draft: ReturnType<typeof draftFor>;

  // Original snapshot when editing.
  item?: Todo;

  // Reset the list after creation or close the inline form.
  onClose: () => void;
}): ReactElement {
  const { theme, state, run, isBusy, names, projectColor, draft, item, onClose } = props;
  const colors = theme.colors;
  const choices = Array.from(names, ([id, name]) => ({ id, name }));
  const snapshot = useSyncExternalStore(draft.subscribe, draft.snapshot);
  const { text, links, copies, uploads, selected, projects, deadline, shouldNotify, error } = snapshot;
  const isReading = snapshot.pendingReads > 0;
  const [isComposing, setComposing] = useState(true);
  const [isChoosing, setChoosing] = useState(false);
  const [isDragging, setDragging] = useState(false);
  const dropZone = useRef<View>(null);
  const canAttach = typeof document !== 'undefined' && typeof document.createElement === 'function';

  function chooseFiles(): void {
    const picker = document.createElement('input');
    picker.type = 'file';
    picker.multiple = true;
    picker.onchange = () => {
      void draft.attach(Array.from(picker.files ?? []));
    };
    picker.click();
  }

  // React Native Web filters DOM-only drag props. Scope native listeners to the composer.
  useEffect(() => {
    const node = dropZone.current as unknown as HTMLElement | null;
    if (!canAttach || !node?.addEventListener) {
      return;
    }
    function drag(event: DragEvent): void {
      if (!event.dataTransfer?.types.includes('Files')) {
        return;
      }
      event.preventDefault();
      event.stopPropagation();
      event.dataTransfer.dropEffect = 'copy';
      setDragging(true);
    }
    function leave(event: DragEvent): void {
      if (!node?.contains(event.relatedTarget as Node | null)) {
        setDragging(false);
      }
    }
    function drop(event: DragEvent): void {
      setDragging(false);
      if (!event.dataTransfer?.files.length) {
        return;
      }
      event.preventDefault();
      event.stopPropagation();
      setComposing(true);
      void draft.attach(Array.from(event.dataTransfer.files));
    }
    node.addEventListener('dragover', drag, true);
    node.addEventListener('dragleave', leave, true);
    node.addEventListener('drop', drop, true);
    return () => {
      node.removeEventListener('dragover', drag, true);
      node.removeEventListener('dragleave', leave, true);
      node.removeEventListener('drop', drop, true);
    };
  }, [canAttach, draft]);

  const selection = projects.map((tag) => resolveProject(tag, names).name).join(', ');
  const [isExpanded, setExpanded] = useState(false);
  const categories = state.categories.filter((row) => selected.includes(row.id));

  const card = { padding: 14, gap: 10, borderRadius: 12, borderWidth: 1, borderColor: colors.border };
  const heading = { flex: 1, fontWeight: '600', fontSize: 17, color: colors.foreground } as const;
  function submit(): void {
    try {
      const due = (item && deadline === deadlineText(item.due) ? item.due : localDeadline(deadline));
      const reminder = (item && due === item.due ? item.reminder ?? due : due);
      const fields = {
        text,
        due,
        reminder: (shouldNotify ? reminder : null),
        projects: projects.map((tag) => (
          typeof tag === 'string' || !names.has(tag.id) ?
          tag :
          { id: tag.id, name: names.get(tag.id) ?? tag.name, color: projectColor(tag.id) }
        )),
        categories: categories.map((row) => row.id),
        uploads,
        links: links.split('\n').map((line) => line.trim()).filter(Boolean),
      };
      draft.update({ error: '' });
      const submitted = draft.snapshot();
      if (item) {
        const retainedCopies = copies.map((file) => file.path);
        run({ kind: 'edit', id: item.id, retainedCopies, ...fields }, onClose);
        return;
      }

      run({ kind: 'add', ...fields }, () => {
        draft.submitted(submitted);
        setExpanded(false);
        setChoosing(false);
        onClose();
      });
    } catch (reason) {
      draft.update({ error: String(reason) });
    }
  }

  return (
    <View ref={dropZone} style={{
      ...card, backgroundColor: (isDragging ? colors.surface2 : colors.surface1),
      borderColor: (isDragging ? colors.accent : colors.border), borderLeftWidth: 4, borderLeftColor: colors.accent,
    }}>
      <View style={ROW}>
        <Icon name="SquarePen" size={19} color={colors.accent} />
        <Text style={heading}>{isDragging ? 'Drop files here' : (item ? 'Edit TODO' : 'New TODO')}</Text>
        {!item && <Button theme={theme} label={(isComposing ? '▴ Hide' : '▾ Show')} onPress={() => setComposing(!isComposing)} />}
      </View>
      {isComposing && <>
        <Field theme={theme} hint="What needs doing?" value={text} set={(text) => draft.update({ text })} isMultiline />
        <View style={ROW}>
          {canAttach && (
            <Button theme={theme} label={(isReading ? 'Reading…' : '+ Attach files or drop here')}
              isDisabled={isReading} onPress={chooseFiles} />
          )}
          {copies.map((file) => (
            <Button key={file.path} theme={theme} label={file.name + ' ×'}
              onPress={() => draft.update({ copies: copies.filter((entry) => entry !== file) })} />
          ))}
          {uploads.map((file, index) => (
            <Button key={index} theme={theme} label={file.name + ' ×'}
              onPress={() => draft.update({ uploads: uploads.filter((_, position) => position !== index) })} />
          ))}
        </View>
        {!!uploads.length && <Text style={{ color: colors.foregroundMuted }}>Copy to {state.folder}</Text>}
        <Field theme={theme} hint="Link daemon files · one absolute path per line" value={links} set={(links) => draft.update({ links })} isMultiline />
        <Button theme={theme} label={(isChoosing ? '▴ ' : '▾ ') + (selection || 'Projects')}
          onPress={() => setChoosing(!isChoosing)} />
        {isChoosing && (
          <View style={{ gap: 6, padding: 8, borderRadius: 8, backgroundColor: colors.surface0 }}>
            {choices.length === 0 && <Text style={{ color: colors.foregroundMuted }}>No projects on this host</Text>}
            {choices.map(({ id, name }) => {
              const isSelected = projects.some((tag) => typeof tag !== 'string' && tag.id === id);
              const isDuplicate = choices.some((other) => other.name === name && other.id !== id);
              const label = (isDuplicate ? name + ' · ' + id : name);
              return (
                <Button key={id} theme={theme} label={(isSelected ? '✓ ' + label : label)}
                  isActive={isSelected} onPress={() => draft.update({
                    projects: (isSelected ? projects.filter((tag) => typeof tag === 'string' || tag.id !== id) : [...projects, { id, name }]),
                  })} />
              );
            })}
            {projects.filter((tag) => typeof tag === 'string' || !names.has(tag.id)).map((tag) => (
              <Button key={JSON.stringify(tag)} theme={theme} label={'Disconnected · ' + resolveProject(tag, names).name + ' ×'}
                onPress={() => draft.update({ projects: projects.filter((entry) => entry !== tag) })} />
            ))}
          </View>
        )}
        <Button theme={theme} label={(isExpanded ? '▴ ' : '▾ ') + (categories.map((row) => row.name).join(', ') || 'Categories')}
          onPress={() => setExpanded(!isExpanded)} />
        {isExpanded && <Categories theme={theme} state={state} run={run} selected={selected}
          toggle={(id) => draft.update({
            selected: (selected.includes(id) ? selected.filter((key) => key !== id) : [...selected, id]),
          })} />}
        <Field theme={theme} hint="Due · YYYY-MM-DD HH:mm (local)" value={deadline} set={(deadline) => draft.update({ deadline })} />
        <View style={ROW}>
          <Button theme={theme} label={(shouldNotify ? '✓ Remind at deadline' : 'Remind at deadline')}
            isActive={shouldNotify} isDisabled={!deadline.trim() && !shouldNotify} onPress={() => draft.update({ shouldNotify: !shouldNotify })} />
          <Button theme={theme} label={(item ? 'Save' : 'Add TODO')} isActive
            isDisabled={isBusy || isReading || !text.trim() || (shouldNotify && !deadline.trim())}
            onPress={submit} />
          {item && <Button theme={theme} label="Cancel" onPress={onClose} />}
        </View>
      </>}
      {!!error && <Text style={{ color: colors.statusDanger }}>{error}</Text>}
    </View>
  );
}

function TodoList(props: Pick<PluginScreenProps, 'host' | 'theme' | 'navigation'> & {
  client: PluginClientContext;
  workspaceId?: string;
}): ReactElement {
  const { theme, host, client, workspaceId } = props;
  const { state, run, isBusy, message } = useBoard(host.id);
  const { open, dialog, isStarting } = useWorkspaceTargets(client, props, workspaceId);
  const readKeys = useRpc(PROJECT_KEYS);
  const keys = useQuery({
    queryKey: ['todo-panel', host.id, 'project-keys'],
    queryFn: () => readKeys({}),
    staleTime: 60000,
    refetchInterval: 120000,
    retry: false,
  });
  const equivalences = new Map(keys.data?.map(({ id, key }) => [id, key]));
  function projectColor(id: string): string {
    return identityColor(equivalences.get(id) ?? JSON.stringify([host.id, id]));
  }

  // Group by identity so the SDK refreshes the projection on display-name changes too.
  const groups = useProjects({
    hosts: [host.id],
    orderBy: 'displayName',
    groupBy: (project) => ({ key: project.ref.id, title: project.displayName || project.rootPath }),
  });
  const choices = groups.map((group) => ({ id: group.key, name: group.title || group.key }));
  const names = new Map(choices.map(({ id, name }) => [id, name]));
  // Keep edits alive independently when a filter temporarily hides a card.
  const [edits, setEdits] = useState(new Map<string, {
    // Original deadline and reminder.
    item: Todo;

    // Unsaved values for this card.
    draft: ReturnType<typeof editDraft>;
  }>());

  const [filters, setFilters] = useState(EMPTY_FILTERS);
  const [isDoneTab, setDoneTab] = useState(false);
  const [menu, setMenu] = useState<'project' | 'category' | 'due'>();
  const [removing, setRemoving] = useState<string>();
  const colors = theme.colors;

  if (!state) {
    return <Text style={{ color: colors.foreground }}>{message}</Text>;
  }

  const card = { padding: 14, gap: 10, borderRadius: 12, borderWidth: 1, borderColor: colors.border };
  const heading = { flex: 1, fontWeight: '600', fontSize: 17, color: colors.foreground } as const;
  const composer = { theme, state, run, isBusy, names, projectColor };
  const openCount = state.items.filter((item) => !item.isDone).length;
  const results = filterBoard(state, names, filters, isDoneTab);
  const hasFilters = Object.values(filters).some(Boolean);
  const menus = {
    project: { title: 'Project', options: results.projects },
    category: { title: 'Category', options: results.categories },
    due: { title: 'Due', options: results.dates },
  } as const;
  const tabs = [
    { isDone: false, label: `Open (${openCount})` },
    { isDone: true, label: `Done (${state.items.length - openCount})` },
  ] as const;

  return (
    <ScrollView style={{ flex: 1, backgroundColor: colors.surface0 }}>
      <View style={{ padding: 14, gap: 22 }} pointerEvents={(isBusy ? 'none' : 'auto')}>
        <TodoComposer {...composer} draft={draftFor(host.id)} onClose={() => {
          setFilters(EMPTY_FILTERS);
          setDoneTab(false);
          setMenu(undefined);
        }} />
        <View style={{ gap: 12, borderTopWidth: 1, borderColor: colors.border, paddingTop: 16 }}>
          {!!message && <Text style={{ color: colors.statusDanger }}>{message}</Text>}
          <View style={ROW}>
            <Icon name="ListChecks" size={20} color={colors.foreground} />
            <Text style={heading}>TODO list</Text>
            {hasFilters && <Button theme={theme} label="Clear filters" onPress={() => {
              setFilters(EMPTY_FILTERS);
              setMenu(undefined);
            }} />}
          </View>
          <View accessibilityRole="tablist" style={ROW}>
            {tabs.map(({ isDone, label }) => {
              const isActive = isDone === isDoneTab;
              return (
                <Pressable key={label} accessibilityRole="tab" accessibilityState={{ selected: isActive }}
                  style={{
                    flex: 1, alignItems: 'center', paddingVertical: 8, borderBottomWidth: 2,
                    borderBottomColor: (isActive ? colors.accent : colors.border),
                  }}
                  onPress={() => {
                    setDoneTab(isDone);
                    setMenu(undefined);
                    setRemoving(undefined);
                  }}>
                  <Text style={{ color: (isActive ? colors.foreground : colors.foregroundMuted) }}>{label}</Text>
                </Pressable>
              );
            })}
          </View>
          <Field theme={theme} hint="Filter tasks, projects or categories" value={filters.text}
            set={(value) => setFilters({ ...filters, text: value })} />
          <View style={ROW}>
            {(['project', 'category', 'due'] as const).map((key) => {
              const { title, options } = menus[key];
              const value = filters[key];
              const label = (value ? options.get(value) ?? 'Unavailable' : title);
              return (
                <Button key={key} theme={theme} label={(menu === key ? '▴ ' : '▾ ') + label}
                  isActive={!!value} onPress={() => setMenu((menu === key ? undefined : key))} />
              );
            })}
          </View>
          {menu && (
            <ScrollView nestedScrollEnabled style={{ maxHeight: 220, backgroundColor: colors.surface1 }}
              contentContainerStyle={{ padding: 6, gap: 4 }}>
              {[['', 'Any ' + menus[menu].title], ...menus[menu].options].map(([value, label]) => (
                <Button key={value} theme={theme} label={label} isActive={filters[menu] === value}
                  onPress={() => {
                    setFilters({ ...filters, [menu]: value });
                    setMenu(undefined);
                  }} />
              ))}
            </ScrollView>
          )}
          {results.items.length === 0 && (
            <Text style={{ color: colors.foregroundMuted }}>
              {(hasFilters ? 'No matching tasks' : (isDoneTab ? 'No completed tasks' : 'No open tasks'))}
            </Text>
          )}
          {results.items.map((item) => {
            const editing = edits.get(item.id);
            if (editing) {
              return <TodoComposer key={item.id} {...composer} {...editing} onClose={() => {
                setEdits((current) => {
                  const remaining = new Map(current);
                  remaining.delete(item.id);
                  return remaining;
                });
              }} />;
            }

            const labels = state.categories.filter((row) => item.categories.includes(row.id));
            const tags = item.projects.map((tag) => {
              const resolved = resolveProject(tag, names);
              const color = (
                typeof tag === 'string' ? colors.accent :
                (resolved.isDisconnected && tag.color ? tag.color : projectColor(tag.id))
              );
              return { ...resolved, color };
            });
            const isLate = !item.isDone && item.due !== null && item.due < Date.now();
            return (
              <View key={item.id} style={{
                ...card, backgroundColor: colors.surface1,
                borderLeftWidth: 4, borderLeftColor: tags[0]?.color ?? colors.accent,
              }}>
                <Text selectable style={{ color: (item.isDone ? colors.foregroundMuted : colors.foreground) }}>{item.text}</Text>
                {(tags.length > 0 || labels.length > 0) && (
                  <View style={ROW}>
                    {tags.map((tag, index) => (
                      <View key={index} style={{ ...ROW, backgroundColor: tag.color, padding: 5, borderRadius: 5 }}>
                        {tag.isDisconnected && <Icon name="Unlink" size={14} color="#ffffff" />}
                        <Text accessibilityLabel={(tag.isDisconnected ? 'Disconnected · ' : '') + tag.name}
                          style={{ color: '#ffffff' }}>
                          {tag.name}
                        </Text>
                      </View>
                    ))}
                    {labels.map((row) => (
                      <Text key={row.id} style={{
                        backgroundColor: row.color ?? colors.accent, padding: 5, borderRadius: 5,
                        color: (row.color ? '#ffffff' : colors.accentForeground),
                      }}>#{row.name}</Text>
                    ))}
                  </View>
                )}
                {item.due !== null && (
                  <Text style={{ color: (isLate ? colors.statusDanger : colors.foregroundMuted) }}>
                    {new Date(item.due).toLocaleString()} {item.reminder !== null && (item.isNotified ? '· Notified' : '· Reminder')}
                  </Text>
                )}
                {item.files.map((file, index) => (
                  <Button key={index} theme={theme}
                    label={(file.isCopy ? 'Attachment · ' + file.name : 'Link · ' + file.path)}
                    onPress={() => open({ kind: 'file', item, path: file.path })} />
                ))}
                <View style={ROW}>
                  <Button theme={theme} label="Open chat" isDisabled={isStarting}
                    onPress={() => open({ kind: 'chat', item })} />
                  <Button theme={theme} tone="success" label={(item.isDone ? '✓ Reopen' : 'Complete')}
                    onPress={() => run({ kind: 'done', id: item.id, isDone: !item.isDone })} />
                  <Button theme={theme} label="Edit" onPress={() => {
                    setRemoving(undefined);
                    const draft = editDraft(item);
                    setEdits((current) => new Map(current).set(item.id, { item, draft }));
                  }} />
                  <Button theme={theme} tone="danger" label={(removing === item.id ? 'Confirm delete' : 'Delete')} onPress={() => {
                    if (removing === item.id) {
                      run({ kind: 'delete', id: item.id });
                    } else {
                      setRemoving(item.id);
                    }
                  }} />
                  {removing === item.id && <Button theme={theme} label="Cancel" onPress={() => setRemoving(undefined)} />}
                </View>
              </View>
            );
          })}
        </View>
      </View>
      {dialog}
    </ScrollView>
  );
}

/** Same header section as Plugin Settings and Usage Analytics. */
function TodoRow({ currentScreen, openScreen }: PluginSidebarItemProps): ReactElement {
  return (
    <SidebarRow icon="ListChecks" active={currentScreen?.screenId === PANEL}
      onPress={() => openScreen({ screenId: PANEL })} />
  );
}

/** The same routing and draft apply in a workspace tab and the global screen. */
export default function contribute(client: PluginClientContext): () => void {
  function TodoScreen(props: PluginScreenProps): ReactElement {
    return <TodoList {...props} client={client} />;
  }

  function TodoPanel(props: PluginWorkspacePanelProps): ReactElement {
    return <TodoList {...props} client={client} />;
  }

  const removeScreen = client.addScreen({ id: PANEL, title: 'TODO', Component: TodoScreen });
  const removeItem = client.addSidebarHeaderItem({ id: PANEL, title: 'TODO', Component: TodoRow });
  client.addWorkspacePanel({ id: PANEL, title: 'TODO', icon: 'ListChecks', Component: TodoPanel });
  client.addCommandCenterItem({
    id: 'open-todos',
    title: 'Open TODO',
    icon: 'ListChecks',
    keywords: ['todo', 'tasks'],
    context: 'workspace',
    onSelect({ openPanel }) {
      openPanel(PANEL);
    },
  });
  return () => {
    void removeItem();
    void removeScreen();
  };
}
