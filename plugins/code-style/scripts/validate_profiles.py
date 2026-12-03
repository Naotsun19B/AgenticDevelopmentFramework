#!/usr/bin/env python3
"""Validate the profile canon the code-style pack reads.

Checks frontmatter completeness, unknown keys, kind values, extends targets,
dependency cycles, conflict and companion targets and example files. Standard
library only.

Usage:
    python validate_profiles.py [--profiles-root <dir>] [--json]
"""

from __future__ import annotations

import argparse
import json
import os
import sys

from resolve_profiles import (
    ALLOWED_PROFILE_KEYS,
    BUNDLED_PROFILES_ROOT,
    PROFILE_FILE_NAME,
    REQUIRED_PROFILE_KEYS,
    SOURCE_BUNDLED,
    VALID_KINDS,
    ProfileError,
    discover_catalog,
    load_profile,
    profiles_root_or_exit,
    use_utf8_output,
)


def validate_frontmatter_keys(profile, errors):
    """Reject missing required keys and unknown keys outright."""
    present = set(profile.data.keys())

    for key in REQUIRED_PROFILE_KEYS:
        if key not in present:
            errors.append("{0}: missing required frontmatter key '{1}'".format(profile.source_path, key))

    for key in sorted(present - ALLOWED_PROFILE_KEYS):
        errors.append("{0}: unknown frontmatter key '{1}'".format(profile.source_path, key))


def validate_kind(profile, errors):
    if profile.kind not in VALID_KINDS:
        errors.append(
            "{0}: 'kind' must be one of {1}, got '{2}'".format(
                profile.source_path, ", ".join(VALID_KINDS), profile.kind
            )
        )


def validate_identity(profile, profiles_root, errors, warnings):
    """The profile id must match its directory so the canon stays navigable."""
    parts = profile.profile_id.split("/")
    if len(parts) != 2 or not all(part.strip() for part in parts):
        errors.append(
            "{0}: 'profile-id' must be in '<owner>/<name>' form, got '{1}'".format(
                profile.source_path, profile.profile_id
            )
        )
        return

    expected_directory = os.path.join(profiles_root, parts[0], parts[1])
    actual_directory = os.path.dirname(profile.source_path)
    if os.path.normcase(os.path.abspath(expected_directory)) != os.path.normcase(os.path.abspath(actual_directory)):
        errors.append(
            "{0}: 'profile-id' does not match its directory (expected {1})".format(
                profile.source_path, os.path.join(parts[0], parts[1], PROFILE_FILE_NAME)
            )
        )

    if not profile.version:
        errors.append("{0}: 'version' must not be empty".format(profile.source_path))

    if not profile.display_name.strip():
        errors.append("{0}: 'display-name' must not be empty".format(profile.source_path))

    if not profile.body.strip():
        errors.append("{0}: profile body is empty".format(profile.source_path))

    if profile.kind != "base" and not profile.extends:
        warnings.append(
            "{0}: kind '{1}' declares no 'extends'".format(profile.source_path, profile.kind)
        )


def validate_references(profile, catalog, errors, warnings):
    for parent_id in profile.extends:
        if parent_id not in catalog:
            errors.append(
                "{0}: 'extends' references unknown profile '{1}'".format(profile.source_path, parent_id)
            )

        if parent_id == profile.profile_id:
            errors.append("{0}: profile extends itself".format(profile.source_path))

    for conflicting_id in profile.conflicts:
        if conflicting_id not in catalog:
            warnings.append(
                "{0}: 'conflicts' references unknown profile '{1}'".format(
                    profile.source_path, conflicting_id
                )
            )

    ancestors = set()
    pending = list(profile.extends)
    while pending:
        parent_id = pending.pop()
        if parent_id in ancestors:
            continue

        ancestors.add(parent_id)
        parent = catalog.get(parent_id)
        if parent is not None:
            pending.extend(parent.extends)

    for companion_id in profile.companions:
        if companion_id not in catalog:
            errors.append(
                "{0}: 'companions' references unknown profile '{1}'".format(profile.source_path, companion_id)
            )

        if companion_id == profile.profile_id:
            warnings.append("{0}: profile lists itself as a companion".format(profile.source_path))
        elif companion_id in ancestors:
            warnings.append(
                "{0}: companion '{1}' is already inherited through 'extends'".format(
                    profile.source_path, companion_id
                )
            )

    for relative_path in profile.examples:
        example_path = os.path.join(os.path.dirname(profile.source_path), relative_path)
        if not os.path.isfile(example_path):
            errors.append(
                "{0}: 'examples' references a missing file '{1}'".format(profile.source_path, relative_path)
            )


