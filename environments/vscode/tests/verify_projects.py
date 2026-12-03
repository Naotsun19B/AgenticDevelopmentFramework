"""Validate the generated .vscode files across every migrated UE project."""

import json
import os
import subprocess

BACKSLASH = chr(92)
QUOTE = '"'
# Directory holding the migrated UE projects, e.g. '<drive>/Unreal Projects'.
ROOT = os.environ.get('UE_PROJECTS_ROOT', '')
if not ROOT or not os.path.isdir(ROOT):
    print('Set UE_PROJECTS_ROOT to the directory holding the UE projects to check.')
    raise SystemExit(1)
MARKER = '# BEGIN VS Code (managed by vscode-toolbox setup_vscode.py)'
LEGACY_MARKER = '# BEGIN VS Code (managed by unreal-toolbox setup_vscode.py)'


def strip_jsonc(text):
    out = []
    i = 0
    n = len(text)
    in_string = False
    escaped = False
    while i < n:
        c = text[i]
        if in_string:
            out.append(c)
            if escaped:
                escaped = False
            elif c == BACKSLASH:
                escaped = True
            elif c == QUOTE:
                in_string = False
            i += 1
            continue
        if c == QUOTE:
            in_string = True
            out.append(c)
            i += 1
            continue
        if c == '/' and i + 1 < n and text[i + 1] == '/':
            while i < n and text[i] != '\n':
                i += 1
            continue
        if c == '/' and i + 1 < n and text[i + 1] == '*':
            i += 2
            while i + 1 < n and not (text[i] == '*' and text[i + 1] == '/'):
                i += 1
            i += 2
            continue
        out.append(c)
        i += 1
    return ''.join(out)


def load(path):
    with open(path, encoding='utf-8') as handle:
        return json.loads(strip_jsonc(handle.read()))


def tracked_only_authored(project):
    """git must see exactly the three authored files, never the generated ones."""
    result = subprocess.run(
        ['git', 'status', '--short', '--untracked-files=all'],
        cwd=project, capture_output=True, text=True)
    if result.returncode != 0:
        return 'not a git repo'
    leaked = [line for line in result.stdout.splitlines()
              if '.vscode/' in line
              and not line.rstrip().endswith(('tasks.json', 'settings.json', 'extensions.json'))]
    return 'LEAKED: ' + '; '.join(leaked) if leaked else 'clean'


failures = []
for name in sorted(os.listdir(ROOT)):
    project = os.path.join(ROOT, name)
    vscode = os.path.join(project, '.vscode')
    if not os.path.isdir(vscode) or not os.path.isfile(os.path.join(vscode, 'tasks.json')):
        continue

    problems = []
    try:
        tasks = load(os.path.join(vscode, 'tasks.json'))
        load(os.path.join(vscode, 'settings.json'))
        load(os.path.join(vscode, 'extensions.json'))
    except Exception as error:  # noqa: BLE001 - report and continue
        problems.append('json: {}'.format(error))
        tasks = None

    if tasks:
        labels = [t.get('label') for t in tasks['tasks']]
        for required in ('UE: Build Editor', 'UE: Run Automation Tests',
                         'UE: Regenerate Project Files (VS Code)', 'UE: Show Log (tail)',
                         'Git: Check Diff', 'UE: Verify'):
            if required not in labels:
                problems.append('missing task: ' + required)
        defaults = [i for i in tasks.get('inputs', []) if i['id'] == 'testPattern']
        # A folder above several projects asks the task bar extension instead of holding a default.
        test_prefix = defaults[0].get('default', '(selected project)') if defaults else '?'
        # Every referenced input must be declared.
        declared = {i['id'] for i in tasks.get('inputs', [])}
        blob = json.dumps(tasks)
        for used in set(__import__('re').findall(r'\$\{input:([A-Za-z]+)\}', blob)):
            if used not in declared:
                problems.append('undeclared input: ' + used)
    else:
        test_prefix = '?'

    git_state = tracked_only_authored(project)
    gitignore = os.path.join(project, '.gitignore')
    if git_state == 'not a git repo':
        # setup_vscode.py writes no .gitignore outside git (a Perforce workspace has .p4ignore instead).
        pass
    elif not os.path.isfile(gitignore):
        problems.append('no .gitignore')
    else:
        with open(gitignore, encoding='utf-8') as handle:
            content = handle.read()
        count = content.count(MARKER)
        if count != 1:
            problems.append('gitignore marker count = {}'.format(count))
        if LEGACY_MARKER in content:
            problems.append('legacy gitignore marker left behind')

    if git_state not in ('clean', 'not a git repo'):
        problems.append(git_state)

    status = 'OK ' if not problems else 'NG '
    print('{}{:34} tests={:22} git={}'.format(status, name, test_prefix, git_state))
    for problem in problems:
        print('      - ' + problem)
        failures.append(name)

print()
print('ALL OK' if not failures else 'FAILURES: ' + ', '.join(sorted(set(failures))))
