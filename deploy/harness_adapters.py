"""Find the code that deploys to each harness.

The deploy core does not name the harnesses. What only one harness needs (how
its artifacts are laid out, and what a deploy registers with it) lives beside
that harness's data, in "harnesses/<name>/deploy/adapter.py". That module
defines ADAPTER, an object that satisfies HarnessAdapter, or only
InstructionTarget for a harness that gets the user's knowledge and no packs.

The adapters are read from the deploy tool's own checkout, not from the
repository being deployed: the repository holds the sources, and the code that
turns them into artifacts belongs to the tool, as the rest of this folder does.
The tool generates for no harness that lacks an adapter.
"""

from __future__ import annotations

import importlib.util
import sys
from dataclasses import dataclass
from functools import cache
from pathlib import Path
from typing import TYPE_CHECKING, Final, Protocol, cast

# The adapters import the modules below themselves, and those modules import this one to find the
# adapters, so the names are imported for the type annotations only.
if TYPE_CHECKING:
    from desired_states import DesiredState, JsonKey, JsonListItem, Registration
    from generators import GenerationResult
    from locations import Locations
    from packs import Repository
    from placeholders import Dialect
    from planners import Plan
    from registrars import HarnessCommand

# Directory that holds a folder for each harness, two levels above this file.
_HARNESSES_DIRECTORY: Final = Path(__file__).resolve().parent.parent / "harnesses"

# Adapter module of a harness, relative to the harness's folder.
_ADAPTER_MODULE_PATH: Final = "deploy/adapter.py"

# Name of the object an adapter module defines.
_ADAPTER_ATTRIBUTE: Final = "ADAPTER"

# Module name an adapter is loaded under. Every adapter file is called "adapter.py", so the
# harness name keeps the modules apart and away from the names of the deploy modules.
_ADAPTER_MODULE_NAME_FORMAT: Final = "adf_harness_{harness}"


@dataclass(frozen=True)
class HarnessContribution:
    """What a deploy leaves for one harness besides the generated artifacts and the instruction file."""

    # Content of the files the harness needs, keyed by root key and path relative to that root.
    files: dict[tuple[str, str], bytes]

    # Keys the tool owns in the harness's shared JSON files, in the order they are written.
    json_keys: tuple[JsonKey, ...] = ()

    # List items the tool owns in the harness's shared JSON files, in the order they are written.
    json_list_items: tuple[JsonListItem, ...] = ()

    # Registrations with the harness, in the order they must be made.
    registrations: tuple[Registration, ...] = ()


class HarnessRegistrar(Protocol):
    """Inspects and changes the registrations of some kinds with one harness."""

    def is_current(self, registration: Registration) -> bool:
        """Return whether the registration exists exactly as described."""
        ...

    def is_present(self, registration: Registration) -> bool:
        """Return whether something is registered under the registration's name."""
        ...

    def add(self, registration: Registration) -> None:
        """Make or refresh a registration. Whether it took effect is checked by the caller."""
        ...

    def remove(self, registration: Registration) -> None:
        """Undo a registration."""
        ...


class InstructionTarget(Protocol):
    """Where a harness reads the instructions every session starts with."""

    # Whether packs are built for the harness. A harness without them gets only the user's knowledge.
    has_packs: bool

    # Root that receives the harness's instruction file and the artifacts outside its marketplace.
    root_key: str

    # Environment variable that redirects the root. It is the one the harness itself honours where
    # the harness has one, so that the tool and the harness look at the same place.
    root_variable: str

    # Directory of the root below the user home when nothing redirects it.
    default_root_directory: str

    # Instruction file every session of the harness reads, relative to the root.
    instruction_file: str

    # Whether the instruction file can import other files. When it can, the blocks the tool writes
    # there name the files; when it cannot, they carry the text of the files.
    can_import_files: bool

    # Whether conditional rules are listed with their triggers and installed paths.
    should_index_rules: bool


