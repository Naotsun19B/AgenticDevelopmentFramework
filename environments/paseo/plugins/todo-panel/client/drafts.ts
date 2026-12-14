import type { ProjectTag, Upload } from '../shared/vendored-modules/todo/model';

/** Drafts live only in this client. Do not serialize file bytes to layout settings or the daemon. */
function emptyDraft() {
  return {
    text: '',
    links: '',
    uploads: [] as Upload[],
    projects: [] as ProjectTag[],
    selected: [] as string[],
    deadline: '',
    shouldNotify: false,
    pendingReads: 0,
    error: '',
  };
}

type ComposerState = ReturnType<typeof emptyDraft>;

/** A read can finish after navigation. Always append to the latest snapshot. */
function createDraft() {
  let current = emptyDraft();
  const listeners = new Set<() => void>();

  function update(fields: Partial<ComposerState>): void {
    current = { ...current, ...fields };
    listeners.forEach((listener) => listener());
  }

  async function attach(files: readonly File[]): Promise<void> {
    update({ pendingReads: current.pendingReads + 1, error: '' });
    try {
      const uploads = await Promise.all(files.map((file) => new Promise<Upload>((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve({ name: file.name, data: String(reader.result).split(',')[1] });
        reader.onerror = () => reject(reader.error);
        reader.onabort = () => reject(new Error('File read cancelled.'));
        reader.readAsDataURL(file);
      })));
      update({ uploads: [...current.uploads, ...uploads] });
    } catch (error) {
      update({ error: String(error) });
    } finally {
      update({ pendingReads: current.pendingReads - 1 });
    }
  }

  return {
    update,
    attach,
    snapshot: () => current,
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    submitted(snapshot: ComposerState) {
      if (snapshot === current) {
        update(emptyDraft());
      }
    },
  };
}

const DRAFTS = new Map<string, ReturnType<typeof createDraft>>();

/** All TODO views of the same host share a draft across unmounts. */
export function draftFor(hostId: string): ReturnType<typeof createDraft> {
  let entry = DRAFTS.get(hostId);
  if (!entry) {
    entry = createDraft();
    DRAFTS.set(hostId, entry);
  }
  return entry;
}
