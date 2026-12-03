#!/usr/bin/env python3
"""
Lint C++ sources for compiler-agnostic issues that MSVC accepts silently but
Clang -Werror (used by Fab/marketplace builds, and any other Clang-toolchain
UE build) rejects:

  1. -Wcomment              : a "/*" sequence inside a "/* ... */" block comment
  2. -Wtrigraphs            : a trigraph sequence (e.g. "??'" -> '^') in the source
  3. -Wrange-loop-construct : two shapes of range-for loop variable.
                               (a) Over FJsonObject::Values, a loop variable spelled
                               "TPair<FString, ...>" in EITHER form. The element
                               type differs between engine versions: UE 5.7 stores
                               TPair<FString, ...>, UE 5.8 (by default) stores
                               TPair<UE::FSharedString, ...>. A by-value
                               TPair<FString, ...> is a needless copy on 5.7
                               ("creates a copy"); a reference binds a converted
                               temporary on 5.8 ("is always a copy"). No spelled
                               pair type is correct on both, so the loop variable
                               type has to be derived from the container instead
                               (a trait-based alias, or "const auto&").
                               (b) Over any other range, a by-value
                               "const TPair<...>" loop variable, which copies every
                               element. Bind it by reference.
  4. -Wunreachable-code-return: a "return ...;" immediately preceded (skipping only
                               whitespace and comments) by another "return ...;" at
                               the same brace depth. The second return can never
                               execute. A conditional early return followed by a
                               later return at a shallower depth (e.g. an "if"
                               guard) is a different, reachable case and is not
                               flagged, since the two returns sit at different
                               brace depths.

These are source-text (or single-pass, brace-depth-tracked) problems, so they can
be caught without building. Run it over the whole tree (CI / manual) or over an
explicit file list (pre-commit hook, staged files only).

Usage:
  python lint_clang_source_issues.py                 # scan ./Plugins and ./Source recursively
  python lint_clang_source_issues.py <file> [<file>]  # scan the given files/dirs

Exit code 0 = clean, 1 = issues found.
"""

import os
import re
import sys

SOURCE_EXTENSIONS = (".h", ".hpp", ".inl", ".cpp", ".cc")

# Directories that are never first-party UE C++ source: UBT/vendor/VCS output and
# bundled third-party packages. None of these are compiled by UBT itself, so
# findings in them are not actionable (and, for vendored code not written to this
# repo's coding standard, can be outright false positives -- see
# find_unreachable_duplicate_return's docstring for the braceless-if case this
# excludes in practice, e.g. a pywin32 header under a Python .venv).
EXCLUDED_DIR_NAMES = {
    ".git", ".venv", "venv", "node_modules",
    "Binaries", "Intermediate", "Saved", "DerivedDataCache",
}

# Trigraph third characters, per the C/C++ standard: ??= ??( ??/ ??) ??' ??< ??! ??> ??-
TRIGRAPH_TAILS = set("=(/)'<>!-")

# A range-for over a member named "Values" (FJsonObject's key/value map) whose loop
# variable spells out an FString-keyed pair, by value OR by reference.
#
# Both forms are flagged on purpose. This rule used to flag only the reference form and
# recommended dropping the "&", on the strength of a UE 5.8-only verification. That
# advice is exactly wrong on UE 5.7, where Values is TMap<FString, ...> and the by-value
# form is the one Clang rejects -- a Fab submission failed on 5.7 at 18 such loops
# after a codebase had followed that advice everywhere. The element type moved between engine
# versions, so any spelled pair type is wrong on one of them.
RANGE_LOOP_JSON_VALUES_PATTERN = re.compile(
    r"for\s*\(\s*const\s+TPair\s*<\s*FString\s*,[^\n]*?>\s*&?\s*\w+\s*:[^\n]*?(?:->|\.)Values\s*\)"
)

