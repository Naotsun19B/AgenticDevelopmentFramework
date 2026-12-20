"""Command-line entry point of the ADF deploy tool.

Commands:

    validate    Check the neutral sources and print the findings.
    generate    Validate, then generate the artifacts of one or all harnesses
                into an output directory, for inspection. With --dry-run,
                print what would change and write nothing.
    init        Write the install selection for this machine if there is none.
    apply       Validate, then make the machine match the selection: write the
                generated files, merge the settings entries and register with
                the harnesses and the development environments. With --dry-run,
                print the plan and stop.
    uninstall   Remove everything the tool installed. The selection is kept.
    rollback    Return to the state the last apply, uninstall or rollback replaced.
    status      Show where things are and whether the machine is up to date.

The tool changes only what its install record says it owns. Anything else that
is in the way is reported as a conflict, and a plan with conflicts is not applied.
"""

from __future__ import annotations

import argparse
import dataclasses
import json
import os
import sys
from dataclasses import dataclass
from pathlib import Path
from typing import Final

from appliers import ApplyError, apply_plan, previous_state
from desired_states import (
    EMPTY_STATE,
    REGISTRATION_PASEO_PLUGIN,
    REGISTRATION_VSCODE_EXTENSION,
    REGISTRATION_VSCODE_MARKETPLACE_EXTENSION,
    DesiredState,
    build_desired_state,
)
from duplicates import find_duplicates
from environments import (
    MusePanel,
    PaseoPlugin,
    load_muse_panels,
    load_paseo_plugins,
    validate_muse_panels,
    validate_paseo_plugins,
)
from generators import build_artifacts, compare_with_directory, write_artifacts
from harness_adapters import pack_harnesses, selectable_harnesses
from json_documents import JsonDocumentError
from knowledge_files import KnowledgeError, load_knowledge_files
from locations import PENDING_RECORD_PATH, RECORD_PATH, SELECTION_PATH, Locations, resolve_locations, root_keys
from feature_choices import catalog
from packs import Repository, RepositoryError, load_repository
from presets import local_commands, preset_path, remember_preset, resolve_preset, save_preset
from paseo_registrars import PaseoRegistrar
from plan_notes import harness_plan_notes
from planners import ACTION_ADD, ACTION_REMOVE, ACTION_UPDATE, Plan, build_plan
from python_commands import MINIMUM_PYTHON_VERSION, PYTHON_CANDIDATES, find_python_command
from records import RecordError, load_record, merged_record
from registrars import Registrar, RegistrationError, RoutedRegistrar
from selections import (
    Selection,
    SelectionError,
    default_selection,
    load_selection,
    parse_selection,
    problems_of,
    render_selection,
    selected_muse_panels,
    selected_paseo_plugins,
    selected_repository,
    selected_vscode_target,
)
from text_blocks import TextDocumentError
from validators import Finding, has_errors, validate_repository
from vscode_registrars import VscodeRegistrar
from vscode_sources import VscodeSources, load_vscode_sources, validate_vscode_sources

# Exit code when everything succeeded.
EXIT_SUCCESS: Final = 0

# Exit code when the sources have errors or the plan has conflicts, so nothing was written.
EXIT_INVALID: Final = 1

# Exit code when the tool itself could not run (unreadable file, bad argument, failed harness command).
EXIT_FAILURE: Final = 2

# Value of --target that selects every supported harness.
_ALL_TARGETS: Final = "all"

# The launcher that is copied into the user data area, relative to this file's directory.
_LAUNCHER_SOURCE: Final = "launchers/adf_launch.py"

# Label of each file action in a printed plan.
_FILE_LABELS: Final = {ACTION_ADD: "add", ACTION_UPDATE: "update", ACTION_REMOVE: "remove"}

# Label of each key action in a printed plan.
_KEY_LABELS: Final = {ACTION_ADD: "set", ACTION_REMOVE: "unset"}

# Label of each list action in a printed plan.
_LIST_LABELS: Final = {ACTION_ADD: "append", ACTION_REMOVE: "drop"}

# Label of each text block action in a printed plan.
_BLOCK_LABELS: Final = {ACTION_ADD: "insert", ACTION_UPDATE: "rewrite", ACTION_REMOVE: "cut"}

