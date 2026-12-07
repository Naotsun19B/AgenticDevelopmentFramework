// Starts the UE tasks of the header menu in Paseo terminals, with the same
// commands the generated VS Code tasks run: build.py and automation_test.py
// of the unreal-toolbox pack, through the launcher, and the editor named by the
// project's .agents/unreal-toolbox/ue-project-cache.json. The clean runs UnrealBuildTool
// itself, as build.py has no clean.
//
// Each task runs in a PowerShell that stays open afterwards, so its output can
// be read in the terminal tab, on the desktop or on a phone. A task replaces
// the terminal its previous run left in the workspace.

import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import path from 'node:path';

import type { PluginHandlerContext } from '@getpaseo/plugin/server';

import type { UnrealTaskAction } from '../shared/contracts';
import { LAUNCHER, STATE_DIRECTORY, TOOLBOX_PACK } from './pack-scripts';
import { pythonCommand } from './vendored-modules/python-command/python-command';

/** The Paseo client handlers receive. */
type PaseoClient = PluginHandlerContext['paseo'];

/** Where the test pattern last run for each project is kept. */
const TEST_PATTERN_FILE = path.join(STATE_DIRECTORY, 'test-patterns.json');

/** The terminal title of each task, before the project name. */
const TASK_TITLES: Readonly<Record<UnrealTaskAction, string>> = {
  'build': 'UE Build',
  'build-and-launch': 'UE Build and Launch Editor',
  'launch': 'UE Launch Editor',
  'test': 'UE Run Automation Tests',
  'clean': 'UE Clean',
};

/** The project's cache of its .uproject and UnrealBuildTool paths, written by unreal-toolbox. */
const PROJECT_CACHE = '.agents/unreal-toolbox/ue-project-cache.json';

/** Where earlier versions of unreal-toolbox kept that cache (legacy), read when the new one is missing. */
const LEGACY_PROJECT_CACHE = '.claude/ue-project-cache.json';

/** A string as a single-quoted PowerShell literal. */
function quoted(text: string): string {
  return `'${text.replace(/'/g, "''")}'`;
}

/** Lines that print a heading for one step. */
function heading(title: string): string {
  return `Write-Host ${quoted(`==> ${title}`)} -ForegroundColor Cyan`;
}

/**
 * Lines that run a native command and end the script when it fails. `return`
 * ends the script but leaves the shell open, so the output stays readable.
 */
