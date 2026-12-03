"""
Engine discovery and global cache helpers for unreal-plugin-release.

Discovers installed UE versions via Windows Registry + known install paths,
and persists them (along with the work directory and the OneDrive settings)
into the global cache: config/unreal-plugin-release.json in the framework's
user data area (the directory named by ADF_HOME, by default .adf below the
home directory). The OneDrive tokens are kept apart from the settings, in
secrets/unreal-plugin-release.json of the same area, and are never printed.

Windows-only: RunUAT.bat is required for builds; non-Windows hosts are not
supported by the broader release pipeline (the registry / .bat path lookup
will simply return empty there).

Usage (standalone):
  python engine_discovery.py                          # Print discovered engines as JSON.
  python engine_discovery.py --refresh                # Refresh global cache and print it.
  python engine_discovery.py --print-cache            # Print current global cache.
  python engine_discovery.py set-work-directory <PATH>
  python engine_discovery.py add-install-root <PATH>
  python engine_discovery.py list-install-roots

Exit codes:
  0  Success.
  1  User-correctable error (e.g. invalid path).
  2  Environment / configuration error.
"""

import argparse
import json
import os
import string
import sys

# Environment variable that moves the framework's user data area away from its default place.
USER_DATA_VARIABLE = "ADF_HOME"

# Directory of the user data area below the home directory, when the variable is not set.
USER_DATA_DIRECTORY = ".adf"

# The settings shared by every project, relative to the user data area.
SETTINGS_RELATIVE_PATH = os.path.join("config", "unreal-plugin-release.json")

# The credentials, relative to the user data area. Kept in a file of their own so that the
# settings can be shown, copied and tracked without carrying a token along.
CREDENTIALS_RELATIVE_PATH = os.path.join("secrets", "unreal-plugin-release.json")

# Section of the global cache that holds the OneDrive settings and, in memory, the tokens.
ONEDRIVE_SECTION = "onedrive"

# Keys of that section that are credentials. They live in the credentials file only.
CREDENTIAL_KEYS = ("access_token", "refresh_token", "token_expiry")

# Credential keys whose value must never reach a terminal or an agent's context.
SECRET_KEYS = ("access_token", "refresh_token")

# What is printed in place of a stored secret.
SECRET_PLACEHOLDER = "<stored>"


def known_install_roots():
    """Return the fallback install roots to scan when the registry lookup misses.

    Derived from the drives actually present, so the list is not tied to any one
    machine's layout: the Epic Games Launcher default under Program Files, plus
    an "Epic Games" folder at the root of every drive that has one. Users can add
    further roots with `engine_discovery.py add-install-root <PATH>`, which writes
    into the global cache's `extra_install_roots` field.
    """
    roots = []
    program_files = os.environ.get("ProgramFiles")
    if program_files:
        roots.append(os.path.join(program_files, "Epic Games").replace("\\", "/"))
    # A: and B: are skipped; they are floppy letters and probing them is slow.
    for letter in string.ascii_uppercase[2:]:
        root = letter + ":/Epic Games"
        if os.path.isdir(root) and root not in roots:
            roots.append(root)
    return roots


def get_plugin_root():
    return os.path.abspath(os.path.join(os.path.dirname(__file__), ".."))


def get_user_data_root():
    """Return the framework's user data area."""
    configured_directory = os.environ.get(USER_DATA_VARIABLE, "")
    if configured_directory:
        return configured_directory
    return os.path.join(os.path.expanduser("~"), USER_DATA_DIRECTORY)


def get_global_cache_path():
    """Return the file that holds the settings shared by every project on this machine."""
    # Machine-specific state lives outside the pack so that the pack's directory
    # stays free of per-user configuration.
    return os.path.join(get_user_data_root(), SETTINGS_RELATIVE_PATH).replace("\\", "/")


def get_credentials_path():
    """Return the file that holds the OneDrive tokens."""
    return os.path.join(get_user_data_root(), CREDENTIALS_RELATIVE_PATH).replace("\\", "/")


def _uat_path(engine_root):
    return os.path.join(engine_root, "Engine", "Build", "BatchFiles", "RunUAT.bat").replace("\\", "/")


