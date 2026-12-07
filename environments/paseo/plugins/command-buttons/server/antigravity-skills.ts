import { readFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';

/** Names of ADF skills from the committed Antigravity deployment. */
export async function readAntigravitySkillNames(
  userDataDirectory = process.env.ADF_HOME || join(homedir(), '.adf'),
): Promise<ReadonlySet<string>> {
  const names = new Set<string>();
  try {
    const content = await readFile(join(userDataDirectory, 'state', 'deploy', 'install-record.json'), 'utf8');
    const record = JSON.parse(content) as { schema?: unknown; files?: { antigravity?: unknown } } | null;
    const files = record?.files?.antigravity;
    if (record?.schema !== 1 || typeof files !== 'object' || files === null || Array.isArray(files)) {
      return names;
    }

    for (const path of Object.keys(files)) {
      const match = /^config\/skills\/([a-z0-9][a-z0-9-]*)\/SKILL\.md$/.exec(path);
      if (match !== null) {
        names.add(match[1]);
      }
    }
  } catch {
    // Without a readable deploy record, no bare command can be identified as an ADF skill.
  }

  return names;
}
