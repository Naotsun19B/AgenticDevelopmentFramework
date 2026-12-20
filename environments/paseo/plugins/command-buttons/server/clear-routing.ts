import { baseProviderId } from '../shared/vendored-modules/provider-aliases/providers';
import { CLEAR_COMMAND_NAME } from '../shared/vendored-modules/command-buttons/command-lines';

/** Only known patches support a local clear. Keep the legacy Codex ID for existing chats. */
export function hasPatchedClear(provider: string): boolean {
  return provider === 'antigravity-custom' || provider === 'codex-custom' || provider === 'codex-custom-keep-history';
}

/** Whether the clear pill can keep the current Paseo agent. */
export function canClearInPlace(provider: string): boolean {
  return baseProviderId(provider) === 'claude' || hasPatchedClear(provider);
}

/** Claude advertises its own clear command. Other variants may lack the patch. */
export function shouldKeepClear(provider: string, names: ReadonlySet<string>): boolean {
  return hasPatchedClear(provider) || (baseProviderId(provider) === 'claude' && names.has(CLEAR_COMMAND_NAME));
}

/** Let the provider persist the new session before dispatching the first skill. Later skills still get separate turns. */
export function promptsForOffer(provider: string, lines: readonly string[]): readonly string[] {
  if (!hasPatchedClear(provider) || lines[0] !== `/${CLEAR_COMMAND_NAME}` || lines.length < 2) {
    return lines;
  }

  return [lines.slice(0, 2).join('\n'), ...lines.slice(2)];
}
