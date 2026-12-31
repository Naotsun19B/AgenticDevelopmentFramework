"""Read-only UnrealCodeGraph queries for the two research roles."""

import json
import os
from pathlib import Path
import subprocess
import sys
from typing import Any, Final


_SEMANTIC: Final = ("symbol", "flow", "impact", "overrides")
_FAILURES: Final = (OSError, subprocess.SubprocessError, ValueError, TypeError, KeyError, IndexError, RecursionError)


def _require(condition: object) -> None:
    if not condition:
        raise ValueError("Invalid configuration, request or response")


def _string(value: Any) -> str:
    _require(isinstance(value, str) and value.strip())
    return value


def _file(value: Any) -> str:
    location = Path(_string(value))
    _require(location.is_absolute() and location.is_file())
    return str(location)


def _prepare(tool: str, request: dict, targets: dict) -> dict:
    """Map exact target keys within a single service, without accepting arbitrary flags."""
    def label(target: str) -> str:
        resolved = _string(targets[_string(target)])
        _require("," not in resolved and not resolved.startswith("-"))
        return resolved

    _require(isinstance(request, dict))
    if tool == "inspect":
        items = request["items"]
        _require(len(request) == 1 and isinstance(items, list) and 1 <= len(items) <= 12)
        batch: list[dict | None] = []
        for item in items:
            _require(isinstance(item, dict) and item.keys() <= {"label", "name", "against", "calls", "link"})
            _require("link" not in item or (isinstance(item["link"], bool) and "against" not in item))
            _require(_string(item["name"]) and _string(item["label"]))
            _require("calls" not in item or (isinstance(item["calls"], bool) and "against" not in item))
            if item["label"] not in targets or ("against" in item and _string(item["against"]) not in targets):
                batch.append(None)
                continue

            entry: dict = {"label": label(item["label"]), "name": _string(item["name"])}
            if "link" in item:
                entry["link"] = item["link"]

            if "calls" in item:
                entry["calls"] = item["calls"]
            elif "against" in item:
                entry["against"] = label(item["against"])
            batch.append(entry)
        return {"items": batch}

    if tool == "graph_diff":
        _require(request.keys() == {"left", "right", "name"})
        return {"left": label(request["left"]), "right": label(request["right"]), "name": _string(request["name"])}

    _require(tool in ("explore", "trace"))
    arguments = {key: _string(value) for key, value in request.items()}
    required = ({"label", "mode", "name"} if tool == "explore" else {"label", "from", "to"})
    _require(required <= arguments.keys() <= required | {"configuration"})
    mode = arguments.get("mode")
    if tool == "explore":
        _require(mode in (*_SEMANTIC, "related", "dependencies", "history"))
        _require(mode in _SEMANTIC or "configuration" not in arguments)

    if mode == "history":
        arguments["label"] = ",".join(label(target) for target in arguments["label"].split(","))
    else:
        arguments["label"] = label(arguments["label"])
    return arguments


def _execute(command: list[str], payload: str = "") -> str:
    return subprocess.run(command, input=payload, capture_output=True, encoding="utf-8", check=True, timeout=15).stdout


def _invoke(service: dict, tool: str, arguments: dict) -> dict:
    """Use the same arguments for the CLI and the local synchronous stdio server."""
    command = [_file(service["executable"]), "--db", _file(service["database"])]
    transport = service["transport"]
    if transport == "cli":
        if tool == "graph_diff":
            _require(not arguments["name"].startswith("-"))
            parameters = [arguments[key] for key in ("left", "right", "name")]
            return json.loads(_execute([*command, "graph-diff", *parameters]))

        if tool == "inspect":
            parameters = [json.dumps(item) for item in arguments["items"]]
        else:
            keys = (("label", "mode", "name") if tool == "explore" else ("label", "from", "to"))
            parameters = [arguments[key] for key in keys]
            _require(all(not value.startswith("-") for value in arguments.values()))
            if "configuration" in arguments:
                parameters.extend(["--configuration", arguments["configuration"]])
        return json.loads(_execute([*command, tool, *parameters]))

    _require(transport in ("mcp", "inspect-only"))
    command.extend(["mcp", "--brief"])
    if transport == "inspect-only":
        _require(tool == "inspect")
        command.append("--inspect-only")

    protocol = "2025-06-18"
    initialization = {"protocolVersion": protocol, "clientInfo": {"name": "adf", "version": "1"}, "capabilities": {}}
    requests = (
        {"id": 1, "method": "initialize", "params": initialization},
        {"method": "notifications/initialized"},
        {"id": 2, "method": "tools/call", "params": {"name": tool, "arguments": arguments}},
    )
    payload = "".join(json.dumps({"jsonrpc": "2.0", **message}) + "\n" for message in requests)
    greeting, reply = [json.loads(line) for line in _execute(command, payload).splitlines()]
    for identifier, message in enumerate((greeting, reply), 1):
        _require(message["jsonrpc"] == "2.0" and message["id"] == identifier and "error" not in message)
    _require(greeting["result"]["protocolVersion"] == protocol)
    _require(greeting["result"]["serverInfo"]["name"] == "UnrealCodeGraph")
    result = reply["result"]
    _require(isinstance(result, dict) and not result.get("isError"))
    if tool == "graph_diff" and "structuredContent" in result:
        return result["structuredContent"]

    content, = result["content"]
    _require(content["type"] == "text")
    return json.loads(content["text"])


