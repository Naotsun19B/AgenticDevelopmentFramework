"""Send a Paseo agent message without interrupting the recipient or logging its text."""

import argparse
import json
import os
import shutil
import subprocess
import sys
import tempfile
import uuid
from pathlib import Path

from coord import coordination_root


def agent_id(value: str) -> str:
    """Only pass canonical agent IDs through the Windows CLI wrapper."""
    if not value or str(uuid.UUID(value)) != value:
        raise ValueError("Expected a full Paseo agent UUID")
    return value


def dispatch(recipient: str, text: str) -> dict:
    """Use a file so that message text never becomes a shell argument."""
    executable = shutil.which("paseo")
    if not executable:
        raise FileNotFoundError("Paseo CLI not found")

    with tempfile.TemporaryDirectory(prefix="adf-paseo-") as directory:
        Path(directory, "message.txt").write_text(text, encoding="utf-8", newline="")
        result = subprocess.run(
            [
                executable, "agent", "send", recipient, "--behavior", "steer", "--no-wait",
                "--json", "--prompt-file", "message.txt",
            ],
            cwd=directory,
            capture_output=True,
            encoding="utf-8",
            timeout=30,
            check=True,
        )
    receipt = json.loads(result.stdout)
    if not isinstance(receipt, dict) or receipt.get("agentId") != recipient:
        raise ValueError("Unrecognized Paseo receipt")
    return receipt


def exchange(action: str, address: str, body: str = "") -> dict:
    """Correlate replies locally. Only the addressed session can acknowledge receipt."""
    sender = agent_id(os.environ.get("PASEO_AGENT_ID", ""))
    identifier = (str(uuid.uuid4()) if action == "send" else agent_id(address))
    folder = coordination_root() / "paseo-messages" / identifier
    metadata = folder / "route.json"
    if action == "send":
        recipient = agent_id(address)
        if recipient == sender or not body.strip():
            raise ValueError("Expected another agent and a nonempty message")
        folder.mkdir(parents=True)
        route = {"sender": sender, "recipient": recipient}
        metadata.write_text(json.dumps(route), encoding="utf-8")
    else:
        route = json.loads(metadata.read_text(encoding="utf-8"))
        if action == "status":
            if sender != route["sender"]:
                raise ValueError("Only the sender may check this message")
            for marker in ("replied", "received", "sent", "queued", "failed", "unknown"):
                if (folder / marker).is_file():
                    return {"id": identifier, **route, "state": marker}
            return {"id": identifier, **route, "state": "unknown"}

        if sender != route["recipient"]:
            raise ValueError("Wrong recipient")
        recipient = agent_id(route["sender"])
        (folder / "received").touch()
        if action == "ack":
            return {"id": identifier, "state": "received"}

        if action != "reply" or not body.strip():
            raise ValueError("Expected a nonempty reply")

    # Keep the original body intact, including multiline engine-window notices.
    header = (f"reply {identifier}" if action == "reply" else f"message {identifier}")
    state = "unknown"
    try:
        receipt = dispatch(recipient, f"[session-coordination] {header}\n{body}")
        status = receipt.get("status")
        if status in ("sent", "queued"):
            state = status
        elif status == "error":
            state = "failed"
    except (FileNotFoundError, subprocess.CalledProcessError) as error:
        state = "failed"
        receipt = {"message": str(error)}
    except (OSError, subprocess.TimeoutExpired, ValueError) as error:
        receipt = {"message": str(error)}

    if action == "send":
        (folder / state).touch()
    elif state in ("sent", "queued"):
        (folder / "replied").touch()
    return {"id": identifier, "to": recipient, "state": state, "receipt": receipt}


def main() -> int:
    """Read the message from UTF-8 stdin and show a machine-readable receipt."""
    parser = argparse.ArgumentParser()
    parser.add_argument("action", choices=("send", "ack", "reply", "status"))
    parser.add_argument("address")
    arguments = parser.parse_args()
    try:
        body = (sys.stdin.buffer.read().decode("utf-8") if arguments.action in ("send", "reply") else "")
        outcome = exchange(arguments.action, arguments.address, body)
    except (OSError, ValueError, KeyError) as error:
        outcome = {"state": "failed", "message": str(error)}
    print(json.dumps(outcome, ensure_ascii=False))
    return int(outcome["state"] in ("failed", "unknown"))


if __name__ == "__main__":
    raise SystemExit(main())