# Any other range-for whose loop variable is a by-value "const TPair<...>". The element
# a map yields is already that pair, so the loop copies every element for nothing. Kept
# separate from the rule above: here a reference is the fix on every engine version.
RANGE_LOOP_BY_VALUE_PAIR_PATTERN = re.compile(
    r"for\s*\(\s*const\s+TPair\s*<[^\n]*?>\s+\w+\s*:"
)


def find_block_comment_nested_open(text):
    """Yield 1-based line numbers where a "/*" appears inside an open block comment.

    Mirrors what -Wcomment flags. A minimal C++ lexer state machine is used so that
    "/*" inside strings, char literals, or line comments is not misreported.
    """
    results = []
    line = 1
    index = 0
    length = len(text)
    state = "normal"  # normal | line_comment | block_comment | string | char
    while index < length:
        char = text[index]
        pair = text[index:index + 2]

        if char == "\n":
            line += 1
            if state == "line_comment":
                state = "normal"
            index += 1
            continue

        if state == "normal":
            if pair == "//":
                state = "line_comment"
                index += 2
                continue
            if pair == "/*":
                state = "block_comment"
                index += 2
                continue
            if char == '"':
                state = "string"
                index += 1
                continue
            if char == "'":
                state = "char"
                index += 1
                continue
            index += 1
            continue

        if state == "block_comment":
            if pair == "*/":
                state = "normal"
                index += 2
                continue
            if pair == "/*":
                results.append(line)
                index += 2
                continue
            index += 1
            continue

        if state == "string":
            if char == "\\":
                index += 2
                continue
            if char == '"':
                state = "normal"
            index += 1
            continue

        if state == "char":
            if char == "\\":
                index += 2
                continue
            if char == "'":
                state = "normal"
            index += 1
            continue

        # line_comment: consume until newline (handled above)
        index += 1

    return results


def find_trigraphs(text):
    """Yield 1-based line numbers containing a trigraph sequence."""
    results = []
    line = 1
    index = 0
    length = len(text)
    while index < length:
        char = text[index]
        if char == "\n":
            line += 1
            index += 1
            continue
        if char == "?" and index + 2 < length and text[index + 1] == "?" and text[index + 2] in TRIGRAPH_TAILS:
            results.append(line)
            index += 3
            continue
        index += 1
    return results


def find_range_loop_construct(text):
    """Yield (line, message) for range-for loops flagged by -Wrange-loop-construct.

    Heuristic, single-line. A loop over FJsonObject "Values" that spells an
    FString-keyed pair is reported with the version-difference message whatever its
    form; any other by-value "const TPair<...>" loop is reported as a needless copy.
    A line is reported once, under the first rule it matches. See the two patterns
    above for the rationale.
    """
    results = []
    for line_number, line in enumerate(text.splitlines(), start=1):
        if RANGE_LOOP_JSON_VALUES_PATTERN.search(line):
            results.append(
                (
                    line_number,
                    "TPair<FString, ...> over FJsonObject::Values: its element type differs between "
                    "UE 5.7 (FString key) and UE 5.8 (UE::FSharedString key), so a by-value pair is a "
                    "needless copy on 5.7 and a reference binds a temporary on 5.8. Derive the loop "
                    "variable type from the container instead of spelling the pair.",
                )
            )
        elif RANGE_LOOP_BY_VALUE_PAIR_PATTERN.search(line):
            results.append(
                (
                    line_number,
                    "by-value 'const TPair<...>' loop variable copies every element; bind it by reference ('&')",
                )
            )
    return results


