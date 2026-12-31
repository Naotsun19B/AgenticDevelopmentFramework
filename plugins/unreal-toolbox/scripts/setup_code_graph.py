"""Install workspace-local MCP entries for a single Unreal project."""

import argparse
import ctypes
import hashlib
import json
import os
from pathlib import Path
import re
import shutil
import subprocess
import sys
import tempfile
import tomllib

from code_graph_server import read_paseo_records, validate_index


def _supports_links(inspect: dict) -> bool:
    """Discover the optional input even when the index has no matching symbols."""
    schema = inspect
    for key in ("inputSchema", "properties", "items", "items", "properties", "link"):
        if not isinstance(schema, dict):
            return False
        schema = schema.get(key)
    return isinstance(schema, dict) and schema.get("type") == "boolean"


def _read(path: Path) -> bytes:
    return (path.read_bytes() if path.exists() else b"")


def _encode(content: str, original: bytes) -> bytes:
    encoding = ("utf-8-sig" if original.startswith(b"\xef\xbb\xbf") else "utf-8")
    newline = ("\r\n" if b"\r\n" in original else "\n")
    return content.replace("\r\n", "\n").replace("\n", newline).encode(encoding)


def _write(path: Path, original: bytes, content: bytes) -> None:
    """Avoid truncation and reject changes made since previewing the current operation."""
    if original == content:
        return

    path.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.NamedTemporaryFile(dir=path.parent, delete=False) as stream:
        temporary = Path(stream.name)
        stream.write(content)
    try:
        if _read(path) != original:
            raise ValueError(f"Concurrent edit: {path}")
        temporary.replace(path)
    finally:
        temporary.unlink(missing_ok=True)


def _merge(path: Path, original: bytes, server: dict) -> bytes:
    text = original.decode("utf-8-sig")
    is_toml = path.suffix == ".toml"
    config = (tomllib.loads(text) if is_toml else json.loads(text or "{}"))
    servers = config.setdefault(("mcp_servers" if is_toml else "mcpServers"), {})
    if is_toml:
        names = ["PASEO_AGENT_ID", "PASEO_AGENT_CWD", "PASEO_WORKSPACE_ID", "PASEO_HOME"]
        desired = {**server, "env_vars": names}
        if servers.get("ucg") == desired:
            return original

        if "ucg" in servers and servers["ucg"] != server:
            raise ValueError(f"Conflicting project ucg entry: {path}")

        if "ucg" in servers:
            # Upgrade only an exact registration emitted by the previous setup.
            header = "[mcp_servers.ucg]"
            if text.count(header) != 1:
                raise ValueError(f"Cannot safely upgrade {path}")
            result = text.replace(header, header + "\nenv_vars = " + json.dumps(names), 1)
        else:
            body = "\n".join(f"{key} = {json.dumps(value, ensure_ascii=False)}" for key, value in desired.items())
            result = text + ("\n\n" if text else "") + "[mcp_servers.ucg]\n" + body + "\n"
        servers["ucg"] = desired
        if tomllib.loads(result) != config:
            raise ValueError(f"Invalid MCP entry in {path}")
        return _encode(result, original)

    if "ucg" in servers:
        if servers["ucg"] != server:
            raise ValueError(f"Conflicting project ucg entry: {path}")
        return original

    servers["ucg"] = server
    result = json.dumps(config, ensure_ascii=False, indent=2) + "\n"
    return _encode(result, original)


def _workspace(root: Path, paseo: Path) -> dict:
    workspaces = read_paseo_records(paseo, "SELECT record_json FROM workspaces")
    if workspaces is None:
        projects = paseo / "projects"
        path = projects / "workspaces.v2.json"
        if not path.exists():
            path = projects / "workspaces.json"
        if not path.exists():
            return {}

        workspaces = json.loads(path.read_text(encoding="utf-8-sig"))

    # An archived workspace may share its folder with the open one.
    matches = [
        row for row in workspaces
        if not row.get("archivedAt") and Path(row["cwd"]).resolve() == root
    ]
    if not matches:
        return {}

    workspace, = matches
    daemon = (paseo / "server-id").read_text(encoding="utf-8-sig").strip()
    return {"daemon": daemon, "workspace": workspace["workspaceId"]}


