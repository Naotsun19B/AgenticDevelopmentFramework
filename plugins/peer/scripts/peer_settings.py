"""Settings of the peer pack: where they live, how they are read and written, and what a peer is.

The settings are one file per user in the user data area. They hold the peers
(other agents, or any command line, that can be started as a separate process)
and the uses (named purposes a caller asks a peer for, such as a second opinion
or a piece of work). The pack does not act on what a use means: callers choose
the names. It lists the uses the framework's callers ask for only so that a
settings screen can offer them before they are set.

A use may say something different for the requests of one asking harness: which
peers to try, and whether a peer of that harness may take them. What such an
override leaves out follows the use.

The second opinion is split into fields: "opinion" is the general one, and a use
named "opinion-<field>" (such as "opinion-code-review") is the second opinion of
one field. A field takes from "opinion" every value it does not hold itself. For
a request from one asking harness, each value (the peers, the permission for the
same harness) is looked up in the field first (its override of that harness,
then its own value), and only when the field holds neither, in "opinion" (its
override of that harness, then its own value). The switch is looked up in the
field, then in "opinion". So settings that hold only "opinion" route every field
as they route "opinion", and a value set for a field is never overruled by one
set for "opinion".

A peer names its command either as a list (started as it is) or as a name.
A name is looked up first in the commands of the install selection, so that
a command line written there for the deploy tool is not written twice, and
otherwise on the search path.

Settings that cannot be read are treated as empty, so a broken file never
starts a peer by accident. Writing to such a file is refused instead: the
user's file is never overwritten by something made from nothing.
"""

from __future__ import annotations

import json
import os
import shutil
from collections.abc import Callable
from dataclasses import dataclass
from pathlib import Path
from typing import Final

# Environment variable that moves the user data area.
_USER_DATA_VARIABLE: Final = "ADF_HOME"

# Directory of the user data area below the user home, when the variable is not set.
_USER_DATA_DIRECTORY: Final = ".adf"

# Settings of this pack, relative to the user data area.
_SETTINGS_PATH: Final = "config/peer.json"

# Install selection of the deploy tool, relative to the user data area. Its commands are shared.
_DEPLOY_SELECTION_PATH: Final = "config/deploy.json"

# Records of the runs, relative to the user data area.
_RUNS_PATH: Final = "state/peer/runs"

# Template of the peers, beside this script.
_TEMPLATE_PATH: Final = Path(__file__).resolve().parent / "peers.template.json"

# Keys of the settings file.
KEY_PEERS: Final = "peers"
KEY_USES: Final = "uses"
KEY_IDLE_TIMEOUT: Final = "idleTimeoutSeconds"
KEY_KEEP_RUNS: Final = "keepRuns"

# Keys of one peer.
KEY_HARNESS: Final = "harness"
KEY_COMMAND: Final = "command"
KEY_READ_ARGUMENTS: Final = "readArguments"
KEY_WRITE_ARGUMENTS: Final = "writeArguments"
KEY_LAST_MESSAGE: Final = "lastMessage"

# Keys of one use.
KEY_PEER: Final = "peer"
KEY_ALLOW_SAME_HARNESS: Final = "allowSameHarness"
KEY_ENABLED: Final = "enabled"

# Key of one use that maps an asking harness to what the use does differently for its requests.
KEY_BY_HARNESS: Final = "byHarness"

# Key of the install selection that maps a command name to the command line that starts it.
_KEY_COMMANDS: Final = "commands"

# Use of the general second opinion, whose values every field of the second opinion inherits.
OPINION_USE: Final = "opinion"

# Prefix of the name of a use that is one field of the second opinion and inherits from the general one.
_OPINION_FIELD_PREFIX: Final = f"{OPINION_USE}-"

# Where a value of a use came from: the use's override of the asking harness.
SOURCE_HARNESS: Final = "harness"

# Where a value of a use came from: the use's own value for every asking harness, or the default when it has none.
SOURCE_USE: Final = "use"

# Where a value of a use came from: the use it inherits from, because the use itself holds no such value.
SOURCE_INHERITED: Final = "inherited"

# Direction of a request: the peer only reads the project.
MODE_READ: Final = "read"

# Direction of a request: the peer may write inside the project.
MODE_WRITE: Final = "write"

# Every direction of a request.
MODES: Final = (MODE_READ, MODE_WRITE)

# The peer writes its last message to the file named by the placeholder below.
LAST_MESSAGE_FILE: Final = "file"

