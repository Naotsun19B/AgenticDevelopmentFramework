"""Command-line entry point of the ADF deploy tool.

Commands:

    validate    Check the neutral sources and print the findings.
    generate    Validate, then generate the artifacts of one or all harnesses
                into an output directory. With --dry-run, print what would
                change and write nothing.

The tool only writes below the output directory it is given. Registering the
generated artifacts with a harness is not part of this minimal version.
"""

from __future__ import annotations

import argparse
import sys
from pathlib import Path
from typing import Final

from generators import SUPPORTED_HARNESSES, build_artifacts, compare_with_directory, write_artifacts
from packs import Repository, RepositoryError, load_repository
from validators import Finding, has_errors, validate_repository

# Exit code when everything succeeded.
EXIT_SUCCESS: Final = 0

# Exit code when the sources have errors, so nothing was generated.
EXIT_INVALID: Final = 1

# Exit code when the tool itself could not run (unreadable file, bad argument).
EXIT_FAILURE: Final = 2

# Value of --target that selects every supported harness.
_ALL_TARGETS: Final = "all"


def main(arguments: list[str] | None = None) -> int:
    """Run the command line and return the process exit code."""
    parser = _build_parser()
    parsed_arguments = parser.parse_args(arguments)
    repository_root = Path(parsed_arguments.repository).resolve()
    try:
        repository = load_repository(repository_root)
    except RepositoryError as error:
        print(f"error: {error}", file=sys.stderr)
        return EXIT_FAILURE

    findings = validate_repository(repository)
    _print_findings(findings)
    if has_errors(findings):
        print("Validation failed. Nothing was generated.")
        return EXIT_INVALID

    if parsed_arguments.command == "validate":
        print(_summary(repository))
        return EXIT_SUCCESS

    harnesses = (SUPPORTED_HARNESSES if parsed_arguments.target == _ALL_TARGETS else (parsed_arguments.target,))
    output_root = Path(parsed_arguments.output).resolve()
    if _is_inside(output_root, repository_root):
        print("error: the output directory must be outside the repository", file=sys.stderr)
        return EXIT_FAILURE

    for harness in harnesses:
        _generate(repository, harness, output_root / harness, parsed_arguments.dry_run)

    return EXIT_SUCCESS


def _build_parser() -> argparse.ArgumentParser:
    """Build the argument parser."""
    parser = argparse.ArgumentParser(
        prog="adf_deploy",
        description="Validate the ADF sources and generate harness artifacts.",
    )
    parser.add_argument(
        "--repository",
        default=str(Path(__file__).resolve().parent.parent),
        help="repository root (default: the repository this script belongs to)",
    )
    commands = parser.add_subparsers(dest="command", required=True)
    commands.add_parser("validate", help="check the neutral sources")
    generate_parser = commands.add_parser("generate", help="generate harness artifacts")
    generate_parser.add_argument("--target", choices=(*SUPPORTED_HARNESSES, _ALL_TARGETS), default=_ALL_TARGETS)
    generate_parser.add_argument(
        "--output",
        required=True,
        help="directory that receives one sub-directory per harness",
    )
    generate_parser.add_argument("--dry-run", action="store_true", help="print the differences and write nothing")
    return parser


def _is_inside(path: Path, parent: Path) -> bool:
    """Return whether a path is the parent directory or lies below it."""
    return path == parent or parent in path.parents


def _summary(repository: Repository) -> str:
    """Describe what was loaded, in one line."""
    skill_count = sum(len(pack.skills) for pack in repository.packs) + len(repository.standalone_skills)
    role_count = sum(len(pack.roles) for pack in repository.packs)
    return f"Valid: {len(repository.packs)} pack(s), {skill_count} skill(s), {role_count} role(s)."


def _print_findings(findings: list[Finding]) -> None:
    """Print the findings, one per line."""
    for finding in findings:
        print(f"{finding.severity}: {finding.location}: {finding.message}")


def _generate(repository: Repository, harness: str, harness_output: Path, is_dry_run: bool) -> None:
    """Generate the artifacts of one harness, or print what would change."""
    generation_result = build_artifacts(repository, harness)
    difference = compare_with_directory(generation_result.artifacts, harness_output)
    change_count = len(difference.added) + len(difference.changed) + len(difference.removed)
    print(f"[{harness}] {harness_output}")
    labelled_paths = (("add", difference.added), ("change", difference.changed), ("remove", difference.removed))
    for label, relative_paths in labelled_paths:
        for relative_path in relative_paths:
            print(f"  {label:<7}{relative_path}")

    for note in generation_result.notes:
        print(f"  note   {note}")

    if change_count == 0:
        print("  up to date")
        return

    if is_dry_run:
        print(f"  dry run: {change_count} file(s) would change")
        return

    write_artifacts(generation_result.artifacts, harness_output)
    print(f"  wrote {len(generation_result.artifacts)} file(s)")


if __name__ == "__main__":
    sys.exit(main())
