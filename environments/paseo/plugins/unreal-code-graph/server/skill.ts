import { createHash } from 'node:crypto';
import { readFileSync, realpathSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';

// Receipts in the workspace are display hints only. Never trust their paths as inputs.
const FILES = new Set(['.mcp.json', '.codex/config.toml', '.agents/mcp_config.json']);

function read(root: string, name: string): Buffer {
  const path = join(root, name);
  if (relative(realpathSync(root), realpathSync(path)) !== relative(root, path) || statSync(path).size > 1048576) {
    throw new Error('invalid settings file');
  }
  return readFileSync(path);
}

/** Detect missing or changed project settings without exposing their contents to the panel. */
export function hasSetup(root: string, label: string, database: string): boolean {
  try {
    const receipt = JSON.parse(read(root, '.agents/unreal-code-graph/setup.json').toString('utf8'));
    const entries = Object.entries(receipt.files);
    return (
      receipt.label === label &&
      receipt.database === database &&
      entries.length > 0 &&
      entries.every(([name, digest]) =>
        FILES.has(name) && createHash('sha256').update(read(root, name)).digest('hex') === digest)
    );
  } catch {
    // Missing or incomplete setup must not prevent manual registration.
    return false;
  }
}