# The peer prints JSON lines; the last message is the text of the last line that reports the result.
LAST_MESSAGE_STREAM_JSON: Final = "stream-json"

# The whole output of the peer is its last message.
LAST_MESSAGE_STDOUT: Final = "stdout"

# Every way of taking the last message out of a run.
LAST_MESSAGE_MODES: Final = (LAST_MESSAGE_FILE, LAST_MESSAGE_STREAM_JSON, LAST_MESSAGE_STDOUT)

# Stands for the absolute path of the project root in the arguments of a peer.
PROJECT_ROOT_PLACEHOLDER: Final = "{project_root}"

# Stands for the file of the last message of one run in the arguments of a peer.
LAST_MESSAGE_FILE_PLACEHOLDER: Final = "{last_message_file}"

# Stands for the file of the prompt of one run, for a peer that does not read its prompt from standard input.
PROMPT_FILE_PLACEHOLDER: Final = "{prompt_file}"

# Stands for the folder of the records of one run, for a peer that must be given access to the prompt's folder.
RUN_FOLDER_PLACEHOLDER: Final = "{run_folder}"

# Seconds without any output after which a run is stopped, when the settings name none.
DEFAULT_IDLE_TIMEOUT_SECONDS: Final = 600.0

# Number of run records kept, when the settings name none.
DEFAULT_KEEP_RUNS: Final = 50

# Finds a command on the search path and returns its full path, or None.
ExecutableFinder = Callable[[str], str | None]


@dataclass(frozen=True)
class LoadedSettings:
    """The settings file as it was found."""

    # Path of the settings file.
    path: Path

    # Whether a file exists at that path.
    exists: bool

    # Why an existing file cannot be used, or an empty string when it can (or does not exist).
    problem: str

    # Content of the file. Empty when the file is missing or cannot be used.
    content: dict[str, object]

    @property
    def can_be_written(self) -> bool:
        """Return whether a change may be written back: only to a file that exists and could be read."""
        return (self.exists and not self.problem)


@dataclass(frozen=True)
class PeerDefinition:
    """One peer of the settings, as far as it could be understood."""

    # Name of the peer in the settings.
    name: str

    # Harness the peer belongs to, or None when it belongs to none (it is then never the asking harness).
    harness: str | None

    # Command name, command line, or None when the setting is neither.
    command: str | tuple[str, ...] | None

    # Arguments for a read-only request, or None when the peer cannot take one.
    read_arguments: tuple[str, ...] | None

    # Arguments for a request that may write, or None when the peer cannot take one.
    write_arguments: tuple[str, ...] | None

    # How the last message is taken out of a run.
    last_message: str

    def arguments_for(self, mode: str) -> tuple[str, ...] | None:
        """Return the arguments for a request in the given direction, or None when the peer has none."""
        return (self.read_arguments if mode == MODE_READ else self.write_arguments)


@dataclass(frozen=True)
class UseSettings:
    """The settings of one use."""

    # Names of the peers the use goes to, in the order they are tried. Empty when it names none.
    peer_names: tuple[str, ...]

    # Whether the use may go to a peer of the asking harness.
    allows_same_harness: bool

    # Whether the use goes to a peer at all.
    is_enabled: bool

    # Use whose values this use takes for what it does not hold itself, or None when it inherits from none.
    inherits_from: str | None = None

    # Where the peers came from: SOURCE_HARNESS, SOURCE_USE or SOURCE_INHERITED.
    peer_source: str = SOURCE_USE

    # Where the permission for the same harness came from: SOURCE_HARNESS, SOURCE_USE or SOURCE_INHERITED.
    same_harness_source: str = SOURCE_USE

    # Where the switch came from: SOURCE_USE or SOURCE_INHERITED.
    enabled_source: str = SOURCE_USE


@dataclass(frozen=True)
class HarnessOverride:
    """What a use does differently for the requests of one asking harness. None stands for "as the use"."""

    # Names of the peers to try in order, or None to try those of the use. Empty when it names none.
    peer_names: tuple[str, ...] | None

    # Whether a peer of the asking harness may take the request, or None to follow the use.
    allows_same_harness: bool | None


@dataclass(frozen=True)
class KnownUse:
    """A use the callers of the framework ask for."""

    # Name of the use.
    name: str

    # Direction its requests are made in.
    mode: str

    # What the use is for, in a few words.
    description: str