def detect_cycles(catalog, errors):
    """Report every dependency cycle reachable from any profile in the catalog."""
    state = {}
    reported = set()

    def walk(profile_id, stack):
        if state.get(profile_id) == "done":
            return

        if state.get(profile_id) == "active":
            start = stack.index(profile_id)
            cycle = tuple(stack[start:] + [profile_id])
            if cycle not in reported:
                reported.add(cycle)
                errors.append("Circular profile dependency: {0}".format(" -> ".join(cycle)))
            return

        profile = catalog.get(profile_id)
        if profile is None:
            return

        state[profile_id] = "active"
        stack.append(profile_id)
        for parent_id in profile.extends:
            walk(parent_id, stack)

        stack.pop()
        state[profile_id] = "done"

    for profile_id in sorted(catalog):
        walk(profile_id, [])


def validate(profiles_root):
    """Validate the user's profiles and the bundled ones they may extend.

    Both sets are checked, so a user's profile that extends a bundled one is
    resolved against it and a broken copy of the pack is reported. The two
    sets are listed apart, so a count of bundled profiles is never read as the
    user's own canon having been validated.
    """
    catalog, errors, warnings = discover_catalog(profiles_root)

    for profile_id in sorted(catalog):
        profile = catalog[profile_id]
        identity_root = (BUNDLED_PROFILES_ROOT if profile.source == SOURCE_BUNDLED else profiles_root)
        validate_frontmatter_keys(profile, errors)
        validate_kind(profile, errors)
        validate_identity(profile, identity_root, errors, warnings)
        validate_references(profile, catalog, errors, warnings)

    detect_cycles(catalog, errors)

    user_profile_ids = sorted(
        profile_id for profile_id, profile in catalog.items() if profile.source != SOURCE_BUNDLED
    )
    bundled_profile_ids = sorted(
        profile_id for profile_id, profile in catalog.items() if profile.source == SOURCE_BUNDLED
    )
    return {
        "ok": not errors,
        "profiles_root": profiles_root,
        "profile_count": len(user_profile_ids),
        "profiles": user_profile_ids,
        "bundled_profiles_root": BUNDLED_PROFILES_ROOT,
        "bundled_profile_count": len(bundled_profile_ids),
        "bundled_profiles": bundled_profile_ids,
        "errors": errors,
        "warnings": warnings,
    }


def build_argument_parser():
    parser = argparse.ArgumentParser(description="Validate code-style profile canon.")
    parser.add_argument(
        "--profiles-root",
        default=None,
        help="Directory holding <owner>/<name>/PROFILE.md. Defaults to the configured profiles directory.",
    )
    parser.add_argument("--json", action="store_true", help="Emit machine readable output.")
    return parser


def main(argv):
    use_utf8_output()
    arguments = build_argument_parser().parse_args(argv)

    profiles_root = profiles_root_or_exit(arguments.profiles_root)

    try:
        report = validate(profiles_root)
    except ProfileError as error:
        report = {
            "ok": False,
            "profiles_root": profiles_root,
            "profile_count": 0,
            "profiles": [],
            "errors": [str(error)],
            "warnings": [],
        }

    if arguments.json:
        print(json.dumps(report, ensure_ascii=False, indent=2))
        return 0 if report["ok"] else 1

    print("Profiles root: {0}".format(report["profiles_root"]))
    print("Discovered   : {0} profile(s)".format(report["profile_count"]))
    for profile_id in report["profiles"]:
        print("  - {0}".format(profile_id))

    print("Bundled root : {0}".format(report.get("bundled_profiles_root", "")))
    print("Bundled      : {0} profile(s)".format(report.get("bundled_profile_count", 0)))
    for profile_id in report.get("bundled_profiles", []):
        print("  - {0}".format(profile_id))

    if report["warnings"]:
        print("")
        print("Warnings:")
        for warning in report["warnings"]:
            print("  ! {0}".format(warning))

    if report["errors"]:
        print("")
        print("Errors:")
        for error in report["errors"]:
            print("  x {0}".format(error))
        print("")
        print("RESULT: FAILED")
        return 1

    print("")
    print("RESULT: OK")
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