def _executable_path(value: str) -> Path:
    """Expand Windows short names without following links before the binding check."""
    path = Path(value)
    if os.name == "nt" and path.is_absolute() and "~" in value:
        buffer = ctypes.create_unicode_buffer(32768)
        length = ctypes.windll.kernel32.GetLongPathNameW(value, buffer, len(buffer))
        if 0 < length < len(buffer):
            return Path(buffer.value)

    return path


def _binding(
    root: Path,
    home: Path,
    project: Path,
    binary: Path | None,
    requested: str | None,
    should_update: bool = False,
) -> tuple:
    if should_update and not binary:
        raise ValueError("--update-executable requires --executable")

    if binary and (not binary.is_absolute() or binary.name.lower() != "ucg.exe" or binary.resolve() != binary):
        raise ValueError("Expected an absolute, unlinked path to ucg.exe")

    registry = home / "config/unreal-code-graph.json"
    original = _read(registry)
    records = json.loads(original.decode("utf-8-sig") or "[]")
    identity = _workspace(root, Path(os.environ.get("PASEO_HOME") or Path.home() / ".paseo"))
    matches = [record for record in records if Path(record["root"]) == root]
    if not matches and (should_update or not identity):
        registry = home / "config/unreal-code-graph-local.json"
        original = _read(registry)
        local = json.loads(original.decode("utf-8-sig") or "[]")
        matches = [record for record in local if Path(record["root"]) == root]
    else:
        local = records

    if matches:
        entry, = matches
        if registry.name != "unreal-code-graph-local.json" and any(
            entry.get(key) != value for key, value in identity.items()
        ):
            raise ValueError("Paseo workspace identity changed")
        if requested and requested != entry["label"]:
            raise ValueError("Existing project label differs")
        if should_update and not Path(entry["database"]).is_file():
            raise ValueError("Updating requires the existing database")

        if binary and binary != Path(entry["bin"]) / "ucg.exe":
            if not should_update:
                raise ValueError("Existing project executable differs. Specify --update-executable to replace it")

            entry["bin"] = str(binary.parent)
            content = json.dumps(local, ensure_ascii=False, indent=2) + "\n"
            return registry, original, _encode(content, original), entry

        return registry, original, original, entry

    if should_update:
        raise ValueError("No existing registration to update")

    label = requested or project.stem
    if not re.fullmatch(r"\w[\w.-]{0,79}", label):
        raise ValueError("Specify a valid --label")

    executable = binary or os.environ.get("ADF_UCG_EXE") or shutil.which("ucg.exe")
    if not executable:
        candidates = {Path(record["bin"]) / "ucg.exe" for record in records}
        if len(candidates) != 1:
            raise ValueError("Specify a trusted absolute --executable path")
        executable, = candidates

    location = Path(executable)
    if not location.is_absolute() or location.name.lower() != "ucg.exe":
        raise ValueError("Expected absolute path to ucg.exe")

    database = root / ".agents/unreal-code-graph" / f"{label}.db"
    entry = {
        **identity,
        "root": str(root),
        "label": label,
        "bin": str(location.parent),
        "database": str(database),
        "allowIndex": True,
        "allowAuthenticatedReaders": bool(identity),
    }
    content = json.dumps([*local, entry], ensure_ascii=False, indent=2) + "\n"
    return registry, original, _encode(content, original), entry


