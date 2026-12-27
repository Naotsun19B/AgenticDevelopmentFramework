import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { basename, dirname, join, normalize } from 'node:path';
import { z } from 'zod';

import type { SetupAction, SetupResult } from '../shared/contracts';
import { editor } from './setup';

// Proposed paths are data on stdin. Never insert client text into the script.
const APPROVAL = String.raw`
$ErrorActionPreference = 'Stop'
[Console]::InputEncoding = [Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)
Add-Type -AssemblyName System.Windows.Forms
[Windows.Forms.Application]::EnableVisualStyles()
$request = [Console]::ReadLine() | ConvertFrom-Json
# Consume SW_HIDE before showing the approval.
$owner = New-Object Windows.Forms.Form
$owner.Show()
$owner.Hide()
$caption = 'Paseo · Code Graph'
if ([Windows.Forms.MessageBox]::Show($request.message,$caption,'YesNo','Warning','Button2') -ne 'Yes') { exit 0 }
if (!$request.field) { [Console]::WriteLine('approved'); exit 0 }
if ($request.field -eq 'new') {
  $picker = New-Object Windows.Forms.SaveFileDialog
} else {
  $picker = New-Object Windows.Forms.OpenFileDialog
}
$picker.Title = '選択したパスを要求元の Paseo タブに返します'
$picker.Filter = 'Index|*.db;*.sqlite;*.sqlite3'
if ($request.field -eq 'exe') { $picker.Filter = 'UnrealCodeGraph|ucg.exe' }
if ($picker.ShowDialog() -eq 'OK') { [Console]::WriteLine($picker.FileName) }
`;

function prompt(message: string, field: string, signal: AbortSignal): Promise<string> {
  return new Promise((resolve, reject) => {
    const executable = join(process.env.SystemRoot!, 'System32/WindowsPowerShell/v1.0/powershell.exe');
    const command = Buffer.from(APPROVAL, 'utf16le').toString('base64');
    const child = execFile(
      executable,
      ['-NoProfile', '-NonInteractive', '-STA', '-EncodedCommand', command],
      { signal, cwd: dirname(executable), encoding: 'utf8', windowsHide: true, timeout: 180000 },
      (error, stdout) => {
        if (error) {
          reject(error);
        } else {
          resolve(stdout.trimEnd());
        }
      },
    );
    child.stdin?.on('error', reject);
    child.stdin?.end(JSON.stringify({ message, field }) + '\n');
  });
}

const ROWS = z.array(z.object({ label: z.string(), engineLabel: z.string(), engineRoot: z.string() }));

/** Keep tested paths and engine roots server-side until local publication approval. */
export function inlineSetup(ask = prompt) {
  function session(workspace: string, root: string, proposal: Extract<SetupAction, { kind: 'test' }>) {
    const executable = normalize(proposal.executable);
    if (basename(executable).toLowerCase() !== 'ucg.exe') {
      throw new Error('missingTool');
    }
    const database = normalize(proposal.database);
    const paths = [executable, join(dirname(executable), 'ucg-desktop.exe'), database].join('\n');
    const request = {
      bin: dirname(executable), database, create: proposal.create,
      previous: '', label: '', readers: false, updates: false, engineLabel: '', engineRoot: '',
    };
    return { workspace, root, request, paths, expires: Date.now() + 600000, rows: ROWS.parse([]) };
  }

  const tickets = new Map<string, ReturnType<typeof session>>();
  return async (workspace: string, root: string, proposal: SetupAction, signal: AbortSignal): Promise<SetupResult> => {
    const form = editor(workspace, root, signal);
    const identity = [form.initial.daemon, workspace, root].join('\n');
    if (proposal.kind === 'browse') {
      const message = identity + '\n\nこの要求元に選択したファイルのパスを返します。参照を許可しますか？';
      const path = await ask(message, proposal.field, signal);
      return (path ? { path } : 'cancel');
    }

    for (const [key, entry] of tickets) {
      if (entry.expires <= Date.now()) {
        tickets.delete(key);
      }
    }
    if (proposal.kind === 'test') {
      const entry = session(workspace, root, proposal);
      const details = (proposal.create ?
        '新規 DB 用にツールと保存先を確認します。' :
        'ucg.exe を実行し、一致するラベルとエンジン名を要求元に返します。');
      const message = [identity, entry.paths, details, '信頼できる場所であることを確認しましたか？'].join('\n\n');
      if (await ask(message, '', signal) !== 'approved') {
        return 'cancel';
      }
      entry.rows = ROWS.parse(await form.submit({ ...entry.request, action: 'test' }));
      if (!proposal.create && !entry.rows.length) {
        return 'mismatch';
      }
      const ticket = randomUUID();
      tickets.set(ticket, entry);
      return { ticket, rows: entry.rows.map((row) => ({ label: row.label, engine: row.engineLabel })) };
    }

    const entry = tickets.get(proposal.ticket);
    if (!entry || entry.root !== root || entry.workspace !== workspace) {
      return 'expired';
    }
    const row = entry.rows.find((item) => item.label === proposal.label);
    if ((!entry.request.create && !row) || (row?.engineLabel && !proposal.engine)) {
      return 'mismatch';
    }
    const message = [
      identity, entry.paths,
      (proposal.previous ? '置換する登録  ' + proposal.previous : '新しい登録'),
      (entry.request.create ? '索引を作成  ' : 'ラベル  ') + proposal.label,
      (row?.engineLabel ? '共有エンジン  ' + row.engineLabel + '\n' + row.engineRoot : ''),
      'このツールを実行し、認証済みクライアント全員に索引とソースを公開します。',
      (proposal.updates ? '全員に索引の更新も許可します。' : '閲覧のみ許可します。'),
      '登録を承認しますか？',
    ].filter(Boolean).join('\n\n');
    if (await ask(message, '', signal) !== 'approved') {
      return 'cancel';
    }
    tickets.delete(proposal.ticket);
    await form.submit({
      ...entry.request, action: 'save', previous: proposal.previous, label: proposal.label,
      readers: proposal.readers, updates: proposal.updates,
      engineLabel: row?.engineLabel ?? '', engineRoot: row?.engineRoot ?? '',
    });
    return 'saved';
  };
}
