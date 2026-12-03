#!/usr/bin/env python3
"""Profile discovery, frontmatter parsing and dependency resolution.

This module doubles as the shared core imported by render_cache.py and
validate_profiles.py. Standard library only, no third party packages.

Where the profiles are
------------------------------------------------------------------------------
A profile is the user's own style, kept outside the pack. The directory that
holds the user's `<owner>/<name>/PROFILE.md` is taken from, in this order:
`--profiles-root`, the environment variable `ADF_CODE_STYLE_PROFILES`,
`profilesRoot` in `config/code-style.json` of the user data area, and
`code-style/profiles` in the user data area. The user data area is `ADF_HOME`,
or `.adf` in the home directory.

The pack also ships the profiles its checker was written for, in `profiles/`
beside this script. They are a read-only reference that is never chosen by
itself: they are listed next to the user's own, and a user's profile of the
same id takes the place of the bundled one. Nothing here writes into either
directory.

Usage:
    python resolve_profiles.py list [--profiles-root <dir>]
    python resolve_profiles.py resolve [--profiles-root <dir>] <profile-id>...
"""

from __future__ import annotations

import argparse
import hashlib
import json
import os
import sys
from typing import Final

# Frontmatter keys accepted on a PROFILE.md. Anything else is a validation
# error rather than a silently ignored field.
REQUIRED_PROFILE_KEYS = ("profile-id", "display-name", "version", "kind", "extends", "paths")
OPTIONAL_PROFILE_KEYS: Final = ("description", "conflicts", "examples", "companions")
ALLOWED_PROFILE_KEYS = frozenset(REQUIRED_PROFILE_KEYS + OPTIONAL_PROFILE_KEYS)

VALID_KINDS = ("base", "language", "framework", "project")

# Base layer number per profile kind. The renderer keeps the emitted numbers
# monotonic with the topological order even when a kind appears out of turn.
KIND_LAYER_BASE = {"base": 10, "language": 20, "framework": 30, "project": 40}
OVERRIDES_LAYER = 90

PROFILE_FILE_NAME = "PROFILE.md"

# Environment variable that names the profiles directory, ahead of the config file.
PROFILES_ROOT_VARIABLE: Final = "ADF_CODE_STYLE_PROFILES"

# Environment variable that moves the user data area away from its default place.
USER_DATA_VARIABLE: Final = "ADF_HOME"

# Directory of the user data area below the home directory, when the variable is not set.
USER_DATA_DIRECTORY: Final = ".adf"

# Config file of this pack, relative to the user data area.
CONFIG_RELATIVE_PATH: Final = os.path.join("config", "code-style.json")

# Key of the config file that names the profiles directory.
CONFIG_PROFILES_ROOT_KEY: Final = "profilesRoot"

# Profiles directory relative to the user data area, when nothing names another one.
DEFAULT_PROFILES_RELATIVE_PATH: Final = os.path.join("code-style", "profiles")

# Directory of the profiles this pack ships, beside this script. The deploy tool copies the
# scripts directory as it is, so the profiles travel with the scripts that read them.
BUNDLED_PROFILES_ROOT: Final = os.path.join(os.path.dirname(os.path.abspath(__file__)), "profiles")

# Origin of a profile found in the user's profiles directory.
SOURCE_USER: Final = "user"

# Origin of a profile the pack ships. Such a profile is read-only: an update of the pack replaces it.
SOURCE_BUNDLED: Final = "bundled"


class ProfileError(Exception):
    """Raised when a profile cannot be parsed or resolved."""


def split_frontmatter(text):
    """Split a document into its raw frontmatter block and its body.

    Returns (None, text) when the document has no frontmatter.
    """
    lines = text.splitlines()
    if not lines or lines[0].strip() != "---":
        return None, text

    for index in range(1, len(lines)):
        if lines[index].strip() == "---":
            block = "\n".join(lines[1:index])
            body = "\n".join(lines[index + 1:])
            return block, body

    return None, text


def parse_scalar(raw):
    """Parse a scalar frontmatter value."""
    value = raw.strip()
    if value == "[]":
        return []

    if len(value) >= 2 and value[0] == value[-1] and value[0] in "\"'":
        return value[1:-1]

    return value