# Uses the callers of the framework ask for, in the order a settings screen shows them.
KNOWN_USES: Final = (
    KnownUse(
        name=OPINION_USE,
        mode=MODE_READ,
        description="Second opinions on general questions, and the default of every field",
    ),
    KnownUse(name="opinion-code-review", mode=MODE_READ, description="Second opinions of code and design reviews"),
    KnownUse(name="opinion-writing", mode=MODE_READ, description="Second opinions of article reviews"),
    KnownUse(name="work", mode=MODE_WRITE, description="Work requests"),
    KnownUse(name="workflow-build", mode=MODE_WRITE, description="Builds the workflow pack hands over"),
    KnownUse(name="workflow-test", mode=MODE_WRITE, description="Test runs the workflow pack hands over"),
    KnownUse(name="workflow-fix", mode=MODE_WRITE, description="Small fixes the workflow pack hands over"),
)


def user_data_directory() -> Path:
    """Return the user data area."""
    configured_directory = os.environ.get(_USER_DATA_VARIABLE, "")
    return (Path(configured_directory) if configured_directory else Path.home() / _USER_DATA_DIRECTORY)


def settings_path() -> Path:
    """Return the path of the settings file."""
    return user_data_directory() / _SETTINGS_PATH


def deploy_selection_path() -> Path:
    """Return the path of the install selection whose commands the peers share."""
    return user_data_directory() / _DEPLOY_SELECTION_PATH


def runs_directory() -> Path:
    """Return the folder that holds one folder per run."""
    return user_data_directory() / _RUNS_PATH


def template_path() -> Path:
    """Return the path of the template of the peers."""
    return _TEMPLATE_PATH


def load_settings(path: Path | None = None) -> LoadedSettings:
    """Read the settings file. A file that cannot be used is reported, and its content is treated as empty."""
    file_path = (path if path is not None else settings_path())
    if not file_path.exists():
        return LoadedSettings(path=file_path, exists=False, problem="", content={})

    if not file_path.is_file():
        return LoadedSettings(path=file_path, exists=True, problem="not a file", content={})

    try:
        stored_content = json.loads(file_path.read_text(encoding="utf-8-sig"))
    except (OSError, UnicodeDecodeError, json.JSONDecodeError) as error:
        return LoadedSettings(path=file_path, exists=True, problem=f"not readable as JSON: {error}", content={})

    if not isinstance(stored_content, dict):
        return LoadedSettings(path=file_path, exists=True, problem="the top level is not an object", content={})

    return LoadedSettings(path=file_path, exists=True, problem="", content=stored_content)


def write_settings(path: Path, content: dict[str, object]) -> None:
    """Write the settings file whole, through a temporary file so a failed write leaves the old file."""
    path.parent.mkdir(parents=True, exist_ok=True)
    temporary_path = path.with_name(f"{path.name}.{os.getpid()}.tmp")
    temporary_path.write_text(json.dumps(content, ensure_ascii=False, indent=2) + "\n", encoding="utf-8", newline="\n")
    os.replace(temporary_path, path)


def load_template() -> dict[str, object]:
    """Return the peers of the template, or an empty mapping when the template cannot be read."""
    try:
        template_content = json.loads(_TEMPLATE_PATH.read_text(encoding="utf-8"))
    except (OSError, UnicodeDecodeError, json.JSONDecodeError):
        return {}

    template_peers = (template_content.get(KEY_PEERS) if isinstance(template_content, dict) else None)
    return (template_peers if isinstance(template_peers, dict) else {})


def stored_peers(content: dict[str, object]) -> dict[str, object]:
    """Return the peers of the settings as they are stored, or an empty mapping when there are none."""
    peers = content.get(KEY_PEERS)
    return (peers if isinstance(peers, dict) else {})


def stored_uses(content: dict[str, object]) -> dict[str, object]:
    """Return the uses of the settings as they are stored, or an empty mapping when there are none."""
    uses = content.get(KEY_USES)
    return (uses if isinstance(uses, dict) else {})


def parse_peer(name: str, stored_peer: object) -> PeerDefinition | None:
    """Return the peer a stored definition describes, or None when the definition is not an object."""
    if not isinstance(stored_peer, dict):
        return None

    harness = stored_peer.get(KEY_HARNESS)
    stored_command = stored_peer.get(KEY_COMMAND)
    command: str | tuple[str, ...] | None = None
    if isinstance(stored_command, str) and stored_command != "":
        command = stored_command
    elif _is_word_list(stored_command):
        command = tuple(stored_command)

    last_message = stored_peer.get(KEY_LAST_MESSAGE)
    return PeerDefinition(
        name=name,
        harness=(harness if isinstance(harness, str) else None),
        command=command,
        read_arguments=_arguments(stored_peer.get(KEY_READ_ARGUMENTS)),
        write_arguments=_arguments(stored_peer.get(KEY_WRITE_ARGUMENTS)),
        last_message=(last_message if last_message in LAST_MESSAGE_MODES else LAST_MESSAGE_STDOUT),
    )


