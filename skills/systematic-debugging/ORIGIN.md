# Origin

This skill comes from the `skills/systematic-debugging` directory of the
[superpowers](https://github.com/obra/superpowers) repository by Jesse Vincent. It is distributed under the
MIT License; the license text and the copyright notice are in `LICENSE.txt`.

## Changes from the original

- `SKILL.md` was shortened: the overview and "When to Use" sections were condensed, and the "Iron Law",
  "Common Rationalizations" and "Real-World Impact" sections were removed, together with the references to
  other skills of the original repository. The `license` field was added to the frontmatter.
- `root-cause-tracing.md`: the path in the sample error message was replaced with a neutral one.
- `root-cause-tracing.md` and the usage comment of `find-polluter.sh`: the script is run as
  `bash find-polluter.sh` instead of `./find-polluter.sh`, so that it does not depend on the file's executable bit.
- The authoring records of the original (`CREATION-LOG.md` and the `test-*.md` pressure scenarios) are not
  included. They document how the skill was written and are not read when the skill is used.
