"""
Choosing the target, configuration and platform in build.py.

The helpers are tested directly. main() is then run in-process with the compiler
call, the cache lookup and coordination stubbed out, to see which Build.bat command
line each set of options produces, which combinations are refused before anything
starts, and that only an editor target waits on the running-editor check.
"""
import json
import os
import sys
import tempfile
from collections.abc import Callable
from typing import Final

TOOLBOX: Final = os.path.normpath(os.path.join(os.path.dirname(os.path.abspath(__file__)), '..', '..', 'scripts'))
sys.path.insert(0, TOOLBOX)
import build as build_script  # noqa: E402

failures: list[str] = []


def check(label: str, actual: object, expected: object) -> None:
    """Print one PASS/FAIL line and remember the label of a failure."""
    is_ok = actual == expected
    print(f'{"PASS" if is_ok else "FAIL"}  {label}: {actual!r}'
          + ('' if is_ok else f' (expected {expected!r})'))
    if not is_ok:
        failures.append(label)


# --- helpers -------------------------------------------------------------------

check('configuration: any case', build_script.parse_configuration('shipping'), 'Shipping')
check('configuration: DebugGame', build_script.parse_configuration('debuggame'), 'DebugGame')
check('target type: any case', build_script.parse_target_type('server'), 'Server')
try:
    build_script.parse_configuration('Release')
    check('configuration: unknown is refused', 'accepted', 'refused')
except Exception:
    check('configuration: unknown is refused', 'refused', 'refused')
try:
    build_script.parse_identifier("Game'; rm")
    check('identifier: quote is refused', 'accepted', 'refused')
except Exception:
    check('identifier: quote is refused', 'refused', 'refused')

check('powershell quoting doubles quotes', build_script.quote_powershell_argument("-Define=A'B"), "'-Define=A''B'")

UPROJECT: Final = 'D:/Projects/MyGame/MyGame.uproject'
check('default: cached target', build_script.resolve_build_target('CustomEditor', UPROJECT, None, None), 'CustomEditor')
check('default: <Project>Editor', build_script.resolve_build_target('', UPROJECT, None, None), 'MyGameEditor')
check('type Game', build_script.resolve_build_target('CustomEditor', UPROJECT, None, 'Game'), 'MyGame')
check('type Server', build_script.resolve_build_target('', UPROJECT, None, 'Server'), 'MyGameServer')
check('explicit name wins', build_script.resolve_build_target('CustomEditor', UPROJECT, 'Other', None), 'Other')

check('editor by type', build_script.is_editor_target('MyGame', 'Editor'), True)
check('game by type', build_script.is_editor_target('MyGameEditor', 'Game'), False)
check('editor by name', build_script.is_editor_target('MyGameEditor', None), True)
check('game by name', build_script.is_editor_target('MyGame', None), False)


# --- main() end to end ---------------------------------------------------------

def run_main(
    project_root: str,
    uproject: str,
    extra_args: list[str],
    cache: dict | None = None,
    during_build: Callable[[str, 'build_script.StopWatcher | None'], int] | None = None,
) -> tuple[int, str | None, bool]:
    """Run main() and return (exit_code, ps_command or None, editor_checked).

    during_build stands in for what happens while the compiler runs: it gets the folder
    the build records itself in and the build's stop watcher, and returns the compiler's
    exit code. Without it the compiler succeeds at once.
    """
    os.makedirs(os.path.join(project_root, '.claude'), exist_ok=True)
    cache_path = os.path.join(project_root, build_script.CACHE_FILENAME)
    if cache is None:
        if os.path.exists(cache_path):
            os.remove(cache_path)
    else:
        with open(cache_path, 'w', encoding='utf-8') as cache_file:
            json.dump(cache, cache_file)

    captured: dict = {'command': None, 'is_editor_checked': False}

    def fake_build(
        ps_command: str,
        log_path: str,
        progress_path: str | None = None,
        stop_watcher: 'build_script.StopWatcher | None' = None,
    ) -> tuple[int, list[str], int, list[str]]:
        """Stand in for Build.bat: remember the command line and report success."""
        del progress_path
        captured['command'] = ps_command
        compiler_exit_code = (0 if during_build is None else during_build(os.path.dirname(log_path), stop_watcher))
        return compiler_exit_code, [], 0, []

    def fake_editor_check(_uproject_path: str) -> None:
        """Stand in for the running-editor gate: remember that it was asked."""
        captured['is_editor_checked'] = True

    saved = (build_script.ensure_cache, build_script.run_build_streaming, build_script.coordination_available, build_script.check_no_editor_is_running)
    saved_cwd, saved_argv = os.getcwd(), sys.argv
    build_script.ensure_cache = lambda _root: ('C:/UE_5.8/Engine/Binaries/DotNET/UnrealBuildTool/UnrealBuildTool.exe', uproject)
    build_script.run_build_streaming = fake_build
    build_script.coordination_available = lambda: False
    build_script.check_no_editor_is_running = fake_editor_check
    try:
        os.chdir(project_root)
        sys.argv = ['build.py', '--no-auto-clean', '--no-post-build-hooks', *extra_args]
        try:
            build_script.main()
            exit_code = 0
        except SystemExit as error:
            exit_code = error.code
    finally:
        os.chdir(saved_cwd)
        sys.argv = saved_argv
        build_script.ensure_cache, build_script.run_build_streaming, build_script.coordination_available, build_script.check_no_editor_is_running = saved
    return exit_code, captured['command'], captured['is_editor_checked']


