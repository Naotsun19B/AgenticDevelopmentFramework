import { baseProviderId } from '../shared/vendored-modules/provider-aliases/providers';
import { CLEAR_COMMAND_NAME } from './vendored-modules/command-buttons/command-lines';

/** The patched provider exposes only skills in its command list. Keep its legacy ID for existing chats. */
export function hasCodexClear(provider: string): boolean {
  return provider === 'codex-custom' || provider === 'codex-custom-keep-history';
}

/** Whether the clear pill can keep the current Paseo agent. */
export function canClearInPlace(provider: string): boolean {
  return baseProviderId(provider) === 'claude' || hasCodexClear(provider);
}

/** Claude advertises its own clear command. Other Codex variants may lack the patch. */
export function shouldKeepClear(provider: string, names: ReadonlySet<string>): boolean {
  return hasCodexClear(provider) || (baseProviderId(provider) === 'claude' && names.has(CLEAR_COMMAND_NAME));
}

/** Let Codex persist the new thread before dispatching the first skill. Later skills still get separate turns. */
export function promptsForOffer(provider: string, lines: readonly string[]): readonly string[] {
  if (!hasCodexClear(provider) || lines[0] !== `/${CLEAR_COMMAND_NAME}` || lines.length < 2) {
    return lines;
  }

  return [lines.slice(0, 2).join('\n'), ...lines.slice(2)];
}
