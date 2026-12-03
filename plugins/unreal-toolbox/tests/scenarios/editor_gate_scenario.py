"""
The running-editor gate in build.py.

The gate decides whether a build may start at all, so the case that matters is
the refusal - and that is the one a live check cannot exercise on a machine with
no editor open. The process lookup is therefore replaced with fixed command
lines, and the matching and the three outcomes are tested directly.
"""
import os
import sys

TOOLBOX = os.path.normpath(os.path.join(os.path.dirname(os.path.abspath(__file__)), '..', '..', 'scripts'))
sys.path.insert(0, TOOLBOX)
import build as B  # noqa: E402

failures = []


def check(label, actual, expected):
    ok = actual == expected
    print(f'{"PASS" if ok else "FAIL"}  {label}: {actual!r}'
          + ('' if ok else f' (expected {expected!r})'))
    if not ok:
        failures.append(label)


# Fixtures, not paths on disk: the lookup is replaced below, so nothing here is
# ever opened. Two projects under one root is what the gate has to tell apart.
PROJECT = r'D:\Unreal Projects\MyGame\MyGame.uproject'
OTHER = r'D:\Unreal Projects\OtherGame\OtherGame.uproject'

EDITOR_ON_PROJECT = (
    r'"C:\Program Files\Epic Games\UE_5.8\Engine\Binaries\Win64\UnrealEditor.exe" '
    r'"D:\Unreal Projects\MyGame\MyGame.uproject"'
)
EDITOR_ON_OTHER = (
    r'"C:\Program Files\Epic Games\UE_5.8\Engine\Binaries\Win64\UnrealEditor.exe" '
    r'"D:\Unreal Projects\OtherGame\OtherGame.uproject"'
)

real_lookup = B.editor_command_lines
try:
    # --- matching ---------------------------------------------------------
    B.editor_command_lines = lambda: []
    check('no editors: allow', B.running_editor_for_project(PROJECT), False)

    B.editor_command_lines = lambda: [EDITOR_ON_OTHER]
    check("another project's editor: allow", B.running_editor_for_project(PROJECT), False)

    B.editor_command_lines = lambda: [EDITOR_ON_PROJECT]
    check('this project: refuse', B.running_editor_for_project(PROJECT) is not False, True)

    B.editor_command_lines = lambda: [EDITOR_ON_OTHER, EDITOR_ON_PROJECT]
    check('found among several', B.running_editor_for_project(PROJECT) is not False, True)

    # Separators and case differ between how the editor was launched and how the
    # cache spells the path; neither may hide a running editor.
    B.editor_command_lines = lambda: [EDITOR_ON_PROJECT.replace('\\', '/').upper()]
    check('spelling differences still match',
          B.running_editor_for_project(PROJECT) is not False, True)

    # --- the undetermined answer is not "no editor" -----------------------
    B.editor_command_lines = lambda: None
    check('lookup failed: undetermined, not False',
          B.running_editor_for_project(PROJECT), None)

    # --- the gate's three outcomes ---------------------------------------
    B.editor_command_lines = lambda: []
    B.check_no_editor_is_running(PROJECT)
    check('gate returns when nothing runs', True, True)

    B.editor_command_lines = lambda: None
    B.check_no_editor_is_running(PROJECT)
    check('gate lets an undetermined answer through', True, True)

    B.editor_command_lines = lambda: [EDITOR_ON_PROJECT]
    exited = None
    try:
        B.check_no_editor_is_running(PROJECT)
    except SystemExit as stop:
        exited = stop.code
    check('gate stops the build with a non-zero code', exited, 1)

    # The other project's editor locks nothing this build writes.
    B.editor_command_lines = lambda: [EDITOR_ON_OTHER]
    exited = None
    try:
        B.check_no_editor_is_running(PROJECT)
    except SystemExit as stop:  # pragma: no cover - only on regression
        exited = stop.code
    check('gate does not stop for an unrelated editor', exited, None)
finally:
    B.editor_command_lines = real_lookup

print()
print('FAILURES:', failures if failures else 'none')
sys.exit(1 if failures else 0)