def discover_from_registry():
    """Return {version: {root, uat}} dict discovered via HKLM\\SOFTWARE\\EpicGames\\Unreal Engine."""
    found = {}
    try:
        import winreg
    except ImportError:
        return found

    try:
        with winreg.OpenKey(winreg.HKEY_LOCAL_MACHINE, "SOFTWARE\\EpicGames\\Unreal Engine") as key:
            subkey_count = winreg.QueryInfoKey(key)[0]
            for index in range(subkey_count):
                version = winreg.EnumKey(key, index)
                try:
                    with winreg.OpenKey(key, version) as subkey:
                        install_dir, _ = winreg.QueryValueEx(subkey, "InstalledDirectory")
                        uat = _uat_path(install_dir)
                        if os.path.exists(uat):
                            found[version] = {
                                "root": install_dir.replace("\\", "/"),
                                "uat": uat,
                            }
                except OSError:
                    continue
    except OSError:
        pass
    return found


def _scan_install_root(parent):
    """Return {version: {root, uat}} found by scanning a single 'Epic Games' style root."""
    found = {}
    if not os.path.isdir(parent):
        return found
    for entry in os.listdir(parent):
        if not entry.startswith("UE_"):
            continue
        version = entry[3:]
        engine_root = os.path.join(parent, entry)
        uat = _uat_path(engine_root)
        if os.path.exists(uat):
            found[version] = {
                "root": engine_root.replace("\\", "/"),
                "uat": uat,
            }
    return found


def discover_from_known_paths(extra_roots=None):
    """Scan the known install roots + user-supplied extra_install_roots for UE installs."""
    found = {}
    roots = known_install_roots()
    if extra_roots:
        for extra in extra_roots:
            if extra and extra not in roots:
                roots.append(extra)
    for parent in roots:
        found.update(_scan_install_root(parent))
    return found


def discover_engines(extra_roots=None):
    """Merge known-paths + registry discovery. Registry wins on conflict."""
    engines = discover_from_known_paths(extra_roots=extra_roots)
    engines.update(discover_from_registry())
    return dict(sorted(engines.items()))


def default_global_cache():
    return {
        "engine_installations": {},
        "work_directory": "",
        "extra_install_roots": [],
        "onedrive": {
            "azure_client_id": "",
            "access_token": "",
            "refresh_token": "",
            "token_expiry": 0,
            "user_display_name": "",
            "base_folder_path": "",
        },
    }


def _read_json_object(path):
    """Return the JSON object stored at path, or an empty one when it is missing or unreadable."""
    try:
        with open(path, "r", encoding="utf-8") as f:
            data = json.load(f)
    except (OSError, json.JSONDecodeError):
        return {}
    return data if isinstance(data, dict) else {}


def _write_json_object(path, data):
    os.makedirs(os.path.dirname(path), exist_ok=True)
    with open(path, "w", encoding="utf-8") as f:
        json.dump(data, f, indent=2, ensure_ascii=False)


def load_global_cache():
    """Return the settings with the stored tokens merged in, the shape every caller works with."""
    merged = default_global_cache()
    for key, value in _read_json_object(get_global_cache_path()).items():
        if key == ONEDRIVE_SECTION and isinstance(value, dict):
            # A token written into the settings file by hand is not honoured: the
            # credentials file is the only place tokens are read from.
            merged[ONEDRIVE_SECTION].update(
                {name: item for name, item in value.items() if name not in CREDENTIAL_KEYS})
        else:
            merged[key] = value

    stored_credentials = _read_json_object(get_credentials_path()).get(ONEDRIVE_SECTION)
    if isinstance(stored_credentials, dict):
        merged[ONEDRIVE_SECTION].update(
            {name: item for name, item in stored_credentials.items() if name in CREDENTIAL_KEYS})
    return merged


def save_global_cache(cache):
    """Write the settings and the tokens to their two files."""
    onedrive = cache.get(ONEDRIVE_SECTION)
    onedrive = onedrive if isinstance(onedrive, dict) else {}

    settings = dict(cache)
    settings[ONEDRIVE_SECTION] = {name: item for name, item in onedrive.items() if name not in CREDENTIAL_KEYS}
    _write_json_object(get_global_cache_path(), settings)

    credentials_path = get_credentials_path()
    credentials = {name: onedrive[name] for name in CREDENTIAL_KEYS if name in onedrive}
    has_tokens = any(credentials.get(name) for name in SECRET_KEYS)
    if not has_tokens and not os.path.exists(credentials_path):
        # Nothing to keep secret yet: no file is better than a file of empty tokens.
        return
    _write_json_object(credentials_path, {ONEDRIVE_SECTION: credentials})
    try:
        # Only the owner needs to read tokens. Where the file system has no such
        # notion the call changes nothing, which is as good as it gets there.
        os.chmod(credentials_path, 0o600)
    except OSError:
        pass