# Label of each registration action in a printed plan.
_REGISTRATION_LABELS: Final = {ACTION_ADD: "register", ACTION_REMOVE: "unregister"}


@dataclass(frozen=True)
class _Sources:
    """Everything the repository holds that can be deployed."""

    # The packs, the standalone skills and the facts about the harnesses.
    repository: Repository

    # The Paseo plugins.
    paseo_plugins: tuple[PaseoPlugin, ...]

    # The Muse panels.
    muse_panels: tuple[MusePanel, ...]

    # The VS Code extensions and profile layers.
    vscode_sources: VscodeSources


@dataclass(frozen=True)
class _Registrars:
    """The registrars of one run."""

    # Hands each registration to the registrar of its kind.
    routed_registrar: RoutedRegistrar

    # Registrar of the Paseo plugins, which checks them before anything is written.
    paseo_registrar: PaseoRegistrar

    # Registrar of the VS Code extensions, which packages them before anything is written.
    vscode_registrar: VscodeRegistrar


def main(arguments: list[str] | None = None) -> int:
    """Run the command line and return the process exit code."""
    parsed_arguments = _build_parser().parse_args(arguments)
    repository_root = Path(parsed_arguments.repository).resolve()
    locations = resolve_locations(os.environ, Path.home())
    try:
        sources = _Sources(
            repository=load_repository(repository_root),
            paseo_plugins=load_paseo_plugins(repository_root),
            muse_panels=load_muse_panels(repository_root),
            vscode_sources=load_vscode_sources(repository_root),
        )
        catalog(sources.repository)
        findings = [
            *validate_repository(sources.repository),
            *validate_paseo_plugins(repository_root, sources.paseo_plugins),
            *validate_muse_panels(repository_root, sources.muse_panels),
            *validate_vscode_sources(repository_root, sources.vscode_sources),
        ]
        _print_findings(findings)
        if has_errors(findings):
            print("Validation failed. Nothing was written.")
            return EXIT_INVALID

        if parsed_arguments.command == "validate":
            print(_summary(sources))
            return EXIT_SUCCESS

        if parsed_arguments.command == "generate":
            return _run_generate(sources.repository, parsed_arguments)

        if parsed_arguments.command == "init":
            return _run_init(sources, locations)

        if parsed_arguments.command == "preset":
            return _run_preset(sources, locations, parsed_arguments)

        if parsed_arguments.command == "status":
            return _run_status(sources, locations, parsed_arguments.preset)

        return _run_planned_command(
            sources,
            locations,
            parsed_arguments.command,
            parsed_arguments.dry_run,
            getattr(parsed_arguments, "preset", None),
        )
    except (
        RepositoryError,
        SelectionError,
        RecordError,
        JsonDocumentError,
        KnowledgeError,
        TextDocumentError,
        RegistrationError,
        ApplyError,
        OSError,
    ) as error:
        print(f"error: {error}", file=sys.stderr)
        return EXIT_FAILURE