with tempfile.TemporaryDirectory() as project_root:
    source_dir = os.path.join(project_root, 'Source')
    os.makedirs(source_dir)
    for target_name in ('MyGame', 'MyGameEditor', 'MyGameServer'):
        with open(os.path.join(source_dir, f'{target_name}.Target.cs'), 'w', encoding='utf-8') as target_file:
            target_file.write('// fixture\n')
    uproject = os.path.join(project_root, 'MyGame.uproject').replace('\\', '/')

    exit_code, command, is_editor_checked = run_main(project_root, uproject, [])
    check('default: exit 0', exit_code, 0)
    check('default: editor Development', ' MyGameEditor Win64 Development ' in (command or ''), True)
    check('default: editor check runs', is_editor_checked, True)

    exit_code, command, is_editor_checked = run_main(
        project_root, uproject, ['--target-type', 'Game', '--configuration', 'shipping'],
    )
    check('game shipping: exit 0', exit_code, 0)
    check('game shipping: command', ' MyGame Win64 Shipping ' in (command or ''), True)
    check('game shipping: no editor check', is_editor_checked, False)

    exit_code, command, _ = run_main(project_root, uproject, ['--configuration', 'Shipping'])
    check('editor shipping: refused with 2', exit_code, 2)
    check('editor shipping: never built', command, None)

    exit_code, command, _ = run_main(project_root, uproject, ['--target-type', 'Client'])
    check('undeclared target: refused with 2', exit_code, 2)
    check('undeclared target: never built', command, None)

    exit_code, command, _ = run_main(
        project_root, uproject,
        ['--target', 'MyGameServer', '--configuration', 'Test', '--platform', 'Linux', '--ubt-arg=-NoPCH'],
    )
    check('server test linux: exit 0', exit_code, 0)
    check('server test linux: command', ' MyGameServer Linux Test ' in (command or ''), True)
    check('ubt arg is appended quoted', (command or '').endswith(" -StrictIncludes '-NoPCH'"), True)

    # The cache's own target stays the default, as it was before the options existed.
    exit_code, command, _ = run_main(project_root, uproject, [], cache={'build_target': 'MyGame'})
    check('cached game target: exit 0', exit_code, 0)
    check('cached game target: command', ' MyGame Win64 Development ' in (command or ''), True)

    result = build_script.read_result_file(os.path.join(project_root, *build_script.RESULT_DIR.split('/'), build_script.RESULT_FILENAME))
    check('result records the configuration', (result or {}).get('configuration'), 'Development')

    # --- whether the end is to be announced --------------------------------------
    result_directory = os.path.join(project_root, *build_script.RESULT_DIR.split("/"))
    result_path = os.path.join(result_directory, build_script.RESULT_FILENAME)
    notify_request_path = os.path.join(result_directory, build_script.NOTIFY_REQUEST_FILENAME)
    stop_request_path = os.path.join(result_directory, build_script.STOP_REQUEST_FILENAME)

    def write_request(request_path: str, requested_pid: int) -> None:
        """Leave a request naming a build's pid, as a rider or a stop button would."""
        with open(request_path, "w", encoding="utf-8") as request_file:
            json.dump({"pid": requested_pid}, request_file)

    run_main(project_root, uproject, [])
    quiet_result = build_script.read_result_file(result_path) or {}
    check("without --notify: notify is false", quiet_result.get("notify"), False)

    run_main(project_root, uproject, ["--notify"])
    notify_result = build_script.read_result_file(result_path) or {}
    check("with --notify: notify is true", notify_result.get("notify"), True)
    check(
        "notify leaves the parameter identity alone",
        notify_result.get("params_hash"),
        quiet_result.get("params_hash"),
    )

    def ask_to_notify(record_directory: str, _stop_watcher: "build_script.StopWatcher | None") -> int:
        """Ask during the build, as a rider riding along on it does, then compile successfully."""
        write_request(os.path.join(record_directory, build_script.NOTIFY_REQUEST_FILENAME), os.getpid())
        return 0

    run_main(project_root, uproject, [], during_build=ask_to_notify)
    raised_result = build_script.read_result_file(result_path) or {}
    check("a rider's request raises notify to true", raised_result.get("notify"), True)
    check("the spent request is removed", os.path.exists(notify_request_path), False)

    # A request for another build's pid is left over from that build, not meant for this one.
    write_request(notify_request_path, os.getpid() + 1)
    run_main(project_root, uproject, [])
    stale_result = build_script.read_result_file(result_path) or {}
    check("a request for another build is ignored", stale_result.get("notify"), False)
    check("a request for another build is removed", os.path.exists(notify_request_path), False)

    def stop_during_build(_record_directory: str, _stop_watcher: "build_script.StopWatcher | None") -> int:
        """Leave a stop request for this build and fail, as Build.bat ended by the request does."""
        write_request(stop_request_path, os.getpid())
        return 1

    run_main(project_root, uproject, ["--notify"], during_build=stop_during_build)
    cancelled_result = build_script.read_result_file(result_path) or {}
    check("the stopped build is recorded as cancelled", cancelled_result.get("cancelled"), True)
    check("a cancelled build keeps notify", cancelled_result.get("notify"), True)

print('')
if failures:
    print(f'{len(failures)} FAILED: {failures}')
    sys.exit(1)
print('ALL PASSED')
