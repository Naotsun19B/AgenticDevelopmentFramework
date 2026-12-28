"""Measure project-local Code Graph usage and replay searches on a registered index."""

import argparse
import json
import os
from pathlib import Path
import re
import subprocess
import sys

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "plugins/unreal-toolbox/scripts"))
import unreal_code_graph  # noqa: E402


def _target(settings: Path, label: str) -> dict:
    entries = json.loads(settings.read_text(encoding="utf-8-sig"))
    matches = [entry for entry in entries if entry["label"] == label]
    if len(matches) != 1 or not label.strip() or label.startswith("-") or "," in label:
        raise ValueError("Expected one unambiguous label")

    target = matches[0]
    executable = Path(target["bin"]) / ("ucg.exe" if os.name == "nt" else "ucg")
    database = Path(target["database"])
    root = Path(target["root"])
    if not all(path.is_absolute() and path.is_file() for path in (executable, database)):
        raise ValueError("Existing absolute executable and database paths required")

    if not root.is_absolute() or not root.is_dir():
        raise ValueError("Existing absolute project root required")
    return {**target, "executable": str(executable)}


def _verify(target: dict, command: list[str]) -> None:
    listing = subprocess.check_output([*command, "list"], timeout=30)
    labels = json.loads(listing)["labels"]
    # Native MCP exposes the whole database, including labels outside the requested project.
    if (
        len(labels) != 1 or
        labels[0]["label"] != target["label"] or
        not Path(labels[0]["root"]).samefile(target["root"]) or
        labels[0]["files"] < 1
    ):
        raise ValueError("Expected a single populated label matching the project root")
    print(json.dumps(labels[0]), flush=True)


def _session_counts(session: Path, root: Path) -> dict[str, int]:
    """Count recorded calls, never execute or emit session text."""
    counts = {"calls": 0, "ucg": 0, "search": 0, "read": 0}
    with session.open(encoding="utf-8-sig") as stream:
        metadata = json.loads(next(stream, "{}"))
        if metadata.get("type") != "session_meta" or not root.samefile(metadata["payload"]["cwd"]):
            raise ValueError("Expected a Codex session for the selected project")

        for line in stream:
            record = json.loads(line)
            payload = record.get("payload", {})
            if record["type"] != "response_item" or payload.get("type") not in ("function_call", "custom_tool_call"):
                continue

            counts["calls"] += 1
            name = payload.get("name", "")
            source = payload.get("input", payload.get("arguments", ""))
            if name.startswith("mcp__ucg__") or payload.get("namespace") == "mcp__ucg":
                counts["ucg"] += 1
            elif name in ("exec", "exec_command", "shell_command"):
                counts["ucg"] += int(bool(re.search(r"\bmcp__ucg__\w+\s*\(", source)))
                counts["search"] += int(bool(re.search(r"\b(rg|git grep|Select-String)\s", source)))
                counts["read"] += int(bool(re.search(r"\b(Get-Content|cat|sed)\s", source)))
    return counts


def main() -> None:
    """Preview by default and keep index maintenance separate from queries."""
    home = Path(os.environ.get("ADF_HOME") or Path.home() / ".adf")
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("label")
    action = parser.add_mutually_exclusive_group()
    action.add_argument("--refresh", action="store_true")
    action.add_argument("--probe", nargs="+", metavar="SYMBOL")
    action.add_argument("--session", type=Path)
    options = parser.parse_args()
    target = _target(home / "config/unreal-code-graph.json", options.label)
    if options.session:
        print(json.dumps(_session_counts(options.session, Path(target["root"]))))
        return

    command = [target["executable"], "--db", target["database"]]
    _verify(target, command)
    if options.refresh:
        if target.get("allowIndex") is not True:
            raise ValueError("Index updates are disabled")
        subprocess.run([*command, "watch", options.label, "--once"], check=True)
        return

    if options.probe:
        service = {**target, "transport": "mcp", "targets": {options.label: options.label}}
        items = [{"label": options.label, "name": name} for name in options.probe]
        result = unreal_code_graph.query(service, "inspect", {"items": items})
        if "evidence" not in result:
            raise ValueError(f"MCP probe failed: {result.get('reason')}")

        review = result["review"]
        count = len(items)
        pending = (count if review == "all" else len(review))
        print(json.dumps({"items": count, "needs_review": pending, "candidates": count - pending}))
        print(json.dumps(result))
        return




if __name__ == "__main__":
    try:
        main()
    except (OSError, ValueError, KeyError, TypeError, subprocess.SubprocessError) as error:
        sys.exit(str(error))