def find_unreachable_duplicate_return(text):
    """Yield 1-based line numbers of a "return ...;" that is unreachable because the
    immediately preceding statement (skipping only whitespace and comments) at the
    same brace depth is itself a "return ...;".

    Mirrors what -Wunreachable-code-return flags for the common "return
    Builder().Chain(Cache); return Cache;" mistake (a leftover return after a
    builder call that already returns). A conditional early return followed by a
    later return separated by a closing "}" (an "if" guard, e.g.
    "if (X) { return A; } return B;") is a different, reachable case and is
    correctly NOT matched, since the two returns end up at different brace depths.
    Code paths split across preprocessor branches (#if / #else / #endif) are also
    not matched, since the depth-based tracking only looks at brace nesting, not
    preprocessor conditionals, and any non-whitespace/non-comment text (including a
    "#" directive) between the two returns invalidates the pairing.

    A braceless single-statement body ("if (X) return A;" without "{}") does not
    introduce a new brace depth, so it is instead recognised by checking whether the
    "return" keyword is immediately preceded (skipping whitespace) by ")" -- such a
    return is conditional and is never used as the "prior statement" for flagging a
    later return, even though it sits at the same depth. This repo's own coding
    standard requires braces on every "if" body, so this mainly guards against
    false positives when this lint is reused on codebases that don't.

    A return expression can itself contain statements: a lambda body
    ("return [this]() { Count++; return bAlive; };") or a lambda passed as an
    argument ("return AnyOf(Items, [](int X) { Log(); return X > 0; });"). A ";"
    inside the brackets of a return expression therefore does not end the return
    statement. Every "{" saves the enclosing statement context (whether a return
    is open, and how many "(" / "[" it has open) and starts a fresh one, and the
    matching "}" restores it, so a lambda body is scanned as its own scope and the
    outer return closes only at the ";" that sits outside all of its brackets.
    Without this, the first ";" in a lambda body would close the outer return,
    the lambda's own "return" would be misreported as unreachable, and a genuine
    duplicate return after the lambda would be missed.

    This is a heuristic, single-pass character scan (not a real preprocessor/parser).
    Brackets left unbalanced by a macro or a preprocessor branch can keep a return
    open longer than it really is; the damage is confined to the enclosing block,
    since its closing "}" restores the context saved at its "{".
    """
    results = []
    line = 1
    index = 0
    length = len(text)
    state = "normal"  # normal | line_comment | block_comment | string | char
    depth = 0
    # last_return_line[d]: 1-based line number of the most recently closed return
    # statement's terminating ";" at brace depth d, if that return is still the
    # last statement seen at depth d (any other statement, or entering/leaving a
    # nested block, clears the entry).
    last_return_line = {}
    in_return = False
    in_return_is_conditional = False
    # Number of "(" / "[" opened since the current return keyword (in the current
    # brace context). A ";" closes the return only when this is zero.
    return_bracket_depth = 0
    # One entry per open "{": the statement context of the enclosing scope, as
    # (in_return, in_return_is_conditional, return_bracket_depth), restored at "}".
    saved_contexts = []

    def is_identifier_char(character):
        return character.isalnum() or character == "_"

    def preceding_non_whitespace_char(pos):
        # Scan backward from pos (exclusive) over spaces/tabs/newlines only; comments
        # immediately before a statement are rare enough in practice that skipping
        # them too would add complexity for little extra precision.
        scan = pos - 1
        while scan >= 0 and text[scan] in " \t\r\n":
            scan -= 1
        return text[scan] if scan >= 0 else ""

    while index < length:
        char = text[index]
        pair = text[index:index + 2]

        if char == "\n":
            line += 1
            if state == "line_comment":
                state = "normal"
            index += 1
            continue

        if state == "normal":
            if pair == "//":
                state = "line_comment"
                index += 2
                continue
            if pair == "/*":
                state = "block_comment"
                index += 2
                continue
            if char == '"':
                state = "string"
                index += 1
                continue
            if char == "'":
                state = "char"
                index += 1
                continue
            if char == "{":
                saved_contexts.append((in_return, in_return_is_conditional, return_bracket_depth))
                in_return = False
                in_return_is_conditional = False
                return_bracket_depth = 0
                depth += 1
                last_return_line.pop(depth, None)
                index += 1
                continue
            if char == "}":
                last_return_line.pop(depth, None)
                depth = max(depth - 1, 0)
                if saved_contexts:
                    in_return, in_return_is_conditional, return_bracket_depth = saved_contexts.pop()
                else:
                    # Unbalanced "}" (e.g. split across preprocessor branches).
                    in_return = False
                    in_return_is_conditional = False
                    return_bracket_depth = 0
                index += 1
                continue
            if in_return and char in "([":
                return_bracket_depth += 1
                index += 1
                continue
            if in_return and char in ")]":
                return_bracket_depth = max(return_bracket_depth - 1, 0)
                index += 1
                continue
            if (
                not in_return
                and text[index:index + 6] == "return"
                and (index == 0 or not is_identifier_char(text[index - 1]))
                and (index + 6 >= length or not is_identifier_char(text[index + 6]))
            ):
                if last_return_line.get(depth) is not None:
                    results.append(line)
                # A "return" immediately preceded by ")" (skipping whitespace) is the
                # braceless single-statement body of "if (...)" / "while (...)" /
                # "for (...)" -- it executes conditionally, so it must not be treated
                # as an unconditional prior statement for a LATER return at this same
                # depth (this repo's own coding standard requires braces on every "if"
                # body, so this only matters for other codebases / vendored headers).
                in_return_is_conditional = preceding_non_whitespace_char(index) == ")"
                in_return = True
                return_bracket_depth = 0
                index += 6
                continue
            if char == ";":
                if in_return and return_bracket_depth > 0:
                    # Inside the brackets of the return expression; not its end.
                    index += 1
                    continue
                if in_return:
                    if not in_return_is_conditional:
                        last_return_line[depth] = line
                    else:
                        last_return_line.pop(depth, None)
                    in_return = False
                else:
                    last_return_line.pop(depth, None)
                index += 1
                continue
            if not in_return and char not in " \t\r":
                # Any other real code token means the last statement at this depth
                # was not a (complete) return statement.
                last_return_line.pop(depth, None)
            index += 1
            continue

        if state == "block_comment":
            if pair == "*/":
                state = "normal"
                index += 2
                continue
            index += 1
            continue

        if state == "string":
            if char == "\\":
                index += 2
                continue
            if char == '"':
                state = "normal"
            index += 1
            continue

        if state == "char":
            if char == "\\":
                index += 2
                continue
            if char == "'":
                state = "normal"
            index += 1
            continue

        index += 1

    return results


