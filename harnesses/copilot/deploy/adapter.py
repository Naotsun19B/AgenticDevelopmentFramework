"""Deploy to the GitHub Copilot CLI.

No pack is built for it, so neither the rules of the packs nor their skills,
roles and hooks reach it. It gets only the user's knowledge, written into the
instruction file every session reads.

The deploy core loads this module by its path; the deploy modules are on the
import path then, as they are for every deploy module.
"""

from __future__ import annotations

from typing import Final

# Root key of the GitHub Copilot CLI home directory.
_ROOT_KEY: Final = "copilot"

# Environment variable with which the Copilot CLI itself moves its home directory.
_ROOT_VARIABLE: Final = "COPILOT_HOME"

# Home directory below the user home when nothing moves it.
_DEFAULT_ROOT_DIRECTORY: Final = ".copilot"

# Instruction file every Copilot CLI session reads, relative to its home directory.
_INSTRUCTION_FILE: Final = "copilot-instructions.md"


class CopilotTarget:
    """Where the Copilot CLI reads the instructions every session starts with."""

    # No pack is built for the Copilot CLI.
    has_packs: bool = False

    # The Copilot CLI's home directory.
    root_key: str = _ROOT_KEY

    # Variable that moves the home directory.
    root_variable: str = _ROOT_VARIABLE

    # Home directory below the user home.
    default_root_directory: str = _DEFAULT_ROOT_DIRECTORY

    # Instruction file every session reads.
    instruction_file: str = _INSTRUCTION_FILE

    # The Copilot CLI reads its instruction file as it is, without importing other files.
    can_import_files: bool = False

    # Whether to reference conditional rules from the instruction file.
    should_index_rules: bool = False


# The adapter the deploy core loads.
ADAPTER: Final = CopilotTarget()