def printable_cache(cache):
    """Return a copy of the cache that can be printed: stored tokens are replaced by a placeholder."""
    printable = dict(cache)
    onedrive = cache.get(ONEDRIVE_SECTION)
    if isinstance(onedrive, dict):
        printable[ONEDRIVE_SECTION] = {
            name: (SECRET_PLACEHOLDER if name in SECRET_KEYS and item else item)
            for name, item in onedrive.items()
        }
    return printable


def refresh_engines(cache=None):
    """Refresh engine_installations field in the cache and return the updated cache."""
    if cache is None:
        cache = load_global_cache()
    extra_roots = cache.get("extra_install_roots", []) or []
    cache["engine_installations"] = discover_engines(extra_roots=extra_roots)
    save_global_cache(cache)
    return cache


def set_work_directory(path):
    """Update work_directory in the global cache, normalising slashes and creating it."""
    if not path:
        raise ValueError("work directory path is empty")
    normalised = path.replace("\\", "/")
    cache = load_global_cache()
    cache["work_directory"] = normalised
    os.makedirs(normalised, exist_ok=True)
    save_global_cache(cache)
    return cache


def add_install_root(path):
    """Append a new install root to extra_install_roots (dedupe). Does not validate the path."""
    if not path:
        raise ValueError("install root path is empty")
    normalised = path.replace("\\", "/").rstrip("/")
    cache = load_global_cache()
    roots = list(cache.get("extra_install_roots", []) or [])
    if normalised not in roots:
        roots.append(normalised)
    cache["extra_install_roots"] = roots
    save_global_cache(cache)
    return cache


def get_uat_for_version(version):
    """Return RunUAT.bat path for a given engine version, or None if not installed."""
    cache = load_global_cache()
    entry = cache.get("engine_installations", {}).get(version)
    if entry and os.path.exists(entry.get("uat", "")):
        return entry["uat"]
    refreshed = refresh_engines(cache)
    entry = refreshed.get("engine_installations", {}).get(version)
    if entry and os.path.exists(entry.get("uat", "")):
        return entry["uat"]
    return None


def is_onedrive_authenticated():
    cache = load_global_cache()
    onedrive = cache.get("onedrive", {})
    return bool(onedrive.get("access_token")) and bool(onedrive.get("refresh_token"))


def main():
    parser = argparse.ArgumentParser(description="Engine discovery for unreal-plugin-release.")
    parser.add_argument("--refresh", action="store_true", help="Refresh global cache.")
    parser.add_argument("--print-cache", action="store_true", help="Print current global cache as JSON.")

    sub = parser.add_subparsers(dest="command")
    p_set_work = sub.add_parser("set-work-directory", help="Set the global work directory.")
    p_set_work.add_argument("path")

    p_add_root = sub.add_parser("add-install-root", help="Append an extra UE install root.")
    p_add_root.add_argument("path")

    sub.add_parser("list-install-roots", help="Print the merged list of install roots (built-in + extra).")

    args = parser.parse_args()

    if args.command == "set-work-directory":
        try:
            cache = set_work_directory(args.path)
        except ValueError as error:
            print(f"ERROR: {error}", file=sys.stderr)
            sys.exit(1)
        print(json.dumps(printable_cache(cache), indent=2, ensure_ascii=False))
        return

    if args.command == "add-install-root":
        try:
            cache = add_install_root(args.path)
        except ValueError as error:
            print(f"ERROR: {error}", file=sys.stderr)
            sys.exit(1)
        # Re-discover engines now that a new root is registered.
        cache = refresh_engines(cache)
        print(json.dumps(printable_cache(cache), indent=2, ensure_ascii=False))
        return

    if args.command == "list-install-roots":
        cache = load_global_cache()
        roots = known_install_roots() + list(cache.get("extra_install_roots", []) or [])
        print(json.dumps({"install_roots": roots}, indent=2, ensure_ascii=False))
        return

    if args.refresh:
        cache = refresh_engines()
        print(json.dumps(printable_cache(cache), indent=2, ensure_ascii=False))
        return

    if args.print_cache:
        print(json.dumps(printable_cache(load_global_cache()), indent=2, ensure_ascii=False))
        return

    extra_roots = load_global_cache().get("extra_install_roots", []) or []
    print(json.dumps(discover_engines(extra_roots=extra_roots), indent=2, ensure_ascii=False))


if __name__ == "__main__":
    main()
