"""
Create or refresh .agents/unreal-toolbox/ue-project-cache.json for a UE project.

Earlier versions kept the cache at the legacy .claude/ue-project-cache.json. It
is still read when the new one is missing, and ensure_cache() moves it to the
new place (see migrate_legacy_cache()).

Usage (standalone): python setup_cache.py [project_root]  (defaults to cwd)
Importable API   : load_cache(project_root), create_cache(project_root), ensure_cache(project_root),
                   cache_path_of(project_root)
"""

import glob
import json
import os
import shutil
import string
import sys
from typing import Final

# The project cache, relative to the project root: this pack's own folder in the folder agents share.
CACHE_FILENAME: Final = ".agents/unreal-toolbox/ue-project-cache.json"

# Where earlier versions kept the cache (legacy), relative to the project root.
LEGACY_CACHE_FILENAME: Final = ".claude/ue-project-cache.json"

# Project files that earlier versions of the VS Code setup wrote with the legacy cache path inside
# their commands, which read the file directly. While one still names that path, the legacy file is
# copied rather than moved, so those commands keep working until the setup is run again.
LEGACY_PATH_READERS: Final = (".vscode/tasks.json",)


def find_uproject(project_root):
    matches = glob.glob(os.path.join(project_root, "*.uproject"))
    if not matches:
        print(f"ERROR: No .uproject file found in {project_root}", file=sys.stderr)
        sys.exit(1)
    return matches[0].replace("\\", "/")


def get_engine_association(uproject_path):
    with open(uproject_path, "r", encoding="utf-8") as f:
        data = json.load(f)
    return data.get("EngineAssociation", "")


def known_install_roots():
    """Epic Games インストールルートの候補を、実在するドライブから組み立てて返す。

    Registry 検索が外れたときのフォールバック。特定のマシン構成に依存しないよう、
    Epic Games Launcher 既定の Program Files 配下と、`Epic Games` フォルダを持つ
    各ドライブのルートを列挙する。
    """
    roots = []
    program_files = os.environ.get("ProgramFiles")
    if program_files:
        roots.append(os.path.join(program_files, "Epic Games").replace("\\", "/"))
    # A: / B: はフロッピー用の割り当てで、プローブが遅くなるため飛ばす。
    for letter in string.ascii_uppercase[2:]:
        root = letter + ":/Epic Games"
        if os.path.isdir(root) and root not in roots:
            roots.append(root)
    return roots


def find_ubt_from_registry(engine_version):
    """Windows Registry からUEインストールディレクトリを取得してUBTパスを返す。見つからない場合は None。"""
    try:
        import winreg
        key_path = f"SOFTWARE\\EpicGames\\Unreal Engine\\{engine_version}"
        with winreg.OpenKey(winreg.HKEY_LOCAL_MACHINE, key_path) as key:
            install_dir, _ = winreg.QueryValueEx(key, "InstalledDirectory")
            ubt = os.path.join(
                install_dir, "Engine", "Binaries", "DotNET",
                "UnrealBuildTool", "UnrealBuildTool.exe"
            )
            if os.path.exists(ubt):
                return ubt.replace("\\", "/")
    except Exception:
        pass
    return None


# UBT's location inside an engine root, the same for installed and source builds.
UBT_RELATIVE_PATH: Final = "Engine/Binaries/DotNET/UnrealBuildTool/UnrealBuildTool.exe"

# Where UnrealVersionSelector records source builds, as GUID -> engine root values.
SOURCE_BUILDS_REGISTRY_KEY: Final = "SOFTWARE\\Epic Games\\Unreal Engine\\Builds"


def find_ubt_in_ancestors(uproject_path: str) -> str | None:
    """Return the UBT of the engine tree the project sits in, or None.

    A project placed inside a source engine checkout (a "native" project, found
    through Default.uprojectdirs) carries an empty EngineAssociation: its engine
    is simply the tree around it, so the nearest ancestor that holds UBT is it.
    """
    directory = os.path.dirname(os.path.abspath(uproject_path))
    while True:
        candidate_path = os.path.join(directory, UBT_RELATIVE_PATH)
        if os.path.exists(candidate_path):
            return candidate_path.replace("\\", "/")

        parent_directory = os.path.dirname(directory)
        if parent_directory == directory:
            return None
        directory = parent_directory


def find_ubt_from_source_build_registry(engine_association: str) -> str | None:
    """Return the UBT of a source build registered under a GUID association, or None."""
    # winreg exists only on Windows, so a non-Windows host just finds nothing here.
    try:
        import winreg
    except ImportError:
        return None

    try:
        with winreg.OpenKey(winreg.HKEY_CURRENT_USER, SOURCE_BUILDS_REGISTRY_KEY) as key:
            engine_root, _ = winreg.QueryValueEx(key, engine_association)
    except OSError:
        return None

    candidate_path = os.path.join(engine_root, UBT_RELATIVE_PATH)
    return (candidate_path.replace("\\", "/") if os.path.exists(candidate_path) else None)


def find_ubt(engine_association: str, uproject_path: str | None = None) -> str:
    """Return the UBT path for an EngineAssociation, exiting when none is found.

    uproject_path lets an empty association (a project inside a source engine
    checkout) resolve to the engine around it. A GUID association is a source
    build registered with UnrealVersionSelector; anything else is an installed
    version number.
    """
    if not engine_association and uproject_path:
        ubt = find_ubt_in_ancestors(uproject_path)
        if ubt:
            return ubt

    if engine_association.startswith("{"):
        ubt = find_ubt_from_source_build_registry(engine_association)
        if ubt:
            return ubt

    ubt = find_ubt_from_registry(engine_association)
    if ubt:
        return ubt
    suffix = f"UE_{engine_association}/Engine/Binaries/DotNET/UnrealBuildTool/UnrealBuildTool.exe"
    for path in (f"{root}/{suffix}" for root in known_install_roots()):
        if os.path.exists(path):
            return path.replace("\\", "/")
    print(f"ERROR: Could not find UBT for engine version '{engine_association}'", file=sys.stderr)
    sys.exit(1)


