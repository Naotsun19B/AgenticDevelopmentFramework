// Reading which files a patch writes, and which lines it adds, from the patch text
// an agent hands its patch tool:
//
//   *** Begin Patch
//   *** Add File: src/new.py
//   +print("new")
//   *** Update File: src/old.py
//   *** Move to: src/renamed.py
//   @@ def greet():
//   -    print("hi")
//   +    print("hello")
//   *** Delete File: src/gone.py
//   *** End Patch
//
// Pure functions; the hook reads the files and runs the checks.

/** What a patch does to one file. */
export type PatchFileKind = 'add' | 'update' | 'delete';

/** One file a patch touches. */
export interface PatchFile {
  /** What the patch does to the file. */
  kind: PatchFileKind;

  /** The path the file has after the patch, as the patch writes it (usually relative to the working directory). */
  path: string;

  /**
   * The runs of consecutive lines the patch adds, each joined with line breaks.
   * For an added file this is its whole content.
   */
  addedBlocks: string[];
}

/** The line that opens one file's section, with the kind and the path. */
const FILE_HEADER = /^\*\*\* (Add|Update|Delete) File: (.+?)\s*$/;

/** The line that renames the file of the current section. */
const MOVE_HEADER = /^\*\*\* Move to: (.+?)\s*$/;

/** The kind of section each header word opens. */
const KINDS: Readonly<Record<string, PatchFileKind>> = { Add: 'add', Update: 'update', Delete: 'delete' };

/** Whether a text is a patch in this format. */
export function isPatchText(text: string): boolean {
  return /^\s*\*\*\* Begin Patch/.test(text);
}

/** The files a patch touches, in patch order; empty for text that is not a patch. */
export function parsePatchFiles(patchText: string): PatchFile[] {
  if (!isPatchText(patchText)) {
    return [];
  }

  const files: PatchFile[] = [];
  let current: PatchFile | undefined;
  let run: string[] = [];
  const closeRun = (): void => {
    if (current !== undefined && run.length > 0) {
      current.addedBlocks.push(run.join('\n'));
    }

    run = [];
  };

  for (const line of patchText.replace(/\r\n/g, '\n').split('\n')) {
    const header = FILE_HEADER.exec(line);
    if (header !== null) {
      closeRun();
      current = { kind: KINDS[header[1]], path: header[2], addedBlocks: [] };
      files.push(current);
      continue;
    }

    const move = MOVE_HEADER.exec(line);
    if (move !== null && current !== undefined) {
      current.path = move[1];
      continue;
    }

    if (line.startsWith('+') && current !== undefined && current.kind !== 'delete') {
      run.push(line.slice(1));
      continue;
    }

    closeRun();
  }

  closeRun();
  // An added file's lines are one block even where the patch split them, so its content is whole.
  for (const file of files) {
    if (file.kind === 'add') {
      file.addedBlocks = [file.addedBlocks.join('\n')];
    }
  }

  return files;
}