def _parse_block_items(lines, index):
    """Parse a YAML block sequence starting at the given line index."""
    items = []
    while index < len(lines):
        line = lines[index]
        stripped = line.strip()
        if not line[:1].isspace() or not stripped.startswith("- "):
            break

        entry = stripped[2:].strip()
        base_indent = len(line) - len(line.lstrip())
        index += 1

        is_mapping = (":" in entry) and (not entry.startswith(("\"", "'")))
        if not is_mapping:
            items.append(parse_scalar(entry))
            continue

        mapping = {}
        first_key, _, first_raw = entry.partition(":")
        mapping[first_key.strip()] = parse_scalar(first_raw)

        while index < len(lines):
            follow = lines[index]
            follow_stripped = follow.strip()
            follow_indent = len(follow) - len(follow.lstrip())
            if follow_indent <= base_indent:
                break

            if follow_stripped.startswith("- ") or ":" not in follow_stripped:
                break

            sub_key, _, sub_raw = follow_stripped.partition(":")
            mapping[sub_key.strip()] = parse_scalar(sub_raw)
            index += 1

        items.append(mapping)

    return items, index


def parse_yaml_block(block):
    """Parse the restricted YAML subset used by this pack.

    Supports top level scalars, block sequences of scalars, and block sequences
    of flat mappings. Anything else raises ProfileError instead of being
    interpreted loosely.
    """
    result = {}
    lines = [line for line in block.splitlines() if line.strip() and not line.lstrip().startswith("#")]

    index = 0
    while index < len(lines):
        line = lines[index]
        if line[:1].isspace():
            raise ProfileError("Unexpected indentation in frontmatter: {0!r}".format(line))

        if ":" not in line:
            raise ProfileError("Invalid frontmatter line: {0!r}".format(line))

        key, _, raw = line.partition(":")
        key = key.strip()
        index += 1

        if raw.strip():
            result[key] = parse_scalar(raw)
            continue

        items, index = _parse_block_items(lines, index)
        result[key] = items

    return result


def parse_document(text):
    """Split a document and parse its frontmatter into a dictionary."""
    block, body = split_frontmatter(text)
    if block is None:
        return None, body

    return parse_yaml_block(block), body


def read_text(path):
    """Read a UTF-8 text file, tolerating a byte order mark."""
    with open(path, "r", encoding="utf-8-sig", newline="") as handle:
        return handle.read()


def hash_bytes(data):
    """Return the SHA-256 hex digest of the given bytes."""
    return hashlib.sha256(data).hexdigest()


def hash_text(text):
    """Return the SHA-256 hex digest of text normalized to LF line endings."""
    normalized = text.replace("\r\n", "\n").replace("\r", "\n")
    return hash_bytes(normalized.encode("utf-8"))


def hash_file(path):
    """Return the SHA-256 hex digest of a file's normalized text content."""
    return hash_text(read_text(path))


def as_list(value):
    """Coerce a frontmatter value into a list of strings."""
    if value is None:
        return []

    if isinstance(value, list):
        return [str(item) for item in value if str(item).strip()]

    text = str(value).strip()
    if not text or text == "[]":
        return []

    return [text]


class Profile(object):
    """A single parsed PROFILE.md."""

    def __init__(self, profile_id, data, body, source_path, source_hash):
        self.profile_id = profile_id
        self.data = data
        self.body = body
        self.source_path = source_path
        self.source_hash = source_hash

        # Where the profile was found: SOURCE_USER or SOURCE_BUNDLED.
        self.source = SOURCE_USER

    @property
    def display_name(self):
        return str(self.data.get("display-name", self.profile_id))

    @property
    def version(self):
        return str(self.data.get("version", ""))

    @property
    def kind(self):
        return str(self.data.get("kind", ""))

    @property
    def description(self):
        return str(self.data.get("description", ""))

    @property
    def extends(self):
        return as_list(self.data.get("extends"))

    @property
    def paths(self):
        return as_list(self.data.get("paths"))

    @property
    def conflicts(self):
        return as_list(self.data.get("conflicts"))

    @property
    def examples(self):
        return as_list(self.data.get("examples"))

    @property
    def companions(self) -> list[str]:
        """Profiles selected together with this one, without inheriting from them."""
        return as_list(self.data.get("companions"))

    @property
    def slug(self):
        return self.profile_id.replace("/", "-")

    def to_dict(self):
        return {
            "id": self.profile_id,
            "display_name": self.display_name,
            "version": self.version,
            "kind": self.kind,
            "description": self.description,
            "extends": self.extends,
            "paths": self.paths,
            "conflicts": self.conflicts,
            "examples": self.examples,
            "companions": self.companions,
            "source_path": self.source_path,
            "source_hash": self.source_hash,
            "source": self.source,
        }