def _needs_review(side: dict, expected: str, name: str, files: list) -> bool:
    """Recovery elsewhere in a file does not invalidate a locally clean match."""
    _require(side["label"] == expected and isinstance(side["matches"], list))
    if side["fallback"] is not False or side["status"] != "candidate" or len(side["matches"]) != 1:
        return True

    match = side["matches"][0]
    _require(isinstance(match, dict))
    index = match["file"]
    _require(type(index) is int and 0 <= index < len(files) and _string(files[index]))
    _require(type(match["line"]) is int and match["line"] > 0)
    kind = _string(match["kind"])
    if "name" in match:
        actual = _string(match["name"])
        _require(actual == name or actual.endswith("::" + name))
    else:
        _require(kind == "function" and name in _string(match["signature"]))

    return bool(
        kind not in ("type", "function", "field") or
        "error" in side or
        "error" in match or
        match.get("local_recovery", match.get("recovered")) or
        any(match.get(key) for key in ("macro", "conditions", "stale", "truncated", "unresolved")) or
        any(isinstance(value, dict) and value.get("truncated") for value in match.values())
    )


def _inspect(arguments: dict, output: dict) -> dict:
    """Do not invalidate successful siblings based on the batch-wide fallback flag."""
    _require(output["basis"] == "syntax" and isinstance(output["files"], list) and type(output["fallback"]) is bool)
    results = output["results"]
    items = arguments["items"]
    _require(isinstance(results, list) and len(results) <= sum(item is not None for item in items))
    # Restore the original positions of unmapped targets and missing trailing results.
    replies = iter(results)
    ordered = [(next(replies, None) if item is not None else None) for item in items]
    review: list[int] = []
    for index, item in enumerate(items):
        try:
            result = ordered[index]
            _require(isinstance(result, dict) and "error" not in result)
            if item["name"].startswith("ucg://"):
                # A position match alone cannot establish the meaning of a cited symbol.
                should_review = True
            elif "against" in item:
                should_review = (
                    result["fallback"] is not False or
                    not isinstance(result["changes"], list) or
                    _needs_review(result["before"], item["label"], item["name"], output["files"]) or
                    _needs_review(result["after"], item["against"], item["name"], output["files"])
                )
            else:
                should_review = item.get("calls") or _needs_review(result, item["label"], item["name"], output["files"])
        except _FAILURES:
            should_review = True
        if should_review:
            review.append(index)
    return {"review": review, "evidence": output | {"results": ordered}}


def query(service: dict, tool: str, request: dict) -> dict:
    """Return review indices for inspect and advisory evidence for deeper searches."""
    try:
        arguments = _prepare(tool, request, service["targets"])
        if tool == "inspect":
            mapped = [item for item in arguments["items"] if item is not None]
            _require(mapped)
            output = _invoke(service, tool, {"items": mapped})
        else:
            output = _invoke(service, tool, arguments)
        _require(isinstance(output, dict) and "error" not in output)
        if tool == "inspect":
            return _inspect(arguments, output)

        if tool == "graph_diff":
            _require(output["name"] == arguments["name"])
            for side in ("left", "right"):
                _require(output[side]["label"] == arguments[side])
            for group in ("callers", "callees"):
                _require(isinstance(output[group]["candidates"], list))
            return {"review": "all", "evidence": output}

        _require(output["fallback"] is True)
        if arguments.get("mode") == "history":
            _require([version["label"] for version in output["versions"]] == arguments["label"].split(","))
        elif tool == "trace" or arguments["mode"] in _SEMANTIC:
            _require(output["configuration_filter"] == arguments.get("configuration"))
            _require(isinstance(output["skipped"], list) and _string(output["status"]))
        return {"review": "all", "evidence": output}
    except _FAILURES as failure:
        return {"review": "all", "reason": type(failure).__name__}


def main() -> None:
    """Only the user-owned environment selects the executable and database."""
    try:
        config = json.loads(Path(_file(os.environ["ADF_UCG_CONFIG"])).read_text(encoding="utf-8-sig"))
        service_name, tool = sys.argv[1:]
        response = query(config[service_name], tool, json.load(sys.stdin.buffer))
    except _FAILURES as failure:
        response = {"review": "all", "reason": type(failure).__name__}
    print(json.dumps(response))


if __name__ == "__main__":
    main()