class HarnessAdapter(InstructionTarget, Protocol):
    """The part of a deploy that only one harness needs."""

    # How the harness writes what a neutral text refers to, with the defaults of a deploy.
    dialect: Dialect

    # Neutral hook events the harness runs hooks on. A hook on any other event is left out for it.
    hook_events: frozenset[str]

    # Tool matcher of the harness for each neutral kind of tool that names fixed tools. A hook limited
    # to a kind the harness lacks is left out for it.
    hook_tool_matchers: dict[str, str]

    # Whether the harness loads a rule only when a session reads a file its paths match, so that an
    # overlay may limit a rule to some files.
    has_path_scoped_rules: bool

    # Whether the generated plugin carries the hook file, so that an extension can add to that file.
    bundles_hook_file: bool

    # Words that tie a text to the harness. A common source must not contain them.
    specific_words: tuple[str, ...]

    # Folder of a project in which the harness keeps its settings, or None when the deploy does not
    # watch for paths into it. A common source keeps its project files elsewhere.
    project_settings_folder: str | None

    def build(self, repository: Repository, dialect: Dialect) -> GenerationResult:
        """Generate every artifact for the harness in memory.

        The dialect is the harness's own, with the launcher command, the
        distribution root and the Python command of this deploy filled in.
        """
        ...

    def mcp_tool_matcher(self, server: str) -> str:
        """Return the tool matcher of the harness for the tools of the MCP servers whose names start with a text."""
        ...

    def contribute(
        self,
        repository: Repository,
        generation_result: GenerationResult,
        locations: Locations,
        python_command: str,
    ) -> HarnessContribution:
        """Return what a deploy registers with the harness for the generated packs.

        It is asked only when the repository has packs. The generation result
        is the one build returned for this deploy.
        """
        ...

    def registrars(self, locations: Locations, harness_command: HarnessCommand) -> dict[str, HarnessRegistrar]:
        """Return the registrar of each kind of registration the harness's own command line makes."""
        ...

    def find_duplicates(self, desired_state: DesiredState, locations: Locations) -> list[str]:
        """Return what the harness would find twice once the desired state is applied, one sentence each.

        A harness lists both copies of a duplicate without failing, and
        explicit invocation quietly stops working, so each one is reported as
        a conflict before anything is written.
        """
        ...

    def plan_notes(self, plan: Plan, desired_state: DesiredState, locations: Locations) -> tuple[str, ...]:
        """Return what the user should know about how the harness will take the planned result."""
        ...


def adapter_of(harness: str) -> HarnessAdapter:
    """Return the adapter of a harness packs are built for, refusing any other harness."""
    instruction_target = _adapters().get(harness)
    if instruction_target is None or not instruction_target.has_packs:
        raise ValueError(f"unsupported harness: {harness}")

    return cast("HarnessAdapter", instruction_target)


def instruction_target_of(harness: str) -> InstructionTarget:
    """Return where a harness reads its instructions, refusing a harness that has no adapter."""
    instruction_target = _adapters().get(harness)
    if instruction_target is None:
        raise ValueError(f"unsupported harness: {harness}")

    return instruction_target


def pack_harnesses() -> tuple[str, ...]:
    """Return every harness packs are built for, in order of name."""
    return tuple(harness for harness, adapter in _adapters().items() if adapter.has_packs)


def knowledge_only_harnesses() -> tuple[str, ...]:
    """Return every harness that gets only the user's knowledge, in order of name."""
    return tuple(harness for harness, adapter in _adapters().items() if not adapter.has_packs)


def selectable_harnesses() -> tuple[str, ...]:
    """Return every harness a selection may name: those that get packs, then those that get only knowledge."""
    return (*pack_harnesses(), *knowledge_only_harnesses())


def instruction_targets() -> tuple[InstructionTarget, ...]:
    """Return the adapter of every harness, in order of harness name."""
    return tuple(_adapters().values())


def has_path_scoped_rules(harness: str) -> bool:
    """Return whether a harness loads a rule only with the files its paths match. An unknown harness does not."""
    return (harness in pack_harnesses() and adapter_of(harness).has_path_scoped_rules)


def bundles_hook_file(harness: str) -> bool:
    """Return whether a harness's generated plugin carries the hook file. An unknown harness's does not."""
    return (harness in pack_harnesses() and adapter_of(harness).bundles_hook_file)


@cache
def _adapters() -> dict[str, InstructionTarget]:
    """Load every adapter once, keyed by harness name in order of name."""
    adapters: dict[str, InstructionTarget] = {}
    for adapter_path in sorted(_HARNESSES_DIRECTORY.glob(f"*/{_ADAPTER_MODULE_PATH}")):
        harness = adapter_path.parent.parent.name
        adapters[harness] = _load_adapter(harness, adapter_path)

    return adapters


def _load_adapter(harness: str, adapter_path: Path) -> InstructionTarget:
    """Load one adapter module and return the adapter it defines."""
    module_name = _ADAPTER_MODULE_NAME_FORMAT.format(harness=harness.replace("-", "_"))
    module_spec = importlib.util.spec_from_file_location(module_name, adapter_path)
    if module_spec is None or module_spec.loader is None:
        raise ImportError(f"cannot load the adapter of harness '{harness}' from {adapter_path}")

    adapter_module = importlib.util.module_from_spec(module_spec)
    # A dataclass in the module looks its module up by name while it is being defined.
    sys.modules[module_name] = adapter_module
    module_spec.loader.exec_module(adapter_module)
    instruction_target: InstructionTarget = getattr(adapter_module, _ADAPTER_ATTRIBUTE)
    return instruction_target
