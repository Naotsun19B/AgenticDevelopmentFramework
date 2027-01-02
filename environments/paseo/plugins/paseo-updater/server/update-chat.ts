// Creates the chat that prepares an update, in the workspace of the framework's own checkout.

import { resolve } from 'node:path';

import type { PluginServerContext } from '@getpaseo/plugin/server';

import type { UpdateProvider } from '../shared/contracts';
import type { UpdaterSettings } from './update-state';
import { newChatDefaultForStart } from './vendored-modules/new-chat-defaults/store';
import { baseProviderId, newChatProviders } from './vendored-modules/provider-aliases/providers';

type PaseoClient = PluginServerContext['paseo'];

/** An AI that can prepare an update, with the integration that runs its chats. */
interface ProviderChoice extends UpdateProvider {
  // Paseo's own provider ID, such as `codex-custom`.
  providerId: string;
}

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

/** What the chat of a rehearsal is asked. It proves that the chat starts, and changes nothing. */
const REHEARSAL_PROMPT = 'This is a test of the Paseo updater. Use no tools. Reply with OK and nothing else.';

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

/** The AIs that can start a chat now, one for each command line tool. */
export async function providerChoices(paseo: PaseoClient): Promise<ProviderChoice[]> {
  const { entries } = await paseo.providers.snapshot();
  const usable = entries.filter((entry) => entry.status !== 'error');
  return newChatProviders(usable).map(({ provider, label, entry }) => (
    { id: provider, label, providerId: entry.provider }
  ));
}

/** The chosen AI while it is available, else the first one, or undefined when there is none. */
export function chosenProvider<TChoice extends UpdateProvider>(
  choices: readonly TChoice[],
  saved: string | null,
): TChoice | undefined {
  const savedId = (saved === null ? null : baseProviderId(saved));
  return choices.find((choice) => choice.id === savedId) ?? choices[0];
}

async function defaultModelOf(paseo: PaseoClient, providerId: string, directory: string): Promise<string> {
  const listing = await paseo.providers.listModels(providerId, { cwd: directory });
  const selectable = (listing.models ?? []).filter((model) => model.isSelectable !== false);
  const model = selectable.find((candidate) => candidate.isDefault === true) ?? selectable[0];
  if (model === undefined) {
    throw new Error(listing.error ?? `The provider ${providerId} offers no model.`);
  }

  return model.id;
}

/** Starts the chat and returns its ID. */
export async function startUpdateChat(
  paseo: PaseoClient,
  { repository, provider, isRehearsal }: Readonly<UpdaterSettings>,
  version: string,
): Promise<string> {
  const choice = chosenProvider(await providerChoices(paseo), provider);
  if (choice === undefined) {
    throw new Error('PASEO_UPDATER_NO_PROVIDER');
  }

  const [workspaceId, model] = await Promise.all([
    workspaceIdOf(paseo, repository),
    defaultModelOf(paseo, choice.providerId, repository),
  ]);
  const defaults = newChatDefaultForStart(choice.id);
  const agent = await paseo.workspaces.ref(workspaceId).agents.create({
    config: {
      provider: `${choice.providerId}/${model}`,
      modeId: defaults.modeId ?? undefined,
      thinkingOptionId: defaults.thinkingOptionId ?? undefined,
    },
    title: `Paseo v${version}`,
    prompt: (isRehearsal ? REHEARSAL_PROMPT : updatePrompt(version)),
  });
  return agent.id;
}
