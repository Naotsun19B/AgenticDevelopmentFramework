"""Write the Paseo plugins as the deploy generates them, into a folder of the caller's choice.

A plugin in the sources is not complete: what it takes from a pack is copied in
when it is generated. The tests that load a plugin's code therefore run against
this layout, not against the source folders.

Run:
    python environments/paseo/tools/lay_out_plugins.py <output folder>
"""

from __future__ import annotations

import sys
from pathlib import Path
from typing import Final

# Repository root, three levels above this file's directory.
REPOSITORY_ROOT: Final = Path(__file__).resolve().parent.parent.parent.parent

# The deploy modules import each other as top-level modules, as they do when run as a script.
sys.path.insert(0, str(REPOSITORY_ROOT / "deploy"))

from environments import load_paseo_plugins, paseo_plugin_files  # noqa: E402


def main(arguments: list[str]) -> int:
    """Lay out every plugin below the output folder and return the process exit code."""
    if len(arguments) != 1:
        print("usage: lay_out_plugins.py <output folder>", file=sys.stderr)
        return 2

    output_directory = Path(arguments[0])
    for plugin in load_paseo_plugins(REPOSITORY_ROOT):
        for relative_path, content in paseo_plugin_files(REPOSITORY_ROOT, plugin).items():
            file_path = output_directory / plugin.folder_name / relative_path
            file_path.parent.mkdir(parents=True, exist_ok=True)
            file_path.write_bytes(content)

    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