def parent_use(use_name: str) -> str | None:
    """Return the use whose values a use takes for what it does not hold itself, or None when it inherits from none.

    Every field of the second opinion ("opinion-<field>") inherits from the general second opinion.
    """
    is_opinion_field = (use_name.startswith(_OPINION_FIELD_PREFIX) and len(use_name) > len(_OPINION_FIELD_PREFIX))
    return (OPINION_USE if is_opinion_field else None)


def use_settings(content: dict[str, object], use_name: str, host_harness: str | None = None) -> UseSettings:
    """Return the settings of a use for the requests of an asking harness. A use the settings do not name goes nowhere.

    The peer of a use is one name, or a list of names tried in order. Anything
    else names no peer. The override of the asking harness, when the use has
    one, replaces the peers and the permission for the same harness it names.
    A use that inherits takes each value it holds neither in its override nor
    itself from the use it inherits from, looked up the same way. Without an
    asking harness, only the uses' own values are looked up.
    """
    inherits_from = parent_use(use_name)
    stored_peer, peer_source = _lookup_value(content, use_name, host_harness, KEY_PEER)
    stored_permission, same_harness_source = _lookup_value(content, use_name, host_harness, KEY_ALLOW_SAME_HARNESS)
    stored_switch, enabled_source = _lookup_value(content, use_name, None, KEY_ENABLED)
    return UseSettings(
        peer_names=_peer_names(stored_peer),
        allows_same_harness=(stored_permission is True),
        is_enabled=(stored_switch is not False),
        inherits_from=inherits_from,
        peer_source=peer_source,
        same_harness_source=same_harness_source,
        enabled_source=enabled_source,
    )


def harness_overrides(content: dict[str, object], use_name: str) -> dict[str, HarnessOverride]:
    """Return the overrides of a use by asking harness, leaving out every one that is not an object.

    A key the override leaves out follows the use. A peer that is there but is
    neither a name nor a list of names names no peer, and a permission that is
    there but is not true denies, as they do for the use itself.
    """
    stored_overrides = _use_values(content, use_name).get(KEY_BY_HARNESS)
    if not isinstance(stored_overrides, dict):
        return {}

    return {
        harness: HarnessOverride(
            peer_names=(_peer_names(stored_override[KEY_PEER]) if KEY_PEER in stored_override else None),
            allows_same_harness=(
                (stored_override[KEY_ALLOW_SAME_HARNESS] is True)
                if KEY_ALLOW_SAME_HARNESS in stored_override
                else None
            ),
        )
        for harness, stored_override in stored_overrides.items()
        if isinstance(harness, str) and harness != "" and isinstance(stored_override, dict)
    }


def idle_timeout_seconds(content: dict[str, object]) -> float:
    """Return the seconds without output after which a run is stopped."""
    stored_value = content.get(KEY_IDLE_TIMEOUT)
    is_usable = (
        isinstance(stored_value, (int, float)) and
        not isinstance(stored_value, bool) and
        stored_value > 0
    )
    return (float(stored_value) if is_usable else DEFAULT_IDLE_TIMEOUT_SECONDS)


def keep_runs(content: dict[str, object]) -> int:
    """Return how many run records are kept. At least the run that just ended is always kept."""
    stored_value = content.get(KEY_KEEP_RUNS)
    is_usable = (isinstance(stored_value, int) and not isinstance(stored_value, bool) and stored_value >= 1)
    return (stored_value if is_usable else DEFAULT_KEEP_RUNS)


def load_deploy_commands(path: Path | None = None) -> dict[str, tuple[str, ...]]:
    """Return the command lines the install selection names, leaving out every one that is not a list of words."""
    file_path = (path if path is not None else deploy_selection_path())
    try:
        selection_content = json.loads(file_path.read_text(encoding="utf-8-sig"))
    except (OSError, UnicodeDecodeError, json.JSONDecodeError):
        return {}

    stored_commands = (selection_content.get(_KEY_COMMANDS) if isinstance(selection_content, dict) else None)
    if not isinstance(stored_commands, dict):
        return {}

    return {
        command_name: tuple(command_line)
        for command_name, command_line in stored_commands.items()
        if _is_word_list(command_line)
    }


