"""
Create or refresh .claude/ue-project-cache.json for a UE project.

Usage (standalone): python setup_cache.py [project_root]  (defaults to cwd)
Importable API   : load_cache(project_root), create_cache(project_root), ensure_cache(project_root)
"""

import glob
import json
import os
import string
import sys
from typing import Final

CACHE_FILENAME = ".claude/ue-project-cache.json"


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


def load_cache(project_root):
    """Return (ubt_path, uproject_path) if cache is valid, otherwise None."""
    cache_path = os.path.join(project_root, CACHE_FILENAME)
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
    cache_path = os.path.join(project_root, CACHE_FILENAME)
    os.makedirs(os.path.dirname(cache_path), exist_ok=True)
    existing = {}
    if os.path.exists(cache_path):
        try:
            with open(cache_path, "r", encoding="utf-8") as f:
                existing = json.load(f) or {}
        except Exception:
            pass
    existing["ubt_path"] = ubt_path
    existing["uproject_path"] = uproject_path
    with open(cache_path, "w", encoding="utf-8") as f:
        json.dump(existing, f, indent=2)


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
