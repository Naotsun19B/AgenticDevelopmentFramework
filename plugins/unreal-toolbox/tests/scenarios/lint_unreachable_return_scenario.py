"""
-Wunreachable-code-return rule in lint_clang_source_issues.py.

The rule used to treat the first ";" after a "return" as the end of that return
statement. A return expression that holds a lambda body has its own ";" inside the
braces, so the outer return was closed too early: the lambda's own "return" was
reported as unreachable (a false positive), and a real duplicate return after the
lambda went unreported (a false negative). These cases pin down that a ";" inside
the brackets of a return expression no longer ends it, while the genuine duplicate
and every documented non-match keep their verdicts.
"""
import os
import sys
from typing import Final

# Scripts directory of the plugin source, so the test exercises the edited copy
# rather than the installed cache.
TOOLBOX: Final = os.path.normpath(os.path.join(os.path.dirname(os.path.abspath(__file__)), '..', '..', 'scripts'))
sys.path.insert(0, TOOLBOX)
import lint_clang_source_issues as lint  # noqa: E402

# Labels of the checks that did not produce the expected value.
failures: list[str] = []


def check(label: str, actual: list[int], expected: list[int]) -> None:
    """Print a PASS / FAIL line for one case and record the label on failure."""
    is_ok = actual == expected
    suffix = ('' if is_ok else f' (expected {expected!r})')
    print(f'{"PASS" if is_ok else "FAIL"}  {label}: {actual!r}' + suffix)
    if not is_ok:
        failures.append(label)


def flagged(body_lines: list[str]) -> list[int]:
    """1-based line numbers flagged for a function whose body is the given lines.

    The body starts on line 3 ("auto F()" is line 1, "{" is line 2).
    """
    text = 'auto F()\n{\n' + ''.join('\t' + body_line + '\n' for body_line in body_lines) + '}\n'
    return lint.find_unreachable_duplicate_return(text)


# --- a lambda body inside a return expression is not the end of that return ------
check('lambda with several statements returned (was a false positive)',
      flagged(['return [this](int A) -> bool { CallCount++; return bControllerAlive; };']), [])
check('lambda whose body is a single return',
      flagged(['return [](int A) { return A; };']), [])
check('lambda passed as an argument inside the return expression',
      flagged(['return Algo::AnyOf(Items, [](int X) { Log(X); return X > 0; });']), [])
check('multi-line lambda body returned',
      flagged(['return [this]()', '{', '\tCallCount++;', '\treturn bControllerAlive;', '};']), [])

# --- genuine duplicates are still reported --------------------------------------
check('plain duplicate return',
      flagged(['return 1;', 'return 2;']), [4])
check('duplicate after a returned multi-statement lambda (was missed)',
      flagged(['return [](int A) { Foo(); return A; };', 'return nullptr;']), [4])
check('duplicate after a returned single-return lambda (was missed)',
      flagged(['return [](int A) { return A; };', 'return nullptr;']), [4])
check('duplicate inside a lambda body that is itself returned',
      flagged(['return []() { return 1; return 2; };']), [3])
check('duplicate after a braced-init return',
      flagged(['return { A, B };', 'return {};']), [4])
check('duplicate separated by a comment only',
      flagged(['return 1;', '// leftover', 'return 2;']), [5])

# --- documented non-matches stay unflagged ------------------------------------
check('if guard followed by a later return',
      flagged(['if (X) { return A; }', 'return B;']), [])
check('braceless if followed by a later return',
      flagged(['if (X) return A;', 'return B;']), [])
check('returns split across preprocessor branches',
      flagged(['#if WITH_EDITOR', 'return A;', '#else', 'return B;', '#endif']), [])
check('a statement between two returns',
      flagged(['return A;', 'Foo();', 'return B;']), [])
check('";" inside a string in the return expression',
      flagged(['return FString(TEXT("a; b"));', 'Foo();', 'return B;']), [])
check('lambda assigned (not returned) then a single return',
      flagged(['auto L = [](int A) { Foo(); return A; };', 'return L;']), [])

print()
print('FAILURES:', (failures if failures else 'none'))
sys.exit(1 if failures else 0)