def load_profile(path):
    """Load one PROFILE.md from disk."""
    text = read_text(path)
    data, body = parse_document(text)
    if data is None:
        raise ProfileError("{0}: missing YAML frontmatter".format(path))

    profile_id = str(data.get("profile-id", "")).strip()
    if not profile_id:
        raise ProfileError("{0}: 'profile-id' is required".format(path))

    return Profile(profile_id, data, body, path, hash_text(text))


def discover_profiles(profiles_root: str, source: str = SOURCE_USER) -> tuple[dict[str, Profile], list[str]]:
    """Discover every PROFILE.md under the given root, marking each with where it was found.

    Returns (catalog, errors) where catalog maps profile-id to Profile.
    """
    catalog = {}
    errors = []

    if not os.path.isdir(profiles_root):
        return catalog, ["Profiles root does not exist: {0}".format(profiles_root)]

    for current_root, _directories, files in os.walk(profiles_root):
        if PROFILE_FILE_NAME not in files:
            continue

        path = os.path.join(current_root, PROFILE_FILE_NAME)
        try:
            profile = load_profile(path)
        except ProfileError as error:
            errors.append(str(error))
            continue

        profile.source = source
        if profile.profile_id in catalog:
            errors.append(
                "Duplicate profile-id '{0}': {1} and {2}".format(
                    profile.profile_id,
                    catalog[profile.profile_id].source_path,
                    path,
                )
            )
            continue

        catalog[profile.profile_id] = profile

    return catalog, errors


def is_same_directory(first_path: str, second_path: str) -> bool:
    """Return whether two paths name the same directory, ignoring case where the platform does."""
    return (os.path.normcase(os.path.abspath(first_path)) == os.path.normcase(os.path.abspath(second_path)))


def discover_catalog(
    profiles_root: str,
    bundled_root: str = BUNDLED_PROFILES_ROOT,
) -> tuple[dict[str, Profile], list[str], list[str]]:
    """Discover the user's profiles and the bundled ones into one catalog.

    A user's profile takes the place of a bundled profile of the same id. A
    user directory that does not exist is a warning, not an error: a user who
    has written no profile yet still has the bundled ones to choose from.
    Returns (catalog, errors, warnings).
    """
    catalog: dict[str, Profile] = {}
    errors: list[str] = []
    warnings: list[str] = []

    if os.path.isdir(bundled_root):
        bundled_catalog, bundled_errors = discover_profiles(bundled_root, SOURCE_BUNDLED)
        catalog.update(bundled_catalog)
        errors.extend(bundled_errors)
    else:
        warnings.append("Bundled profiles directory does not exist: {0}".format(bundled_root))

    # The user may name the bundled directory itself; its profiles are then still the bundled ones.
    if is_same_directory(profiles_root, bundled_root):
        return catalog, errors, warnings

    if not os.path.isdir(profiles_root):
        warnings.append(
            "Profiles root does not exist: {0}. Only the bundled profiles are available.".format(profiles_root)
        )
        return catalog, errors, warnings

    user_catalog, user_errors = discover_profiles(profiles_root, SOURCE_USER)
    catalog.update(user_catalog)
    errors.extend(user_errors)
    return catalog, errors, warnings


