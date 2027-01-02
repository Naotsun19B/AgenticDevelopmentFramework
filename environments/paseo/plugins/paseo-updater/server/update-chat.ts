// Creates the chat that prepares an update, in the workspace of the framework's own checkout.

import { resolve } from 'node:path';

import type { PluginServerContext } from '@getpaseo/plugin/server';

import { newChatDefaultForStart } from './vendored-modules/new-chat-defaults/store';

type PaseoClient = PluginServerContext['paseo'];

/** The provider that prepares updates. */
const PROVIDER = 'claude';

const WORKSPACE_PAGE_LIMIT = 200;

/** The instructions of the chat. The procedure itself is in the guide, next to the tools it uses. */
export function updatePrompt(version: string): string {
  return (
    `Paseo v${version} への更新を準備してください。Paseo の更新通知のインストールボタンから始まった依頼です。\n\n` +
    '`environments/paseo/updater/README.md` の「更新を準備する手順」を最初に読み、そのとおりに進めてください。' +
    '隔離環境での検査と必要な修正までを行い、合格したら `ready` を実行します。' +
    '本番の Paseo の停止・インストール・起動は自分で行わず、`ready` が登録する切替スクリプトに任せてください。'
  );
}

/** Whether two folder paths name the same folder; letter case does not count on Windows. */
function isSameFolder(left: string, right: string): boolean {
  return resolve(left).toLowerCase() === resolve(right).toLowerCase();
}

/** The workspace on the folder itself, created when there is none. */
async function workspaceIdOf(paseo: PaseoClient, directory: string): Promise<string> {
  let cursor: string | undefined;
  do {
    const listing = await paseo.workspaces.list({ page: { limit: WORKSPACE_PAGE_LIMIT, cursor } });
    const existing = listing.entries.find((workspace) => (
      !workspace.archivingAt &&
      isSameFolder(workspace.workspaceDirectory ?? workspace.projectRootPath, directory)
    ));
    if (existing !== undefined) {
      return existing.id;
    }

    cursor = listing.pageInfo.nextCursor ?? undefined;
  } while (cursor !== undefined);

  return (await paseo.workspaces.create({ source: { kind: 'directory', path: directory } })).id;
}

async function defaultModelOf(paseo: PaseoClient, directory: string): Promise<string> {
  const listing = await paseo.providers.listModels(PROVIDER, { cwd: directory });
  const selectable = (listing.models ?? []).filter((model) => model.isSelectable !== false);
  const model = selectable.find((candidate) => candidate.isDefault === true) ?? selectable[0];
  if (model === undefined) {
    throw new Error(listing.error ?? `The provider ${PROVIDER} offers no model.`);
  }

  return model.id;
}

/** Starts the chat and returns its ID. */
export async function startUpdateChat(paseo: PaseoClient, repository: string, version: string): Promise<string> {
  const [workspaceId, model] = await Promise.all([
    workspaceIdOf(paseo, repository),
    defaultModelOf(paseo, repository),
  ]);
  const choice = newChatDefaultForStart(PROVIDER);
  const agent = await paseo.workspaces.ref(workspaceId).agents.create({
    config: {
      provider: `${PROVIDER}/${model}`,
      modeId: choice.modeId ?? undefined,
      thinkingOptionId: choice.thinkingOptionId ?? undefined,
    },
    title: `Paseo v${version}`,
    prompt: updatePrompt(version),
  });
  return agent.id;
}
