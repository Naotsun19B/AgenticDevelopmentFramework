"""
--extra-arg in automation_test.py: extra arguments land at the very end of the
UnrealEditor-Cmd command line, in the order given. Exercises
build_editor_command() and the argparse surface without a real editor.
"""
import os
import subprocess
import sys

TOOLBOX = os.path.normpath(os.path.join(os.path.dirname(os.path.abspath(__file__)), '..', '..', 'scripts'))
sys.path.insert(0, TOOLBOX)
import automation_test as A  # noqa: E402

failures = []


def check(label, actual, expected):
    ok = actual == expected
    print(f'{"PASS" if ok else "FAIL"}  {label}: {actual!r}' + ('' if ok else f' (expected {expected!r})'))
    if not ok:
        failures.append(label)


base = A.build_editor_command('ed.exe', 'p.uproject', 'e', 'R')
check('no extra args: ends with TestExit', base[-1], '-TestExit=Automation Test Queue Empty')
check('no extra args: unchanged length', len(base), 10)

with_null = A.build_editor_command('ed.exe', 'p.uproject', 'e', 'R', True, None)
check('null_rhi only: NullRHI last', with_null[-1], '-NullRHI')

extra = A.build_editor_command('ed.exe', 'p.uproject', 'e', 'R', False, ['-a', '-b=1'])
check('extra args appended in order', extra[len(base):], ['-a', '-b=1'])
check('extra args keep the prefix intact', extra[:len(base)], base)

both = A.build_editor_command('ed.exe', 'p.uproject', 'e', 'R', True, ['-a'])
check('extra args come after NullRHI', both[-2:], ['-NullRHI', '-a'])

empty = A.build_editor_command('ed.exe', 'p.uproject', 'e', 'R', False, [])
check('empty extra list adds nothing', empty, base)

# argparse surface: run main() far enough to parse, via a stub that captures args.
script = os.path.join(TOOLBOX, 'automation_test.py')
r = subprocess.run([sys.executable, script, '--test', 'X', '--extra-arg', '-foo'],
                   capture_output=True, text=True)
check('space form with leading dash is rejected (exit 2)', r.returncode, 2)

import argparse  # noqa: E402
captured = {}
orig = A.ensure_cache


def stop(_root):
    raise SystemExit(99)


A.ensure_cache = stop
saved_argv = sys.argv
try:
    sys.argv = ['automation_test.py', '--test', 'X', '--extra-arg=-foo', '--extra-arg=-bar=2']
    try:
        A.main()
    except SystemExit as e:
        check('= form parses and reaches ensure_cache', e.code, 99)
finally:
    A.ensure_cache = orig
    sys.argv = saved_argv

print()
print('FAILURES:', failures if failures else 'none')
sys.exit(1 if failures else 0)