function step(title: string, command: string): string[] {
  return [
    heading(title),
    command,
    `if ($LASTEXITCODE -ne 0) { Write-Host (${quoted(`${title} failed (exit code `)} + $LASTEXITCODE + ')') ` +
      '-ForegroundColor Red; return }',
  ];
}

/** Lines that read the project cache into `$cache`, ending the script when it is missing. */
function projectCacheLines(): string[] {
  return [
    `$cachePath = ${quoted(PROJECT_CACHE)}`,
    `if (-not (Test-Path $cachePath)) { $cachePath = ${quoted(LEGACY_PROJECT_CACHE)} }`,
    `if (-not (Test-Path $cachePath)) { Write-Host ${quoted(
      `${PROJECT_CACHE} is missing. Create it with /unreal-toolbox:setup-project-cache`,
    )} -ForegroundColor Red; return }`,
    '$cache = Get-Content -Raw -Encoding UTF8 $cachePath | ConvertFrom-Json',
  ];
}

/**
 * Lines that clean the editor target build.py builds by default (`<Project>Editor`,
 * Win64 Development): UnrealBuildTool's own clean, which deletes the target's
 * intermediate files and binaries like Visual Studio's Clean, so the next build
 * compiles everything again.
 */
function cleanLines(): string[] {
  return [
    heading('Clean (UnrealBuildTool -Clean)'),
    ...projectCacheLines(),
    '$projectName = [System.IO.Path]::GetFileNameWithoutExtension($cache.uproject_path)',
    "& $cache.ubt_path ($projectName + 'Editor') Win64 Development ('-Project=' + $cache.uproject_path) -Clean -WaitMutex",
    "if ($LASTEXITCODE -ne 0) { Write-Host ('Clean failed (exit code ' + $LASTEXITCODE + ')') " +
      '-ForegroundColor Red; return }',
  ];
}

/** Lines that start the Unreal Editor on the project, detached, without building. */
function launchLines(): string[] {
  // The editor sits next to UnrealBuildTool: <Engine>/Binaries/DotNET/UnrealBuildTool/UnrealBuildTool.exe,
  // so three parents up is <Engine>/Binaries.
  return [
    heading('Launch Editor'),
    ...projectCacheLines(),
    '$binaries = Split-Path -Parent (Split-Path -Parent (Split-Path -Parent $cache.ubt_path))',
    "$editor = Join-Path $binaries 'Win64/UnrealEditor.exe'",
    "if (-not (Test-Path $editor)) { Write-Host ('Editor not found: ' + $editor) -ForegroundColor Red; return }",
    "Write-Host ('Launching: ' + $editor)",
    '$quote = [char]34',
    'Start-Process -FilePath $editor -ArgumentList ($quote + $cache.uproject_path + $quote)',
  ];
}

/** The PowerShell script of one task, in a terminal titled `title`. */
function scriptOf(action: UnrealTaskAction, testPattern: string, title: string): string {
  // The call operator runs the quoted program name; a bare quoted string would only be printed.
  const launcherCall = `& ${quoted(pythonCommand())} ${quoted(LAUNCHER)} ${TOOLBOX_PACK}`;

  // A person started this build from the menu, so its end is announced (--notify).
  const build = step('Build', `${launcherCall} scripts/build.py --notify`);
  const test = step(
    `Tests (${testPattern})`,
    `${launcherCall} scripts/automation_test.py --test ${quoted(testPattern)}`,
  );
  const lines = [
    // Without this the tab shows the whole encoded command line as its title.
    `$Host.UI.RawUI.WindowTitle = ${quoted(title)}`,
    // Python and the console both speak UTF-8, so Japanese paths and messages survive.
    '[Console]::OutputEncoding = [System.Text.Encoding]::UTF8',
    "$env:PYTHONIOENCODING = 'utf-8'",
  ];

  switch (action) {
    case 'build':
      lines.push(...build);
      break;
    case 'build-and-launch':
      lines.push(...build, ...launchLines());
      break;
    case 'launch':
      lines.push(...launchLines());
      break;
    case 'test':
      lines.push(...test);
      break;
    case 'clean':
      lines.push(...cleanLines());
      break;
  }

  lines.push(`Write-Host ${quoted(`${TASK_TITLES[action]} finished`)} -ForegroundColor Green`);
  return lines.join('\n');
}

/** The test patterns last run, by project folder key. */
async function readTestPatterns(): Promise<Record<string, string>> {
  try {
    const parsed: unknown = JSON.parse(await readFile(TEST_PATTERN_FILE, 'utf8'));
    return (typeof parsed === 'object' && parsed !== null ? parsed as Record<string, string> : {});
  } catch {
    return {};
  }
}

/** Remembers the test pattern last run for a project. */
async function saveTestPattern(projectKey: string, testPattern: string): Promise<void> {
  const patterns = await readTestPatterns();
  patterns[projectKey] = testPattern;
  await mkdir(STATE_DIRECTORY, { recursive: true });

  // Written beside the file first, so a reader never sees half of it.
  const pendingFile = `${TEST_PATTERN_FILE}.pending`;
  await writeFile(pendingFile, JSON.stringify(patterns, null, 2), 'utf8');
  await rename(pendingFile, TEST_PATTERN_FILE);
}

/** The default test pattern the project's VS Code tasks offer, or ''. */
async function vscodeTestPattern(projectRoot: string): Promise<string> {
  let tasksText;
  try {
    tasksText = await readFile(path.join(projectRoot, '.vscode', 'tasks.json'), 'utf8');
  } catch {
    return '';
  }

  // The file is JSONC; setup_vscode.py reads the same value with the same search.
  const match = /"id"\s*:\s*"testPattern".*?"default"\s*:\s*"([^"]*)"/s.exec(tasksText);
  return match?.[1] ?? '';
}

/** The test pattern a project's test form starts with: the last one run, else its VS Code default. */
export async function testPatternOf(projectKey: string, projectRoot: string): Promise<string> {
  const lastPattern = (await readTestPatterns())[projectKey];
  return lastPattern ?? await vscodeTestPattern(projectRoot);
}

/** Starts one task of a project in a new terminal of the workspace; returns the terminal's ID. */
export async function runTask(
  paseo: PaseoClient,
  workspaceId: string,
  projectKey: string,
  projectRoot: string,
  action: UnrealTaskAction,
  testPattern: string,
): Promise<string> {
  const needsPattern = (action === 'test');
  if (needsPattern && testPattern.trim() === '') {
    throw new Error('Enter a test name pattern');
  }

  if (needsPattern) {
    await saveTestPattern(projectKey, testPattern.trim());
  }

  const workspace = paseo.workspaces.ref(workspaceId);
  const name = `${TASK_TITLES[action]} (${path.basename(projectRoot)})`;

  // The previous run's terminal is replaced, as a VS Code task reuses its panel.
  const { entries } = await workspace.terminals.list();
  for (const entry of entries.filter((terminal) => terminal.name === name)) {
    await paseo.terminals.ref(entry).kill().catch((error: unknown) => {
      console.error(`[unreal-build] could not close the terminal ${entry.id}:`, error);
    });
  }

  // An encoded command never meets the quoting of the Windows command line.
  const encoded = Buffer.from(scriptOf(action, testPattern.trim(), name), 'utf16le').toString('base64');
  const terminal = await workspace.terminals.create({
    cwd: projectRoot,
    name,
    command: 'powershell.exe',
    args: ['-NoLogo', '-NoExit', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', encoded],
  });

  return terminal.id;
}