def cache_path_of(project_root: str) -> str:
    """Return the cache file to read: the new one, else the legacy one when only it exists.

    Without either, the new path is returned, so a caller that checks for the
    file finds none and a caller that reports the path names the new place.
    """
    cache_path = os.path.join(project_root, CACHE_FILENAME)
    legacy_cache_path = os.path.join(project_root, LEGACY_CACHE_FILENAME)
    if not os.path.isfile(cache_path) and os.path.isfile(legacy_cache_path):
        return legacy_cache_path
    return cache_path


def is_legacy_path_still_read(project_root: str) -> bool:
    """Return whether a project file written by an earlier setup still reads the legacy cache path.

    A file written by an earlier setup names only the legacy path. One written
    now names the new path first and the legacy one as a fallback, so it does
    not need the legacy file.
    """
    for relative_path in LEGACY_PATH_READERS:
        try:
            with open(os.path.join(project_root, relative_path), encoding="utf-8-sig") as reader_file:
                reader_text = reader_file.read()
            if (LEGACY_CACHE_FILENAME in reader_text) and (CACHE_FILENAME not in reader_text):
                return True
        except (OSError, UnicodeDecodeError):
            continue
    return False


def migrate_legacy_cache(project_root: str) -> None:
    """Move a cache left at the legacy place to the new one; the owner's cleanup of that place.

    Only the legacy file exists: it is moved (copied while an earlier setup's
    files still read it). Both exist: the new one is the one every reader uses,
    so the legacy one is removed unless something still reads it. The harness
    folder that held it is left alone. A failure leaves both files as they were,
    and readers still find whichever exists.
    """
    legacy_cache_path = os.path.join(project_root, LEGACY_CACHE_FILENAME)
    if not os.path.isfile(legacy_cache_path):
        return

    cache_path = os.path.join(project_root, CACHE_FILENAME)
    is_still_read = is_legacy_path_still_read(project_root)
    try:
        if not os.path.isfile(cache_path):
            os.makedirs(os.path.dirname(cache_path), exist_ok=True)
            if is_still_read:
                shutil.copyfile(legacy_cache_path, cache_path)
                print(f"Copied {LEGACY_CACHE_FILENAME} to {CACHE_FILENAME} (the legacy file stays while "
                      f"{', '.join(LEGACY_PATH_READERS)} reads it; set the editor up again to move on)",
                      file=sys.stderr)
            else:
                os.replace(legacy_cache_path, cache_path)
                print(f"Moved {LEGACY_CACHE_FILENAME} to {CACHE_FILENAME}", file=sys.stderr)
        elif not is_still_read:
            os.remove(legacy_cache_path)
            print(f"Removed the legacy {LEGACY_CACHE_FILENAME}; {CACHE_FILENAME} is used", file=sys.stderr)
    except OSError as error:
        print(f"WARNING: could not move the legacy {LEGACY_CACHE_FILENAME}: {error}", file=sys.stderr)


def load_cache(project_root):
    """Return (ubt_path, uproject_path) if cache is valid, otherwise None."""
    cache_path = cache_path_of(project_root)
    if not os.path.exists(cache_path):
        return None
    try:
        with open(cache_path, "r", encoding="utf-8") as f:
            data = json.load(f)
        ubt_path = data.get("ubt_path", "")
        uproject_path = data.get("uproject_path", "")
        if os.path.exists(ubt_path) and os.path.exists(uproject_path):
            return ubt_path, uproject_path
    except Exception:
        pass
    return None


def save_cache(project_root, ubt_path, uproject_path):
    # The fields this script does not write (build_target, post_build_hooks, ...) are kept, also
    # when they are still in the legacy file.
    existing_path = cache_path_of(project_root)
    cache_path = os.path.join(project_root, CACHE_FILENAME)
    os.makedirs(os.path.dirname(cache_path), exist_ok=True)
    existing = {}
    if os.path.exists(existing_path):
        try:
            with open(existing_path, "r", encoding="utf-8") as existing_file:
                existing = json.load(existing_file) or {}
        except Exception:
            pass
    existing["ubt_path"] = ubt_path
    existing["uproject_path"] = uproject_path
    with open(cache_path, "w", encoding="utf-8") as f:
        json.dump(existing, f, indent=2)
    migrate_legacy_cache(project_root)


def create_cache(project_root):
    """Discover UBT/uproject paths, save cache, and return (ubt_path, uproject_path)."""
    uproject_path = find_uproject(project_root)
    engine_association = get_engine_association(uproject_path)
    ubt_path = find_ubt(engine_association, uproject_path)
    save_cache(project_root, ubt_path, uproject_path)
    print(f"Cache created: {os.path.join(project_root, CACHE_FILENAME)}")
    print(f"  uproject_path : {uproject_path}")
    print(f"  ubt_path      : {ubt_path}")
    return ubt_path, uproject_path


def ensure_cache(project_root):
    """Load cache if valid, otherwise discover and create it. Returns (ubt_path, uproject_path)."""
    migrate_legacy_cache(project_root)
    cached = load_cache(project_root)
    if cached:
        return cached
    return create_cache(project_root)


def main():
    project_root = os.path.abspath(sys.argv[1] if len(sys.argv) > 1 else ".")
    if not os.path.isdir(project_root):
        print(f"ERROR: Directory not found: {project_root}", file=sys.stderr)
        sys.exit(1)
    ensure_cache(project_root)


if __name__ == "__main__":
    main()
