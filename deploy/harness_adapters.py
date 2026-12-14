"""Find the code that deploys to each harness.

The deploy core does not name the harnesses. What only one harness needs (how
its artifacts are laid out, and what a deploy registers with it) lives beside
that harness's data, in "harnesses/<name>/deploy/adapter.py". That module
defines ADAPTER, an object that satisfies HarnessAdapter.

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
from typing import TYPE_CHECKING, Final, Protocol

# The adapters import the modules below themselves, and those modules import this one to find the
# adapters, so the names are imported for the type annotations only.
if TYPE_CHECKING:
    from desired_states import JsonKey, JsonListItem, Registration
    from generators import GenerationResult
    from locations import Locations
    from packs import Repository
    from placeholders import Dialect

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


class HarnessAdapter(Protocol):
    """The part of a deploy that only one harness needs."""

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


def adapter_of(harness: str) -> HarnessAdapter:
    """Return the adapter of a harness, refusing a harness that has none."""
    harness_adapter = _adapters().get(harness)
    if harness_adapter is None:
        raise ValueError(f"unsupported harness: {harness}")

    return harness_adapter


@cache
def _adapters() -> dict[str, HarnessAdapter]:
    """Load every adapter once, keyed by harness name."""
    adapters: dict[str, HarnessAdapter] = {}
    for adapter_path in sorted(_HARNESSES_DIRECTORY.glob(f"*/{_ADAPTER_MODULE_PATH}")):
        harness = adapter_path.parent.parent.name
        adapters[harness] = _load_adapter(harness, adapter_path)

    return adapters


def _load_adapter(harness: str, adapter_path: Path) -> HarnessAdapter:
    """Load one adapter module and return the adapter it defines."""
    module_name = _ADAPTER_MODULE_NAME_FORMAT.format(harness=harness.replace("-", "_"))
    module_spec = importlib.util.spec_from_file_location(module_name, adapter_path)
    if module_spec is None or module_spec.loader is None:
        raise ImportError(f"cannot load the adapter of harness '{harness}' from {adapter_path}")

    adapter_module = importlib.util.module_from_spec(module_spec)
    # A dataclass in the module looks its module up by name while it is being defined.
    sys.modules[module_name] = adapter_module
    module_spec.loader.exec_module(adapter_module)
    harness_adapter: HarnessAdapter = getattr(adapter_module, _ADAPTER_ATTRIBUTE)
    return harness_adapter