def _visit(profile_id, catalog, ordered, visited, in_progress, errors):
    """Depth first post-order traversal that places dependencies first."""
    if profile_id in visited:
        return

    if profile_id in in_progress:
        cycle = " -> ".join(in_progress + [profile_id])
        errors.append("Circular profile dependency: {0}".format(cycle))
        return

    profile = catalog.get(profile_id)
    if profile is None:
        errors.append("Unknown profile: {0}".format(profile_id))
        visited.add(profile_id)
        return

    in_progress.append(profile_id)
    for parent_id in profile.extends:
        _visit(parent_id, catalog, ordered, visited, in_progress, errors)

    in_progress.pop()
    visited.add(profile_id)
    ordered.append(profile_id)


def expand_companions(selected_ids: list[str], catalog: dict[str, Profile]) -> list[str]:
    """Append every companion reachable from the selection.

    Companions of inherited profiles count as well, so a project profile that
    extends unreal-cpp still brings in the build rules profile. A companion is
    added as a top level selection: its paths join the default path set.
    """
    expanded = list(selected_ids)
    seen = set()
    pending = list(selected_ids)
    while pending:
        profile_id = pending.pop(0)
        if profile_id in seen:
            continue

        seen.add(profile_id)
        profile = catalog.get(profile_id)
        if profile is None:
            continue

        pending.extend(profile.extends)
        for companion_id in profile.companions:
            if companion_id not in expanded:
                expanded.append(companion_id)

            pending.append(companion_id)

    return expanded


def resolve(selected_ids, catalog):
    """Resolve the selected profiles into an ordered, layered plan."""
    errors = []
    warnings = []

    normalized = []
    for profile_id in selected_ids:
        cleaned = str(profile_id).strip()
        if not cleaned:
            continue

        if cleaned not in normalized:
            normalized.append(cleaned)

    if not normalized:
        errors.append("No profile was selected.")

    normalized = expand_companions(normalized, catalog)

    ordered = []
    visited = set()
    for profile_id in normalized:
        _visit(profile_id, catalog, ordered, visited, [], errors)

    resolved_profiles = [catalog[profile_id] for profile_id in ordered if profile_id in catalog]

    resolved_ids = set(profile.profile_id for profile in resolved_profiles)
    for profile in resolved_profiles:
        for conflicting_id in profile.conflicts:
            if conflicting_id in resolved_ids:
                errors.append(
                    "Profile '{0}' conflicts with '{1}' but both are resolved.".format(
                        profile.profile_id, conflicting_id
                    )
                )

    # The default path set is the union of the explicitly selected profiles'
    # globs. It backs any profile whose own 'paths' is empty.
    default_paths = []
    for profile_id in normalized:
        profile = catalog.get(profile_id)
        if profile is None:
            continue

        for pattern in profile.paths:
            if pattern not in default_paths:
                default_paths.append(pattern)

    if not default_paths:
        for profile in resolved_profiles:
            for pattern in profile.paths:
                if pattern not in default_paths:
                    default_paths.append(pattern)

    if not default_paths:
        warnings.append(
            "No profile declares 'paths'. Generated rules will apply to every file."
        )

    entries = []
    last_layer = 0
    for profile in resolved_profiles:
        base_layer = KIND_LAYER_BASE.get(profile.kind)
        if base_layer is None:
            errors.append(
                "Profile '{0}' has an unknown kind '{1}'.".format(profile.profile_id, profile.kind)
            )
            base_layer = KIND_LAYER_BASE["project"]

        layer = max(base_layer, last_layer + 1)
        last_layer = layer

        effective_paths = profile.paths if profile.paths else list(default_paths)
        entry = profile.to_dict()
        entry["layer"] = layer
        entry["effective_paths"] = effective_paths
        entry["inherits_default_paths"] = not profile.paths
        entry["output_file"] = "{0:02d}-{1}.generated.md".format(layer, profile.slug)
        entries.append(entry)

    return {
        "ok": not errors,
        "selected": normalized,
        "resolved": entries,
        "default_paths": default_paths,
        "overrides_layer": OVERRIDES_LAYER,
        "errors": errors,
        "warnings": warnings,
    }


def user_data_root() -> str:
    """Return the user data area: where the user keeps configuration and their own profiles."""
    configured_directory = os.environ.get(USER_DATA_VARIABLE, "")
    if configured_directory:
        return configured_directory

    return os.path.join(os.path.expanduser("~"), USER_DATA_DIRECTORY)


