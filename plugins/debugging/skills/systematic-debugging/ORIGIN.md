# Origin

This skill is an ADF rewrite of the `skills/systematic-debugging` directory of the
[superpowers](https://github.com/obra/superpowers) repository by Jesse Vincent. The original is distributed
under the MIT License; the license text and the copyright notice are in `LICENSE.txt`.

## What comes from the original

- The name, and the principle that no fix is proposed before the root cause is found.
- Tracing a bad value back to where it first went wrong, comparing with a working example, testing one
  hypothesis at a time, and having a failing test before the fix.
- Stopping after three failed fixes to question the design.

## What ADF changed

- The text was rewritten in Japanese, and the four phases were replaced with seven steps (0 to 6).
- Added: deciding what kind of request it is, checking that the observation is genuine, deciding whether the
  product, the test, the environment or a dependency is at fault, the behavior inside the workflow pack, a
  short path for errors that name their own cause, and the form of the report.
- What is specific to one field lives in the pack of that field (for Unreal Engine, `references/debugging.md` of
  the unreal-toolbox pack), and is ADF's own.
- Removed the supporting files `root-cause-tracing.md`, `defense-in-depth.md`, `condition-based-waiting.md`,
  `condition-based-waiting-example.ts` and `find-polluter.sh`. The points still needed are in `SKILL.md`.
