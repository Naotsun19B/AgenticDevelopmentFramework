"""
-Wrange-loop-construct rule in lint_clang_source_issues.py.

The rule used to flag only a REFERENCE to TPair<FString, ...> over FJsonObject::Values
and told the author to drop the '&'. That was verified against UE 5.8 alone. On UE 5.7,
where Values is TMap<FString, ...>, the by-value form it pushed everyone towards is the
one Clang rejects, and a Fab submission failed on it. These cases pin down that neither
spelled form passes any more, while the forms that are correct on every engine do.
"""
import os
import sys

TOOLBOX = os.path.normpath(os.path.join(os.path.dirname(os.path.abspath(__file__)), '..', '..', 'scripts'))
sys.path.insert(0, TOOLBOX)
import lint_clang_source_issues as L  # noqa: E402

failures = []


def check(label, actual, expected):
    ok = actual == expected
    print(f'{"PASS" if ok else "FAIL"}  {label}: {actual!r}' + ('' if ok else f' (expected {expected!r})'))
    if not ok:
        failures.append(label)


def verdict(loop_line):
    """'values', 'by-value' or None for a single loop header placed inside a function."""
    findings = L.find_range_loop_construct('void F()\n{\n\t' + loop_line + ' {}\n}\n')
    if not findings:
        return None
    message = findings[0][1]
    return 'values' if 'FJsonObject::Values' in message else 'by-value'


# --- FJsonObject::Values: every spelled FString-keyed pair is wrong on some engine ---
check('by-value pair over Values (fails on UE 5.7)',
      verdict('for (const TPair<FString, TSharedPtr<FJsonValue>> Pair : Obj->Values)'), 'values')
check('reference pair over Values (fails on UE 5.8)',
      verdict('for (const TPair<FString, TSharedPtr<FJsonValue>>& Pair : Obj->Values)'), 'values')
check('reference with the & next to the name',
      verdict('for (const TPair<FString, TSharedPtr<FJsonValue>> &Pair : Obj->Values)'), 'values')
check('member access through "." rather than "->"',
      verdict('for (const TPair<FString, TSharedPtr<FJsonValue>> Pair : JsonObject.Values)'), 'values')

# --- forms that are correct on every engine are left alone ---------------------
check('type derived from the container (alias)',
      verdict('for (UAIP::Core::FJsonObjectValuesEntry Pair : Obj->Values)'), None)
check('const auto& over Values',
      verdict('for (const auto& Pair : Obj->Values)'), None)

# --- any other map: a by-value pair is a plain needless copy --------------------
check('by-value pair over an ordinary map',
      verdict('for (const TPair<FString, FArtifactMeta> Entry : ArtifactMetaById)'), 'by-value')
check('reference pair over an ordinary map',
      verdict('for (const TPair<FString, FArtifactMeta>& Entry : ArtifactMetaById)'), None)
check('a loop that is not over a pair at all',
      verdict('for (const FString& Name : Names)'), None)

# --- one finding per line, under the more specific rule -------------------------
findings = L.find_range_loop_construct(
    'void F()\n{\n\tfor (const TPair<FString, TSharedPtr<FJsonValue>> Pair : Obj->Values) {}\n}\n'
)
check('a Values loop is reported once, not also as a by-value pair', len(findings), 1)

print()
print('FAILURES:', failures if failures else 'none')
sys.exit(1 if failures else 0)