def _exclude(root: Path, paths: list[str]) -> tuple[Path, bytes, bytes] | None:
    """Keep machine-specific settings out of commits without changing shared ignore rules."""
    if not any((parent / ".git").exists() for parent in (root, *root.parents)):
        return None

    command = ["git", "-C", str(root)]
    tracked = subprocess.check_output([*command, "ls-files", "--", *paths])
    if tracked:
        raise ValueError(f"Refusing to modify tracked settings or indexes: {tracked!r}")

    location = subprocess.check_output([*command, "rev-parse", "--path-format=absolute", "--git-path", "info/exclude"])
    exclude = Path(location.decode("utf-8").strip())
    prefix = subprocess.check_output([*command, "rev-parse", "--show-prefix"]).decode("utf-8").strip()
    if any(character in prefix for character in "*?[\\"):
        raise ValueError("Unsupported Git prefix")

    original = _read(exclude)
    content = original.decode("utf-8-sig")
    for path in paths:
        status = subprocess.run([*command, "check-ignore", "-q", "--", path]).returncode
        if status not in (0, 1):
            raise ValueError("Git ignore check failed")
        pattern = "/" + prefix + path
        if status and pattern not in content.splitlines():
            content += ("\n" if content and not content.endswith("\n") else "") + pattern + "\n"
    return exclude, original, _encode(content, original)


def _probe(server: dict, label: str) -> dict:
    initialization = {"protocolVersion": "2025-06-18", "clientInfo": {"name": "adf", "version": "1"}, "capabilities": {}}
    query = {"name": "inspect", "arguments": {"items": [{"label": label, "name": "StartupModule"}]}}
    messages = (
        {"method": "initialize", "id": 1, "params": initialization},
        {"method": "notifications/initialized"},
        {"method": "tools/list", "id": 3},
        {"method": "tools/call", "id": 2, "params": query},
    )
    payload = "".join(json.dumps({"jsonrpc": "2.0", **message}) + "\n" for message in messages)
    output = subprocess.check_output(
        [server["command"], *server["args"]],
        input=payload.encode(),
        timeout=45,
        env=os.environ | {"ADF_UCG_PROBE": "1"},
    )
    results = {item["id"]: item["result"] for item in map(json.loads, output.splitlines())}
    greeting, reply = results[1], results[2]
    tools = {tool["name"]: tool for tool in results[3]["tools"]}
    evidence = json.loads(reply["content"][0]["text"])
    if greeting["serverInfo"]["name"] != "UnrealCodeGraph" or evidence["results"][0]["label"] != label:
        raise ValueError("Unexpected MCP response")
    print(json.dumps({"probe": evidence["results"][0]["status"]}))
    return {"symbolLinks": _supports_links(tools["inspect"]), "graphDiff": "graph_diff" in tools}