def iter_source_files(paths):
    for path in paths:
        if os.path.isdir(path):
            for root, dirs, files in os.walk(path):
                dirs[:] = [d for d in dirs if d not in EXCLUDED_DIR_NAMES]
                for name in files:
                    if name.endswith(SOURCE_EXTENSIONS):
                        yield os.path.join(root, name)
        elif path.endswith(SOURCE_EXTENSIONS):
            yield path


def lint_file(file_path):
    try:
        with open(file_path, "r", encoding="utf-8", errors="replace") as handle:
            text = handle.read()
    except OSError:
        return []

    findings = []
    for line_number in find_block_comment_nested_open(text):
        findings.append((line_number, "-Wcomment", "'/*' within a block comment"))
    for line_number in find_trigraphs(text):
        findings.append((line_number, "-Wtrigraphs", "trigraph sequence (e.g. \"??'\")"))
    for line_number, message in find_range_loop_construct(text):
        findings.append((line_number, "-Wrange-loop-construct", message))
    for line_number in find_unreachable_duplicate_return(text):
        findings.append(
            (
                line_number,
                "-Wunreachable-code-return",
                "unreachable: the previous statement at this scope already returned",
            )
        )
    return findings


def main():
    args = sys.argv[1:]
    if args:
        targets = args
    else:
        # Covers both plugin-only repos (Plugins/) and game projects (Source/);
        # iter_source_files silently skips whichever one doesn't exist.
        targets = ["Plugins", "Source"]

    total = 0
    for file_path in iter_source_files(targets):
        for line_number, rule, message in sorted(lint_file(file_path)):
            display = file_path.replace("\\", "/")
            print(f"{display}:{line_number}: [{rule}] {message}")
            total += 1

    if total > 0:
        print(f"\nClang-source lint failed: {total} issue(s). "
              f"These fail a Clang -Werror build (e.g. Fab/marketplace) even though "
              f"MSVC accepts them silently.", file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())