def _build_parser() -> argparse.ArgumentParser:
    """Build the argument parser."""
    parser = argparse.ArgumentParser(
        prog="adf_deploy",
        description="Validate the ADF sources, generate harness artifacts and deploy them.",
    )
    parser.add_argument(
        "--repository",
        default=str(Path(__file__).resolve().parent.parent),
        help="repository root (default: the repository this script belongs to)",
    )
    commands = parser.add_subparsers(dest="command", required=True)
    commands.add_parser("validate", help="check the neutral sources")
    generate_parser = commands.add_parser("generate", help="generate harness artifacts into a directory")
    generate_parser.add_argument("--target", choices=(*pack_harnesses(), _ALL_TARGETS), default=_ALL_TARGETS)
    generate_parser.add_argument(
        "--output",
        required=True,
        help="directory that receives one sub-directory per harness",
    )
    generate_parser.add_argument("--dry-run", action="store_true", help="print the differences and write nothing")
    commands.add_parser("init", help="write the install selection if there is none")
    status = commands.add_parser("status", help="show the locations and whether the machine is up to date")
    status.add_argument("--preset")
    presets = commands.add_parser("preset", help="manage portable selections").add_subparsers(
        dest="action", required=True,
    )
    presets.add_parser("list")
    presets.add_parser("show").add_argument("name")
    save = presets.add_parser("save", help="save the current selection as a new preset")
    save.add_argument("name")
    save.add_argument("--edit", action="store_true", help="select items interactively before saving")
    source = save.add_mutually_exclusive_group()
    source.add_argument("--from", dest="base", help="copy another named preset")
    source.add_argument("--extends", help="inherit a named preset and save only overrides")
    save.add_argument("--disable", action="append", default=[], help="disable a pack.feature")
    save.add_argument("--enable", action="append", default=[], help="enable a pack.feature")
    planned_helps = (
        ("apply", "make the machine match the install selection"),
        ("uninstall", "remove everything the tool installed"),
        ("rollback", "return to the state the last change replaced"),
    )
    for command_name, command_help in planned_helps:
        planned_parser = commands.add_parser(command_name, help=command_help)
        if command_name == "apply":
            planned_parser.add_argument("--preset")
        planned_parser.add_argument("--dry-run", action="store_true", help="print the plan and change nothing")

    return parser


def _run_generate(repository: Repository, parsed_arguments: argparse.Namespace) -> int:
    """Generate the artifacts of the requested harnesses into the output directory."""
    harnesses = (pack_harnesses() if parsed_arguments.target == _ALL_TARGETS else (parsed_arguments.target,))
    output_root = Path(parsed_arguments.output).resolve()
    if _is_inside(output_root, repository.root):
        print("error: the output directory must be outside the repository", file=sys.stderr)
        return EXIT_FAILURE

    for harness in harnesses:
        _generate(repository, harness, output_root / harness, parsed_arguments.dry_run)

    return EXIT_SUCCESS


def _run_init(sources: _Sources, locations: Locations) -> int:
    """Write the install selection for this machine, unless one exists."""
    selection_path = locations.adf_path(SELECTION_PATH)
    if selection_path.exists():
        print(f"The selection already exists and was left as it is: {selection_path}")
        return EXIT_SUCCESS

    selection_text = render_selection(
        default_selection(sources.repository, locations, sources.paseo_plugins)
    )
    selection_path.parent.mkdir(parents=True, exist_ok=True)
    selection_path.write_text(selection_text, encoding="utf-8", newline="\n")
    print(f"Wrote {selection_path}:")
    print(selection_text, end="")
    print("Edit it to choose what is deployed, then run 'apply --dry-run'.")
    return EXIT_SUCCESS


def _choose(label: str, options: list[str], current: list[str]) -> list[str]:
    """Toggle numbered checkboxes without requiring a terminal library."""
    if not options:
        return []

    chosen = set(current)
    while True:
        print(label)
        for index, value in enumerate(options, 1):
            mark = ("x" if value in chosen else " ")
            print(f"  [{mark}] {index} {value}")
        answer = input("Toggle numbers separated by spaces, Enter to accept, q to cancel: ").strip()
        if not answer:
            return [name for name in options if name in chosen]

        if answer == "q":
            raise SelectionError("cancelled without saving")

        numbers = answer.split()
        if all(number.isdecimal() and 1 <= int(number) <= len(options) for number in numbers):
            chosen.symmetric_difference_update({options[int(number) - 1] for number in numbers})


def _edit_choices(sources: _Sources, data: dict) -> None:
    """Edit a draft in memory. No deployment runs during the dialogue."""
    data["harnesses"] = _choose("Harnesses", list(selectable_harnesses()), data["harnesses"])
    data["packs"] = _choose("Packs", [pack.name for pack in sources.repository.packs], data["packs"])
    data["skills"] = _choose("Skills", [skill.name for skill in sources.repository.standalone_skills], data["skills"])
    data["harnessPacks"] = {
        harness: _choose(f"Packs for {harness}", data["packs"], data["harnessPacks"].get(harness, data["packs"]))
        for harness in data["harnesses"] if harness in pack_harnesses()
    }
    for environment, field, options in (
        ("paseo", "plugins", [plugin.plugin_id for plugin in sources.paseo_plugins]),
        ("muse", "panels", [panel.panel_id for panel in sources.muse_panels]),
    ):
        target = data["environments"][environment]
        target[field] = _choose(environment, options, target[field])

    editor = data["environments"]["vscode"]
    layers = [layer.name for layer in sources.vscode_sources.layers]
    if layers:
        print(f"VS Code layers: {', '.join(layers)}")
        layer = input(f"Layer [{editor['layer']}], '-' to disable: ").strip()
        editor["layer"] = ("" if layer == "-" else layer or editor["layer"])

    features = data["features"]
    selected = _choose("Features", list(features), [key for key, value in features.items() if value])
    data["features"] = {key: key in selected for key in features}