def main() -> None:
    """Plan the complete registration before modifying local settings."""
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--apply", action="store_true")
    parser.add_argument("--executable", type=_executable_path)
    parser.add_argument("--update-executable", action="store_true")
    parser.add_argument("--sha256", help="Verify a trusted ucg.exe digest before invoking it")
    parser.add_argument("--label")
    options = parser.parse_args()
    home = Path(os.environ.get("ADF_HOME") or Path.home() / ".adf").resolve()
    # Expand Windows 8.3 aliases before checking for links below the project root.
    directory = Path.cwd().resolve()
    root = next(parent for parent in (directory, *directory.parents) if any(parent.glob("*.uproject")))
    projects = list(root.glob("*.uproject"))
    if len(projects) != 1:
        raise ValueError("Expected a single .uproject in the selected directory")
    project = projects[0]
    registry, original, updated, entry = _binding(
        root,
        home,
        project,
        options.executable,
        options.label,
        options.update_executable,
    )
    executable = Path(entry["bin"]) / "ucg.exe"
    database = Path(entry["database"])
    if not executable.is_absolute() or not executable.is_file() or executable.resolve().is_relative_to(root):
        raise ValueError("Expected an installed UCG executable outside the project")

    if entry.get("workspace"):
        desktop = executable.with_name("ucg-desktop.exe")
        if not desktop.is_file() or desktop.resolve().is_relative_to(root):
            raise ValueError("Expected an installed UCG desktop outside the project")

        image = desktop.read_bytes()
        if b"--embed" not in image or (b"UCG_EMBED_DATA_ONLY" not in image and b"ucg.connect" not in image):
            raise ValueError("Paseo requires a portable build with embedded browser support")

    folder = root / ".agents/unreal-code-graph"
    if (
        folder.resolve() != folder or
        not database.is_absolute() or
        database.resolve() != database or
        not re.fullmatch(r"\w[\w.-]{0,79}", entry["label"])
    ):
        raise ValueError("Invalid database or linked settings directory")

    facts = json.loads((home / "dist/harnesses.json").read_text(encoding="utf-8"))["harnesses"]
    settings = [item["projectMcp"] for item in facts.values() if "projectMcp" in item]
    if not settings:
        raise ValueError("Deploy the current ADF harness settings first")

    service = Path(__file__).resolve().with_name("code_graph_server.py")
    server = {"command": sys.executable, "args": ["-I", str(service), entry["root"], str(registry), entry["label"]]}
    changes: list[tuple[Path, bytes, bytes]] = []
    signatures: dict[str, str] = {}
    for name in settings:
        path = root / name
        if path.resolve() != path or not path.is_relative_to(root):
            raise ValueError(f"Unsafe project settings path: {path}")
        previous = _read(path)
        content = _merge(path, previous, server)
        changes.append((path, previous, content))
        signatures[name] = hashlib.sha256(content).hexdigest()

    excluded = _exclude(root, [*settings, ".agents/unreal-code-graph/"])
    with executable.open("rb") as stream:
        digest = hashlib.file_digest(stream, "sha256").hexdigest()
    if options.sha256 is not None and digest != options.sha256.lower():
        raise ValueError("Unexpected executable SHA-256")

    plan = {"target": entry, "settings": settings, "apply": options.apply, "executableSha256": digest}
    if options.update_executable:
        plan["previousBin"], = [row["bin"] for row in json.loads(original) if Path(row["root"]) == root]
    print(json.dumps(plan), flush=True)
    command = [str(executable), "--db", str(database)]
    if database.exists():
        validate_index(command, root, entry["label"])

    if not options.apply:
        return

    receipt = folder / "setup.json"
    if receipt.resolve() != receipt:
        raise ValueError("Unexpected setup receipt location")

    previous = _read(receipt)
    applied: list[tuple[Path, bytes, bytes, bool]] = []

    def install(path: Path, before: bytes, after: bytes) -> None:
        """Remember only our writes so a failed probe can restore the binding."""
        has_original = path.exists()
        _write(path, before, after)
        if before != after:
            applied.append((path, after, before, has_original))

    try:
        if excluded:
            install(*excluded)
            for name in [*settings, ".agents/unreal-code-graph/"]:
                subprocess.run(["git", "-C", str(root), "check-ignore", "-q", "--", name], check=True)

        folder.mkdir(parents=True, exist_ok=True)
        if not database.exists():
            if options.update_executable or entry.get("allowIndex") is not True or database.parent != folder:
                raise ValueError("Cannot create this database")
            subprocess.run([*command, "index", entry["label"], str(root)], check=True)
            validate_index(command, root, entry["label"])

        install(registry, original, updated)
        capabilities = _probe(server, entry["label"])
        for change in changes:
            install(*change)

        if _read(registry) != updated or any(_read(path) != content for path, _, content in changes):
            raise ValueError("Settings changed during registration")

        with executable.open("rb") as stream:
            if digest != hashlib.file_digest(stream, "sha256").hexdigest():
                raise ValueError("Executable changed during registration")

        proof = {
            "label": entry["label"],
            "database": str(database),
            "files": signatures,
            "executable": str(executable),
            "executableSha256": digest,
            **capabilities,
        }
        install(receipt, previous, (json.dumps(proof, indent=2) + "\n").encode())
    except BaseException:
        # Roll back interruptions too, preserving later edits and propagating the original failure.
        for path, expected, before, has_original in reversed(applied):
            try:
                if has_original:
                    _write(path, expected, before)
                elif _read(path) == expected:
                    path.unlink()
                else:
                    raise ValueError(f"Concurrent edit: {path}")
            except (OSError, ValueError) as error:
                print(f"Rollback incomplete: {error}", file=sys.stderr)
        raise
    print(json.dumps({"changed": sum(before != after for _, before, after in changes), "verified": len(settings)}))


if __name__ == "__main__":
    try:
        main()
    except StopIteration:
        sys.exit("Open the Unreal project directory first")
    except (ValueError, OSError, KeyError, TypeError, subprocess.SubprocessError) as error:
        sys.exit(str(error))
