"""
Run build.py's real main() with only the compiler call stubbed out.

Lives in its own process so that each simulated session has its own environment,
which is how sessions actually differ from one another.

argv: <repo> <engine_root> <uproject> <duration_seconds> <exit_code> [extra build.py args...]
"""
import json
import os
import sys
import time

sys.path.insert(0, os.path.normpath(os.path.join(os.path.dirname(os.path.abspath(__file__)), '..', '..', 'scripts')))
import build as B  # noqa: E402

repo, engine_root, uproject, duration, exit_code = sys.argv[1:6]
extra_args = sys.argv[6:]
duration = float(duration)
exit_code = int(exit_code)

marker_dir = os.path.join(repo, 'build-calls')
os.makedirs(marker_dir, exist_ok=True)


def fake_ensure_cache(project_root):
    return engine_root + '/Binaries/DotNET/UnrealBuildTool/UnrealBuildTool.exe', uproject


def fake_build(
    ps_command: str,
    log_path: str,
    progress_path: str | None = None,
    stop_watcher: 'B.StopWatcher | None' = None,
) -> tuple[int, list[str], int, list[str]]:
    """Stand in for Build.bat: leave the markers a test counts, then sleep."""
    # One marker file per real build: the test counts these to see whether a rider
    # actually avoided building.
    with open(os.path.join(marker_dir, f'{os.getpid()}-{time.time()}'), 'w') as handle:
        handle.write(ps_command)
    # The result file as it stood when the compiler would have started, so a test can
    # see what a reader was shown during the build rather than only afterwards.
    record_path = os.path.join(os.path.dirname(log_path), B.RESULT_FILENAME)
    if os.path.exists(record_path):
        snapshot_dir = os.path.join(repo, 'records-at-build')
        os.makedirs(snapshot_dir, exist_ok=True)
        with open(record_path, encoding='utf-8') as source:
            with open(os.path.join(snapshot_dir, f'{os.getpid()}.json'), 'w', encoding='utf-8') as target:
                target.write(source.read())
    with open(log_path, 'w', encoding='utf-8') as handle:
        handle.write('fake build\n')
    time.sleep(duration)
    return exit_code, [], 0, ['fake build']


B.ensure_cache = fake_ensure_cache
B.run_build_streaming = fake_build
B.RIDER_WAIT_TIMEOUT_SECONDS = float(os.environ.get('FAKE_RIDER_TIMEOUT', '25'))
B.RIDER_POLL_INTERVAL_SECONDS = 0.3
# Twenty seconds per poll would make every engine-contention case in the tests wait
# that long, and the heartbeat case needs several polls to observe.
B.ENGINE_LEASE_POLL_SECONDS = 0.3

os.chdir(repo)
sys.argv = ['build.py', *extra_args]
try:
    B.main()
except SystemExit as error:
    sys.exit(error.code)