def _run_preset(sources: _Sources, locations: Locations, arguments: argparse.Namespace) -> int:
    """Export portable choices separately from machine-local launch commands."""
    path = locations.adf_path(SELECTION_PATH)
    if arguments.action == "list":
        directory = preset_path(path, "example").parent
        for file in sorted(directory.glob("*.json")):
            print(file.stem)
        return EXIT_SUCCESS

    if arguments.action == "show":
        content = resolve_preset(path, arguments.name)
        selection = parse_selection(path, {**content, "preset": arguments.name})
    else:
        base = load_selection(path, arguments.base or arguments.extends)
        content = json.loads(render_selection(base))
        choices = {key: base.preset is None for key in catalog(sources.repository)}
        choices.update(base.features)
        if set(arguments.enable) & set(arguments.disable):
            raise SelectionError("the same feature cannot be enabled and disabled")
        choices.update(dict.fromkeys(arguments.disable, False))
        choices.update(dict.fromkeys(arguments.enable, True))
        content["features"] = choices
        if arguments.edit:
            _edit_choices(sources, content)

        selection = parse_selection(path, {**content, "preset": arguments.name})

    problems = _problems_of(selection, sources)
    if problems:
        _print_lines("error", problems)
        return EXIT_INVALID

    if arguments.action == "show":
        print(json.dumps(content, ensure_ascii=False, indent=2))
    else:
        save_preset(path, arguments.name, content, arguments.extends)
        print(f"Saved {preset_path(path, arguments.name)}")
    return EXIT_SUCCESS


def _run_status(sources: _Sources, locations: Locations, preset: str | None = None) -> int:
    """Show the locations, what is installed and whether the selection is fully applied."""
    for root_key in root_keys():
        print(f"{root_key:<8}{locations.roots[root_key]}")

    committed_record = load_record(locations.adf_path(RECORD_PATH))
    print(
        f"installed: {len(committed_record.file_hashes)} file(s), {len(committed_record.json_keys)} settings key(s), "
        f"{len(committed_record.json_list_items)} list item(s), {len(committed_record.text_blocks)} text block(s), "
        f"{len(committed_record.registrations)} registration(s)"
    )
    if locations.adf_path(PENDING_RECORD_PATH).is_file():
        print("A deploy did not finish. Run 'apply' to complete it or 'rollback' to go back.")

    selection_path = locations.adf_path(SELECTION_PATH)
    if not selection_path.is_file():
        print(f"No selection yet ({selection_path}). Run 'init'.")
        return EXIT_SUCCESS

    selection = load_selection(selection_path, preset)
    if selection.preset:
        print(f"Preset: {selection.preset}")
    selection_problems = _problems_of(selection, sources)
    if selection_problems:
        _print_lines("error", selection_problems)
        return EXIT_INVALID

    python_command = find_python_command()
    if python_command is None:
        _print_lines("error", [missing_python_message()])
        return EXIT_INVALID

    desired_state = _desired_state_of(sources, selection, locations, python_command)
    plan = _plan(desired_state, locations, _registrars_of(selection, locations).routed_registrar)
    if plan.change_count == 0 and not plan.conflicts:
        print("up to date")
    else:
        print(f"{plan.change_count} change(s) and {len(plan.conflicts)} conflict(s) pending; see 'apply --dry-run'")

    return EXIT_SUCCESS