def resolve_command(peer: PeerDefinition, deploy_commands: dict[str, tuple[str, ...]]) -> tuple[str, ...]:
    """Return the command line that starts a peer, before its arguments, or an empty tuple when it has none."""
    if isinstance(peer.command, tuple):
        return peer.command

    if isinstance(peer.command, str):
        return deploy_commands.get(peer.command, (peer.command,))

    return ()


def find_program(program: str, find_executable: ExecutableFinder = shutil.which) -> str | None:
    """Return the full path of a program.

    An absolute path is used as it is when it is a file; any other name is looked up on the search path.
    """
    if Path(program).is_absolute():
        return (program if Path(program).is_file() else None)

    return find_executable(program)


def expand_arguments(
    arguments: tuple[str, ...],
    project_root: Path,
    last_message_file: Path,
    prompt_file: Path,
) -> list[str]:
    """Return the arguments with the placeholders replaced by the values of one run."""
    return [
        argument
        .replace(PROJECT_ROOT_PLACEHOLDER, str(project_root))
        .replace(LAST_MESSAGE_FILE_PLACEHOLDER, str(last_message_file))
        .replace(PROMPT_FILE_PLACEHOLDER, str(prompt_file))
        .replace(RUN_FOLDER_PLACEHOLDER, str(prompt_file.parent))
        for argument in arguments
    ]


def template_differences(content: dict[str, object], template_peers: dict[str, object]) -> tuple[list[str], list[str]]:
    """Return the template's peers the settings lack, and those the settings define differently."""
    peers = stored_peers(content)
    missing_names = [name for name in template_peers if name not in peers]
    differing_names = [
        name
        for name, template_peer in template_peers.items()
        if name in peers and peers[name] != template_peer
    ]
    return (missing_names, differing_names)


def _use_values(content: dict[str, object], use_name: str) -> dict[str, object]:
    """Return the stored values of a use, or an empty mapping when the use is missing or not an object."""
    stored_use = stored_uses(content).get(use_name)
    return (stored_use if isinstance(stored_use, dict) else {})


def _lookup_value(
    content: dict[str, object],
    use_name: str,
    host_harness: str | None,
    value_key: str,
) -> tuple[object, str]:
    """Return the stored value of a key for a request of a use, and where it came from.

    The use is looked at first, then the use it inherits from. In each, the
    override of the asking harness comes before the use's own value. A key that
    is there counts, whatever its value, as it does for the use itself. The
    value is None when no use holds the key; it then comes from the use itself
    (its default) or, for a use that inherits, from the use it inherits from.
    """
    inherits_from = parent_use(use_name)
    looked_up_uses = ((use_name, False), *(((inherits_from, True),) if inherits_from is not None else ()))
    for looked_up_use, is_inherited in looked_up_uses:
        use_values = _use_values(content, looked_up_use)
        stored_overrides = use_values.get(KEY_BY_HARNESS)
        stored_override = (
            stored_overrides.get(host_harness)
            if host_harness is not None and isinstance(stored_overrides, dict)
            else None
        )
        if isinstance(stored_override, dict) and value_key in stored_override:
            return (stored_override[value_key], (SOURCE_INHERITED if is_inherited else SOURCE_HARNESS))

        if value_key in use_values:
            return (use_values[value_key], (SOURCE_INHERITED if is_inherited else SOURCE_USE))

    return (None, (SOURCE_INHERITED if inherits_from is not None else SOURCE_USE))


def _peer_names(stored_peer: object) -> tuple[str, ...]:
    """Return the names of the peers a stored value names, in order and without repeats."""
    if isinstance(stored_peer, str) and stored_peer != "":
        return (stored_peer,)

    if _is_word_list(stored_peer):
        return tuple(dict.fromkeys(stored_peer))

    return ()


def _arguments(stored_arguments: object) -> tuple[str, ...] | None:
    """Return stored arguments when they are a non-empty list of strings, otherwise None."""
    is_usable = (
        isinstance(stored_arguments, list) and
        len(stored_arguments) > 0 and
        all(isinstance(argument, str) for argument in stored_arguments)
    )
    return (tuple(stored_arguments) if is_usable else None)


def _is_word_list(value: object) -> bool:
    """Return whether a value is a non-empty list of non-empty strings."""
    return (
        isinstance(value, list) and
        len(value) > 0 and
        all(isinstance(part, str) and part != "" for part in value)
    )
