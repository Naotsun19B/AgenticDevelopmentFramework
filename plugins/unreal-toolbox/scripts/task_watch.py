"""Track UE commands independently of the lifetime of their project directory."""

import argparse
import json
import logging
import os
import re
import subprocess
import sys
import threading
import time
import uuid
from collections import deque
from datetime import datetime, timezone
from pathlib import Path
from typing import Any


class TaskWatch:
    """Publish one run and its bounded log to the local Paseo daemon."""

    def __init__(self, kind: str, target: str, started: str = '') -> None:
        home = Path(os.environ.get('ADF_HOME') or Path.home() / '.adf')
        directory = home / 'state' / 'paseo' / 'unreal-tasks' / 'runs'

        # Unique file even for concurrent commands in the same directory.
        self.path = directory / (uuid.uuid4().hex + '.json')

        # Limit both line count and line length for the sidebar subscription.
        self.lines: deque[str] = deque(maxlen=50)

        # Throttle progress writes independently of command output speed.
        self._last_write = 0.0

        # Keep the calling workspace separate from the actual execution path.
        self.state: dict[str, Any] = {
            'kind': kind,
            'target': target,
            'projectRoot': Path.cwd().as_posix(),
            'origin': os.environ.get('PASEO_WORKSPACE_ID', ''),
            'originDirectory': os.environ.get('PASEO_AGENT_CWD', ''),
            'startedAt': started or datetime.now(timezone.utc).isoformat(),
            'pid': os.getpid(),
            'phase': 'waiting',
            'done': 0,
            'total': 0,
            'action': '',
        }
        self.publish()

    def publish(self, **changes: Any) -> None:
        """A failed telemetry write must never fail a build."""
        self.state.update(changes)
        self.state['lines'] = list(self.lines)
        self.state['updated'] = int(time.time() * 1000)
        self._last_write = time.monotonic()
        try:
            self.path.parent.mkdir(parents=True, exist_ok=True)
            temporary = self.path.with_suffix('.tmp')
            temporary.write_text(json.dumps(self.state), encoding='utf-8')
            temporary.replace(self.path)
        except OSError as error:
            logging.getLogger(__name__).warning('Cannot publish task: %s', error)

    def consume(self, line: str) -> None:
        """Track editor events even before the total becomes known."""
        self.lines.append(line.rstrip()[:500])
        if self.state['kind'] == 'test':
            count = re.search(r'Found (\d+) automation tests?', line, re.I)
            if count:
                self.state['total'] = int(count[1])

            if 'Test Started.' in line:
                self.state['action'] = line.split('Test Started.', 1)[1].strip()[:300]

            if 'Test Completed.' in line:
                self.state['done'] += 1
                if re.search(r'Result=\{Fail', line):
                    self.state.setdefault('errors', []).append(line.strip()[:500])
        else:
            progress = re.search(r'\[(\d+)/(\d+)\]\s*(.*)', line)
            if progress:
                self.state.update(done=int(progress[1]), total=int(progress[2]), action=progress[3][:300])

        if time.monotonic() - self._last_write >= 1:
            self.publish()

    def run(self, command: list[str], timeout: float | None = None) -> int:
        """Read stdout while a separate thread checks the deadline and stop file."""
        self.publish(phase='running')
        try:
            process = subprocess.Popen(command, stdout=subprocess.PIPE, stderr=subprocess.STDOUT)
        except OSError as error:
            self.publish(phase='failed', errors=[str(error)])
            raise

        stop = self.path.with_suffix('.stop')
        finished = threading.Event()
        start = time.monotonic()
        forced_exit: list[int] = []

        def monitor() -> None:
            while not finished.wait(0.25):
                if stop.exists():
                    forced_exit.append(130)
                elif timeout is not None and time.monotonic() - start >= timeout:
                    forced_exit.append(124)
                else:
                    continue

                if os.name == 'nt' and process.poll() is None:
                    subprocess.run(['taskkill', '/PID', str(process.pid), '/T', '/F'], check=False)
                process.kill()
                return

        watcher = threading.Thread(target=monitor, daemon=True)
        watcher.start()
        try:
            with process.stdout as output:
                for raw in output:
                    line = raw.decode('utf-8', errors='replace')
                    self.consume(line)
                    try:
                        print(line, end='', flush=True)
                    except (OSError, UnicodeError):
                        continue
            process.wait()
        finally:
            finished.set()
            watcher.join()
            if process.poll() is None:
                process.kill()
                process.wait()
        return (forced_exit[0] if forced_exit else process.returncode)

    def finish(self, code: int, **changes: Any) -> None:
        """Commit final counts only after report evaluation."""
        phase = ('failed' if code else 'succeeded')
        if code == 130:
            phase = 'cancelled'
        elif code == 124:
            changes['timeout'] = True
        self.publish(phase=phase, **changes)


def main() -> int:
    """Wrap a direct engine command started from the target project."""
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('kind', choices=['build', 'test'])
    parser.add_argument('command', nargs=argparse.REMAINDER)
    arguments = parser.parse_args()
    if not arguments.command:
        parser.error('Specify the command to run.')
    watch = TaskWatch(arguments.kind, Path(arguments.command[0]).name)
    code = watch.run(arguments.command)
    watch.finish(code or int(bool(watch.state.get('errors'))))
    return code


if __name__ == '__main__':
    sys.exit(main())