def configured_profiles_root(config_path: str) -> str:
    """Return the profiles directory the config file names, or an empty string.

    A missing file names nothing. A file that cannot be read as the expected
    shape is an error: falling back to another directory would silently render
    a different set of profiles than the user configured.
    """
    if not os.path.isfile(config_path):
        return ""

    try:
        with open(config_path, "r", encoding="utf-8") as config_file:
            config = json.load(config_file)
    except (OSError, ValueError) as error:
        raise ProfileError("{0}: {1}".format(config_path, error))

    profiles_root = (config.get(CONFIG_PROFILES_ROOT_KEY, "") if isinstance(config, dict) else None)
    if not isinstance(profiles_root, str):
        raise ProfileError(
            "{0}: '{1}' must be a string".format(config_path, CONFIG_PROFILES_ROOT_KEY)
        )

    return os.path.expanduser(profiles_root)


def default_profiles_root() -> str:
    """Return the profiles directory when the command line does not name one."""
    from_environment = os.environ.get(PROFILES_ROOT_VARIABLE, "")
    if from_environment:
        return from_environment

    data_root = user_data_root()
    from_config = configured_profiles_root(os.path.join(data_root, CONFIG_RELATIVE_PATH))
    if from_config:
        return from_config

    return os.path.join(data_root, DEFAULT_PROFILES_RELATIVE_PATH)


def profiles_root_or_exit(named_root: str | None) -> str:
    """Return the absolute profiles directory, ending the run when the configuration cannot be read."""
    try:
        return os.path.abspath(named_root or default_profiles_root())
    except ProfileError as error:
        print("x {0}".format(error), file=sys.stderr)
        raise SystemExit(2) from error


def use_utf8_output() -> None:
    """Write standard output and error as UTF-8 whatever the console's code page is.

    Profile descriptions and paths are not ASCII, and a Windows console or pipe
    otherwise encodes them in the local code page, which a reader expecting
    UTF-8 cannot decode.
    """
    for stream in (sys.stdout, sys.stderr):
        reconfigure = getattr(stream, "reconfigure", None)
        if reconfigure is not None:
            reconfigure(encoding="utf-8", errors="replace")


def build_argument_parser():
    parser = argparse.ArgumentParser(description="Resolve code-style profiles.")
    parser.add_argument(
        "command",
        choices=("list", "resolve"),
        help="'list' enumerates available profiles, 'resolve' expands a selection.",
    )
    parser.add_argument(
        "profile_ids",
        nargs="*",
        help="Profile ids to resolve. Required for the 'resolve' command.",
    )
    parser.add_argument(
        "--profiles-root",
        default=None,
        help="Directory holding <owner>/<name>/PROFILE.md. Defaults to the configured profiles directory.",
    )
    return parser


def main(argv):
    use_utf8_output()
    parser = build_argument_parser()
    arguments = parser.parse_args(argv)

    profiles_root = profiles_root_or_exit(arguments.profiles_root)

    catalog, discovery_errors, discovery_warnings = discover_catalog(profiles_root)

    if arguments.command == "list":
        payload = {
            "ok": not discovery_errors,
            "profiles_root": profiles_root,
            "bundled_profiles_root": BUNDLED_PROFILES_ROOT,
            "profiles": [catalog[key].to_dict() for key in sorted(catalog)],
            "errors": discovery_errors,
            "warnings": discovery_warnings,
        }
        print(json.dumps(payload, ensure_ascii=False, indent=2))
        return 0 if payload["ok"] else 1

    if not arguments.profile_ids:
        parser.error("the 'resolve' command requires at least one profile id")

    payload = resolve(arguments.profile_ids, catalog)
    payload["profiles_root"] = profiles_root
    payload["bundled_profiles_root"] = BUNDLED_PROFILES_ROOT
    payload["errors"] = discovery_errors + payload["errors"]
    payload["warnings"] = discovery_warnings + payload["warnings"]
    payload["ok"] = not payload["errors"]

    print(json.dumps(payload, ensure_ascii=False, indent=2))
    return 0 if payload["ok"] else 1


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