def _run_planned_command(
    sources: _Sources,
    locations: Locations,
    command: str,
    is_dry_run: bool,
    preset: str | None = None,
) -> int:
    """Plan one of the commands that change the machine and, unless it is a dry run, apply the plan."""
    selection_path = locations.adf_path(SELECTION_PATH)
    if command == "apply" and not selection_path.is_file():
        print(f"error: no selection yet ({selection_path}); run 'init' first", file=sys.stderr)
        return EXIT_FAILURE

    original = (selection_path.read_bytes() if preset is not None else b"")
    if command == "apply":
        selection = load_selection(selection_path, preset)
    elif selection_path.is_file():
        selection = parse_selection(selection_path, local_commands(selection_path))
    else:
        selection = default_selection(sources.repository, locations, sources.paseo_plugins)

    desired_state: DesiredState | None = EMPTY_STATE
    if command == "apply":
        if selection.preset:
            print(f"Preset: {selection.preset}")

        selection_problems = _problems_of(selection, sources)
        if selection_problems:
            _print_lines("error", selection_problems)
            return EXIT_INVALID

        python_command = find_python_command()
        if python_command is None:
            _print_lines("error", [missing_python_message()])
            return EXIT_INVALID

        desired_state = _desired_state_of(sources, selection, locations, python_command)
    elif command == "rollback":
        desired_state = previous_state(locations)

    if desired_state is None:
        print("Nothing was kept to roll back to.")
        return EXIT_SUCCESS

    registrars = _registrars_of(selection, locations)
    registrar = registrars.routed_registrar
    plan = _plan(desired_state, locations, registrar)
    _print_plan(plan, desired_state, locations)
    if plan.conflicts:
        print(f"{len(plan.conflicts)} conflict(s). Nothing was written.")
        return EXIT_INVALID

    if is_dry_run:
        print(f"dry run: {plan.change_count} change(s) would be made")
        return EXIT_SUCCESS

    # The Paseo daemon runs a plugin from the folder the files are written to, so a plugin
    # that does not pass its checks must be found before the first file is written. A VS Code
    # extension that cannot be packaged is found at the same point.
    check_failures = [
        *registrars.paseo_registrar.check(plan, desired_state),
        *registrars.vscode_registrar.check(plan, desired_state),
    ]
    if check_failures:
        _print_lines("error", check_failures)
        print(f"{len(check_failures)} check(s) failed. Nothing was written.")
        return EXIT_INVALID

    apply_plan(plan, desired_state, load_record(locations.adf_path(RECORD_PATH)), locations, registrar)
    if preset is not None:
        remember_preset(selection_path, preset, original)

    if plan.change_count == 0:
        print("up to date")
    else:
        print(f"applied {plan.change_count} change(s); sessions that are already running pick them up when restarted")

    return EXIT_SUCCESS


def missing_python_message() -> str:
    """Return why nothing can be deployed when no command on PATH starts a new enough Python.

    Every hook, and every development environment that runs a pack script, starts the launcher
    with such a command, so all of them would fail at their first run.
    """
    candidates = " nor ".join(f"'{candidate}'" for candidate in PYTHON_CANDIDATES)
    minimum_version = ".".join(str(version_part) for version_part in MINIMUM_PYTHON_VERSION)
    return (
        f"neither {candidates} on PATH starts Python {minimum_version} or later. Hooks and development "
        f"environments start the launcher with one of them, so install Python and run this again. Nothing was written."
    )


def _problems_of(selection: Selection, sources: _Sources) -> list[str]:
    """Return what a selection names that the sources do not hold, one sentence each."""
    return problems_of(
        selection, sources.repository, sources.paseo_plugins, sources.vscode_sources, sources.muse_panels
    )


def _registrars_of(selection: Selection, locations: Locations) -> _Registrars:
    """Return the registrars that run the commands the selection configures."""
    paseo_registrar = PaseoRegistrar(locations, selection.commands)
    vscode_registrar = VscodeRegistrar(locations, selection.commands)
    return _Registrars(
        routed_registrar=RoutedRegistrar(
            Registrar(locations, selection.commands),
            {
                REGISTRATION_PASEO_PLUGIN: paseo_registrar,
                REGISTRATION_VSCODE_EXTENSION: vscode_registrar,
                REGISTRATION_VSCODE_MARKETPLACE_EXTENSION: vscode_registrar,
            },
        ),
        paseo_registrar=paseo_registrar,
        vscode_registrar=vscode_registrar,
    )


def _desired_state_of(
    sources: _Sources,
    selection: Selection,
    locations: Locations,
    python_command: str,
) -> DesiredState:
    """Build the desired state for a selection, with every command starting Python as this machine does."""
    launcher_source = (Path(__file__).resolve().parent / _LAUNCHER_SOURCE).read_bytes().replace(b"\r\n", b"\n")
    return build_desired_state(
        selected_repository(sources.repository, selection),
        selection.harnesses,
        locations,
        launcher_source,
        selected_paseo_plugins(sources.paseo_plugins, selection, sources.repository),
        selected_vscode_target(sources.vscode_sources, selection, locations),
        selected_muse_panels(sources.muse_panels, selection),
        load_knowledge_files(locations),
        python_command,
    )


def _plan(desired_state: DesiredState, locations: Locations, registrar: RoutedRegistrar) -> Plan:
    """Plan the changes towards a desired state, counting duplicates as conflicts."""
    owned_record = merged_record(
        load_record(locations.adf_path(RECORD_PATH)),
        load_record(locations.adf_path(PENDING_RECORD_PATH)),
    )
    plan = build_plan(desired_state, owned_record, locations, registrar)
    duplicate_conflicts = tuple(find_duplicates(desired_state, locations))
    return dataclasses.replace(plan, conflicts=plan.conflicts + duplicate_conflicts)


def _print_plan(plan: Plan, desired_state: DesiredState, locations: Locations) -> None:
    """Print every change of a plan, then what stands in its way and what the user should know."""
    for file_operation in plan.file_operations:
        file_path = locations.path_of(file_operation.root_key, file_operation.relative_path)
        print(f"  {_FILE_LABELS[file_operation.action]:<11}{file_path}")

    for key_operation in plan.json_key_operations:
        json_key = key_operation.json_key
        file_path = locations.path_of(json_key.root_key, json_key.file_path)
        print(f"  {_KEY_LABELS[key_operation.action]:<11}{file_path}: {'.'.join(json_key.key_path)}")

    for list_operation in plan.json_list_operations:
        list_item = list_operation.list_item
        file_path = locations.path_of(list_item.root_key, list_item.file_path)
        print(f"  {_LIST_LABELS[list_operation.action]:<11}{file_path}: {'.'.join(list_item.list_path)}")

    for block_operation in plan.text_block_operations:
        text_block = block_operation.text_block
        file_path = locations.path_of(text_block.root_key, text_block.file_path)
        print(f"  {_BLOCK_LABELS[block_operation.action]:<11}{file_path}: block {text_block.name}")

    for registration_operation in plan.registration_operations:
        registration = registration_operation.registration
        label = _REGISTRATION_LABELS[registration_operation.action]
        print(f"  {label:<11}{registration.kind} {registration.name} ({registration.detail})")

    _print_lines("conflict", plan.conflicts)
    _print_lines("warning", plan.warnings)
    _print_lines("note", desired_state.notes)
    _print_lines("note", harness_plan_notes(plan, desired_state, locations))


def _print_lines(label: str, lines: tuple[str, ...] | list[str]) -> None:
    """Print labelled lines, one per entry."""
    for line in lines:
        print(f"  {label:<11}{line}")


def _is_inside(path: Path, parent: Path) -> bool:
    """Return whether a path is the parent directory or lies below it."""
    return path == parent or parent in path.parents


def _summary(sources: _Sources) -> str:
    """Describe what was loaded, in one line."""
    repository = sources.repository
    skill_count = sum(len(pack.skills) for pack in repository.packs) + len(repository.standalone_skills)
    role_count = sum(len(pack.roles) for pack in repository.packs)
    return (
        f"Valid: {len(repository.packs)} pack(s), {skill_count} skill(s), {role_count} role(s), "
        f"{len(sources.paseo_plugins)} Paseo plugin(s), "
        f"{len(sources.muse_panels)} Muse panel(s), "
        f"{len(sources.vscode_sources.extensions)} VS Code extension(s)."
    )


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
