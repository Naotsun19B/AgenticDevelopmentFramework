"""
Run RunUAT BuildPlugin for a single engine version, then check the package's DLL imports.

Reads project cache from .agents/unreal-plugin-release/ue-plugin-cache.json and the global engine
installations cache to locate RunUAT.bat.

After a successful BuildPlugin, check_optional_imports.py runs against the package
output as a blocking step: a module DLL that statically imports a plugin which may be
disabled makes the whole plugin fail to load for users who disabled it, and nothing in
the build itself reports that. Configured by build_options.optional_import_check:
  {"enabled": true, "requirements": "<path, relative to the project root>"}
"requirements" is only needed when the .uplugin has modules with "LoadingPhase": "None"
(see check_optional_imports.py for the accepted formats); "extra_requirements" is an optional
list of further requirement files merged with it (--extra-requirements). The project's
Config/UnrealPluginRelease/ExtraImportRequirements.json is read without being listed: the check
finds it from the --project-root this script passes (it is outside the package, so never shipped).
"enabled": false skips the check and says so; it never reports a skipped check as passed.
A build without the host platform (--no-host-platform, or build_options.no_host_platform) skips
it the same way: only the game targets are built, they link the plugin's modules statically, and
the package has no module DLL whose import table could be read.

--no-host-platform builds without the editor for this run only, leaving the project cache as it
is. Its output goes to PrebuiltPlugins/<EngineVersion>-NoHostPlatform, so the full package of an
earlier run (which zip-up reads from PrebuiltPlugins/<EngineVersion>) is not overwritten.

Before BuildPlugin starts, two Fab requirements that nothing in BuildPlugin itself reports are
checked:
  - every module in the .uplugin carries a "PlatformAllowList" or a "PlatformDenyList"
    (Fab Technical Requirements 4.3.6.b);
  - every source and header file under Source/ starts with a copyright notice that is not Epic's
    generated one (4.3.6.1.b). build_options.copyright_holder, when set, must appear in it too.

Exit codes:
  RunUAT's exit code when BuildPlugin fails.
  0   BuildPlugin succeeded and the import check passed (or was explicitly disabled).
  2   The project cache, the .uplugin or RunUAT could not be found or read.
  70  BuildPlugin succeeded but the import check found violations.
  71  BuildPlugin succeeded but the import check could not determine a result.
  72  Not built: a module in the .uplugin has neither PlatformAllowList nor PlatformDenyList.
  73  Not built: a source file does not start with a copyright notice (naming the holder, if set).

Usage:
  python build_plugin.py --engine-version 5.4 [--project-root .] [--no-host-platform]
"""

import argparse
import contextlib
import json
import os
import re
import subprocess
import sys
import threading
import time
from datetime import datetime, timezone
from typing import Final

sys.path.insert(0, os.path.dirname(__file__))
import pack_calls  # noqa: E402
from engine_discovery import get_uat_for_version  # noqa: E402
from package_helpers import (  # noqa: E402
    get_built_plugin_directory,
)
from plugin_cache import get_cache_path, inspect_uplugin, load_cache  # noqa: E402


def is_ue_5_3(engine_version):
    parts = engine_version.split(".")
    if len(parts) < 2:
        return False
    try:
        return int(parts[0]) == 5 and int(parts[1]) == 3
    except ValueError:
        return False


def normalize_compiler(compiler):
    # Map a user-supplied compiler name onto the token RunUAT/UBT expects for -Compiler=.
    # None / empty means "use the platform default toolchain" (MSVC on Windows).
    if not compiler:
        return None
    known = {"clang": "Clang", "clang-cl": "Clang", "intel": "Intel", "default": "Default"}
    return known.get(compiler.lower(), compiler)


def get_engine_root_from_uat(uat_path):
    # uat_path is "<root>/Engine/Build/BatchFiles/RunUAT.bat" (see engine_discovery._uat_path).
    suffix = "/Engine/Build/BatchFiles/RunUAT.bat"
    if uat_path.endswith(suffix):
        return uat_path[: -len(suffix)]
    return os.path.dirname(os.path.dirname(os.path.dirname(os.path.dirname(uat_path))))


def get_xml_config_cache_path(engine_root):
    # Mirrors UnrealBuildTool's own cache filename (Engine/Source/Programs/UnrealBuildTool/
    # Configuration/Xml/XmlConfig.cs): XmlConfigCache-{Root.Replace(":","").Replace(sep,'+')}.bin
    # under %LOCALAPPDATA%/UnrealEngine. A stale cache here can mask a freshly written
    # BuildConfiguration.xml (the cache is keyed by input-file timestamps, and in practice
    # was observed to not pick up a same-second edit), so it must be cleared alongside it.
    local_app_data = os.environ.get("LOCALAPPDATA")
    if not local_app_data:
        return None
    escaped = engine_root.replace("/", "\\").replace(":", "").replace("\\", "+")
    return os.path.join(local_app_data, "UnrealEngine", f"XmlConfigCache-{escaped}.bin")


@contextlib.contextmanager
def clang_compiler_override(engine_root, enabled):
    """Temporarily force UnrealBuildTool to select Clang for this engine install.

    RunUAT's BuildPlugin command does NOT forward -Compiler= to UnrealBuildTool
    (BuildPluginCommand.Automation.cs has no passthrough for unrecognized/UBT-only
    parameters) -- it is silently accepted and ignored, so a plain `-Compiler=Clang`
    on the RunUAT command line still builds with MSVC. Confirmed by engine source
    inspection and by observing the "Toolchain Information" block still reporting
    "Using Visual Studio ... toolchain" with -Compiler=Clang passed.
    The only route that reliably works is UBT's own XML config
    (WindowsPlatform/Compiler in BuildConfiguration.xml), which every UBT launch
    path reads regardless of how it was invoked (RunUAT, direct UBT.dll, etc).

    This mutates engine-scoped (not run-scoped) state for the duration of the
    `with` block: ANY other build against the same engine install started while
    this is active will also pick up Clang. The original BuildConfiguration.xml
    contents (or its absence) are restored in `finally`, and the stale cache is
    cleared again afterward so normal MSVC builds are unaffected once this
    returns -- but a hard kill of this process (not a normal exception) will
    skip the `finally` block and leave Clang forced; re-running with
    --compiler clang (or omitting it) rewrites/removes the file and fixes it.
    """
    if not enabled:
        yield
        return

    config_path = os.path.join(engine_root, "Engine", "Saved", "UnrealBuildTool", "BuildConfiguration.xml")
    cache_path = get_xml_config_cache_path(engine_root)
    had_config = os.path.exists(config_path)
    original_config = None
    if had_config:
        with open(config_path, "r", encoding="utf-8") as f:
            original_config = f.read()

    print(
        f"[Clang override] Writing {config_path} (WindowsPlatform/Compiler=Clang) "
        f"for the duration of this build. This affects ALL builds against this "
        f"engine install until restored.",
        file=sys.stderr,
    )
    os.makedirs(os.path.dirname(config_path), exist_ok=True)
    with open(config_path, "w", encoding="utf-8") as f:
        f.write(
            '<?xml version="1.0" encoding="utf-8" ?>\n'
            '<Configuration xmlns="https://www.unrealengine.com/BuildConfiguration">\n'
            "    <WindowsPlatform>\n"
            "        <Compiler>Clang</Compiler>\n"
            "    </WindowsPlatform>\n"
            "</Configuration>\n"
        )
    if cache_path and os.path.exists(cache_path):
        os.remove(cache_path)

    try:
        yield
    finally:
        if had_config:
            with open(config_path, "w", encoding="utf-8") as f:
                f.write(original_config)
        else:
            os.remove(config_path)
        if cache_path and os.path.exists(cache_path):
            os.remove(cache_path)
        print(f"[Clang override] Restored {config_path} to its pre-build state.", file=sys.stderr)


def build_uat_arguments(engine_version, uplugin_path, output_dir, build_options, compiler=None):
    arguments = [
        "BuildPlugin",
        f'-Plugin="{uplugin_path}"',
        f'-Package="{output_dir}"',
    ]

    normalized_compiler = normalize_compiler(compiler)
    if normalized_compiler:
        arguments.append(f"-Compiler={normalized_compiler}")

    if build_options.get("no_host_platform"):
        arguments.append("-NoHostPlatform")
    else:
        host_platforms = build_options.get("host_platforms") or []
        if host_platforms:
            arguments.append(f'-HostPlatforms={"+".join(host_platforms)}')

    target_platforms = build_options.get("target_platforms") or []
    if target_platforms:
        arguments.append(f'-TargetPlatforms={"+".join(target_platforms)}')

    if build_options.get("rocket"):
        arguments.append("-Rocket")

    if build_options.get("create_sub_folder"):
        arguments.append("-CreateSubFolder")

    if build_options.get("strict_includes"):
        if is_ue_5_3(engine_version):
            print(
                "WARNING: -StrictIncludes is skipped on UE5.3 due to known engine include errors.",
                file=sys.stderr,
            )
        else:
            arguments.append("-StrictIncludes")

    if build_options.get("unversioned"):
        arguments.append("-Unversioned")

    return arguments


NO_HOST_PLATFORM_OUTPUT_SUFFIX: Final = "-NoHostPlatform"


def apply_no_host_platform_override(build_options: dict, no_host_platform: bool) -> dict:
    """Return the build options for this run, with the host platform dropped when asked.

    The project cache is not modified: the override lives only in the returned copy.
    """
    if not no_host_platform:
        return build_options
    overridden = dict(build_options)
    overridden["no_host_platform"] = True
    return overridden


def resolve_output_directory(default_output_directory: str, build_options: dict, no_host_platform: bool) -> str:
    """Return where this run's package goes.

    Only the command-line override moves the output. A project whose cache always drops
    the host platform keeps the usual directory, which zip-up reads from.
    """
    if no_host_platform and not build_options.get("no_host_platform"):
        return default_output_directory + NO_HOST_PLATFORM_OUTPUT_SUFFIX
    return default_output_directory


# --- cross-session coordination ----------------------------------------------
#
# RunUAT BuildPlugin ends up in UnrealBuildTool, which takes a mutex named after
# its own assembly path - one per engine installation, shared by every build on
# the machine. Staying outside that coordination does not make this build faster;
# it makes the other one wait. A build.py build was measured stalled for 53
# minutes behind a plugin build, showing 'Build starting' the whole time, because
# this script held the mutex without holding any lease.
#
# The lease is keyed on the engine root rather than on a repository, because that
# is what the mutex is keyed on: two different projects on one engine contend,
# and two projects on different engines do not.
#
# Everything here fails open. A coordinator that cannot be reached must not stop
# a build - the cost is the collision we had before, while the cost of refusing
# is work that cannot proceed at all.

# The coordinator belongs to another pack, so it is named, not located: the launcher
# knows where packs are installed (see pack_calls.py).
COORDINATOR_ADDRESS = ("session-coordination", "scripts/coord.py")

# Name of the lease on an engine installation. It has to be the one every other
# build on that engine takes (the project build of the unreal-toolbox pack takes
# it under this name): a lease under a name of this script's own is seen by
# nobody, and the two builds then meet inside UnrealBuildTool's mutex instead.
ENGINE_LEASE_RESOURCE: Final = "engine-build"

ENGINE_LEASE_TTL_SECONDS = 30 * 60
ENGINE_LEASE_RENEW_INTERVAL_SECONDS = 60
ENGINE_LEASE_POLL_SECONDS = 20


# One identity for this build, reused by every coord.py call it makes. Why it is
# fixed here and not left to coord.py is told in pack_calls.session_identity().
SESSION_IDENTITY = pack_calls.session_identity()


def coordination_available():
    return pack_calls.is_script_installed(*COORDINATOR_ADDRESS)


def run_coord(engine_root, *args):
    """Call coord.py against the engine's shared lease. (code, stdout, stderr)."""
    coord_command = pack_calls.script_command(*COORDINATOR_ADDRESS)
    if coord_command is None:
        return None, "", ""
    try:
        done = subprocess.run(
            [*coord_command, "--session-id", SESSION_IDENTITY,
             *args, "--shared", engine_root],
            capture_output=True, text=True, timeout=60,
        )
        return done.returncode, done.stdout, done.stderr
    except Exception as error:
        print(f"NOTE: coordination call failed ({error}); building without it.", file=sys.stderr)
        return None, "", ""


def engine_lease_expiry_held_beforehand(engine_root: str) -> str | None:
    """Return the expiry of an engine lease this session already holds, or None.

    A session that keeps an engine to itself across several builds takes the
    lease itself before the first one. The coordinator's acquire is re-entrant
    for the same session, so the acquire of this build succeeds on that lease
    instead of creating its own, and a plain release at the end would end the
    session's hold with the first build. Knowing the lease was there before lets
    the build hand it back instead.
    """
    code, out, _ = run_coord(engine_root, "inspect", ENGINE_LEASE_RESOURCE)
    if code != 0:
        return None

    try:
        lease = json.loads(out)
    except ValueError:
        return None

    if lease.get("held") and lease.get("is_mine"):
        return lease.get("expires_at") or ""

    return None


def hand_back_engine_lease(engine_root: str, expires_at: str) -> None:
    """Leave an engine lease the session held before this build as the session left it.

    The acquire and the renewals of this build moved its expiry to their own
    lifetime, so the original expiry is put back. A lease whose original expiry
    passed while the build ran is released, which is what would have happened to
    it had the build not touched it.
    """
    try:
        expiry = datetime.fromisoformat(expires_at)
    except ValueError:
        expiry = None

    remaining_seconds = 0
    if expiry is not None:
        if expiry.tzinfo is None:
            # The coordinator writes its moments in UTC and reads one without an offset as UTC.
            expiry = expiry.replace(tzinfo=timezone.utc)

        remaining_seconds = int((expiry - datetime.now(timezone.utc)).total_seconds())

    if remaining_seconds > 0:
        run_coord(engine_root, "renew", ENGINE_LEASE_RESOURCE, "--ttl", str(remaining_seconds))
    else:
        run_coord(engine_root, "release", ENGINE_LEASE_RESOURCE)


@contextlib.contextmanager
def engine_build_lease(engine_root):
    """Hold the engine's build lease for the duration of the build."""
    if not engine_root or not coordination_available():
        yield False
        return

    held = False
    announced = False
    expiry_held_before = engine_lease_expiry_held_beforehand(engine_root)
    while True:
        code, _, err = run_coord(
            engine_root, "acquire", ENGINE_LEASE_RESOURCE,
            "--ttl", str(ENGINE_LEASE_TTL_SECONDS),
            "--purpose", f"BuildPlugin ({os.path.basename(engine_root)})",
            # This process holds the lease for the whole build, not the coord.py
            # that records it and exits immediately.
            "--pid", str(os.getpid()),
        )
        if code == 0:
            held = True
            break
        if code != 3:
            # Could not be evaluated. coord.py has already said why on stderr.
            break
        if not announced:
            print(f"[Coord] Another build holds this engine. Waiting.\n        {err.strip()}",
                  flush=True)
            announced = True
        time.sleep(ENGINE_LEASE_POLL_SECONDS)

    stop = threading.Event()
    if held:
        def renew():
            while not stop.wait(ENGINE_LEASE_RENEW_INTERVAL_SECONDS):
                run_coord(engine_root, "renew", ENGINE_LEASE_RESOURCE, "--ttl", str(ENGINE_LEASE_TTL_SECONDS))
        threading.Thread(target=renew, daemon=True).start()
        print(f"[Coord] Holding the build lease for {engine_root}", flush=True)

    try:
        yield held
    finally:
        # Runs on a failed build and on an interrupt as well: a lease left behind
        # blocks every other build on this engine until its TTL runs out.
        stop.set()
        if held:
            if expiry_held_before is not None:
                hand_back_engine_lease(engine_root, expiry_held_before)
            else:
                run_coord(engine_root, "release", ENGINE_LEASE_RESOURCE)


# --- post-build import check ----------------------------------------------------
#
# Runs as a separate process so that anything going wrong inside the check (a missing
# module, a crash on an odd DLL) surfaces as "undeterminable" rather than as a build
# that silently passed.

CHECK_OPTIONAL_IMPORTS_SCRIPT = os.path.join(os.path.dirname(os.path.abspath(__file__)), "check_optional_imports.py")
# Chosen outside the values of AutomationTool's ExitCode enum (EpicGames.Build/Automation/ExitCode.cs,
# which uses 0-57, 100-103, 150-155 and 200-202), so a failed check is never mistaken for a RunUAT error.
EXIT_IMPORT_VIOLATIONS = 70
EXIT_IMPORT_UNDETERMINABLE = 71
EXIT_PLATFORM_LIST_MISSING = 72

PLATFORM_LIST_KEYS = ("PlatformAllowList", "PlatformDenyList")


def find_modules_without_platform_list(uplugin_path):
    """Return the names of the .uplugin's modules that have no platform list.

    Raises ValueError when the descriptor cannot be read as JSON. The engine's own parser
    accepts trailing commas, so they are dropped before parsing.
    """
    with open(uplugin_path, "r", encoding="utf-8-sig") as handle:
        text = handle.read()
    descriptor = json.loads(re.sub(r",(\s*[\]}])", r"\1", text))
    missing = []
    for module in descriptor.get("Modules", []):
        if not any(key in module for key in PLATFORM_LIST_KEYS):
            missing.append(module.get("Name", "<unnamed>"))
    return missing


EXIT_COPYRIGHT_MISSING = 73

SOURCE_FILE_EXTENSIONS = (".h", ".hpp", ".cpp", ".cc", ".inl", ".cs")
COPYRIGHT_PATTERN = re.compile(r"Copyright\s+(?:\(c\)\s*)?\d{4}", re.IGNORECASE)


def find_files_without_copyright(source_directory, holder=None):
    """Return (checked count, [(relative path, first line)]) for source files lacking a notice.

    Fab Technical Requirements 4.3.6.1.b: every source and header file carries a copyright
    comment with the publisher's name and a year, and not Epic's generated one. The first
    non-empty line is read. When holder is given, the line must also name it.
    """
    offenders = []
    checked = 0
    for current, directories, files in os.walk(source_directory):
        directories[:] = [name for name in directories if name not in ("Intermediate", "Binaries")]
        for name in files:
            if not name.lower().endswith(SOURCE_FILE_EXTENSIONS):
                continue
            checked += 1
            path = os.path.join(current, name)
            with open(path, "r", encoding="utf-8-sig", errors="replace") as handle:
                first_line = ""
                for line in handle:
                    if line.strip():
                        first_line = line.strip()
                        break
            has_notice = bool(COPYRIGHT_PATTERN.search(first_line)) and "Epic Games" not in first_line
            if has_notice and holder:
                has_notice = holder in first_line
            if not has_notice:
                offenders.append((os.path.relpath(path, source_directory).replace("\\", "/"), first_line[:100]))
    return checked, offenders


def check_copyright_notices(uplugin_path, holder=None):
    """Run the pre-build copyright check over the plugin's Source/. Returns an exit code."""
    source_directory = os.path.join(os.path.dirname(uplugin_path), "Source")
    if not os.path.isdir(source_directory):
        print(f"[Copyright] no Source/ next to {uplugin_path}; nothing to check.")
        return 0

    checked, offenders = find_files_without_copyright(source_directory, holder)
    if checked == 0:
        print(f"ERROR: no source file found under {source_directory}; the copyright check saw nothing.", file=sys.stderr)
        return 2
    holder_note = f" naming '{holder}'" if holder else ""
    if not offenders:
        print(f"[Copyright] {checked} source file(s) checked; every first line is a copyright notice{holder_note}.")
        return 0

    print(
        f"[Copyright] NOT BUILT: {len(offenders)} of {checked} source file(s) do not start with a copyright "
        f"notice{holder_note} (Fab Technical Requirements 4.3.6.1.b):",
        file=sys.stderr,
    )
    for path, first_line in offenders[:50]:
        print(f"  - {path} | {first_line!r}", file=sys.stderr)
    if len(offenders) > 50:
        print(f"  ... and {len(offenders) - 50} more", file=sys.stderr)
    return EXIT_COPYRIGHT_MISSING


def check_platform_lists(uplugin_path):
    """Run the pre-build platform list check. Returns an exit code, 0 when every module has one."""
    try:
        missing = find_modules_without_platform_list(uplugin_path)
    except (OSError, ValueError) as error:
        print(f"ERROR: could not read {uplugin_path} to check its platform lists: {error}", file=sys.stderr)
        return 2

    if not missing:
        print("[PlatformList] every module has PlatformAllowList or PlatformDenyList.")
        return 0

    print(
        f"[PlatformList] NOT BUILT: {len(missing)} module(s) have neither PlatformAllowList nor "
        f"PlatformDenyList, which Fab rejects (Fab Technical Requirements 4.3.6.b):",
        file=sys.stderr,
    )
    for name in missing:
        print(f"  - {name}", file=sys.stderr)
    return EXIT_PLATFORM_LIST_MISSING


def build_import_check_command(output_dir, engine_root, project_root, check_options):
    """Return the check_optional_imports.py command line for a finished package."""
    command = [
        sys.executable, CHECK_OPTIONAL_IMPORTS_SCRIPT,
        "--plugin-root", output_dir,
        "--engine-root", engine_root,
        "--project-root", project_root,
    ]
    requirements = (check_options.get("requirements") or "").strip()
    if requirements:
        if not os.path.isabs(requirements):
            requirements = os.path.join(project_root, requirements)
        command += ["--requirements", requirements.replace("\\", "/")]
    for extra in check_options.get("extra_requirements") or []:
        extra = str(extra).strip()
        if not extra:
            continue
        if not os.path.isabs(extra):
            extra = os.path.join(project_root, extra)
        command += ["--extra-requirements", extra.replace("\\", "/")]
    return command


def map_import_check_exit_code(check_exit_code):
    """Map the check's exit code onto this script's post-build exit codes."""
    if check_exit_code == 0:
        return 0
    if check_exit_code == 1:
        return EXIT_IMPORT_VIOLATIONS
    return EXIT_IMPORT_UNDETERMINABLE


def run_optional_import_check(output_dir, engine_root, project_root, build_options):
    """Run the blocking import check on the package output and return this script's exit code."""
    check_options = build_options.get("optional_import_check") or {}
    if not isinstance(check_options, dict):
        print(
            "[OptionalImports] ERROR build_options.optional_import_check must be an object.",
            file=sys.stderr,
        )
        return EXIT_IMPORT_UNDETERMINABLE

    print("-" * 100)
    if check_options.get("enabled", True) is False:
        # Said out loud so a disabled check is never read as a passed one.
        print("[OptionalImports] SKIPPED: disabled by build_options.optional_import_check.enabled=false. "
              "The package's DLL imports were NOT checked.")
        return 0

    if build_options.get("no_host_platform"):
        # Not a pass either: the check has nothing to read, so it is reported as not run.
        print("[OptionalImports] SKIPPED: built without the host platform. Only the game targets were built, "
              "and they link the modules statically, so there is no module DLL to read. "
              "The package's DLL imports were NOT checked.")
        return 0

    command = build_import_check_command(output_dir, engine_root, project_root, check_options)
    print(f"[OptionalImports] {' '.join(command)}", flush=True)
    try:
        completed = subprocess.run(command)
    except OSError as error:
        print(f"[OptionalImports] ERROR could not start the import check: {error}", file=sys.stderr)
        return EXIT_IMPORT_UNDETERMINABLE

    exit_code = map_import_check_exit_code(completed.returncode)
    if exit_code == EXIT_IMPORT_VIOLATIONS:
        print("[OptionalImports] BUILD FAILED: BuildPlugin succeeded, but a module imports a plugin that may be disabled.")
    elif exit_code == EXIT_IMPORT_UNDETERMINABLE:
        print("[OptionalImports] BUILD FAILED: BuildPlugin succeeded, but the import check could not determine a result.")
    return exit_code


def main():
    parser = argparse.ArgumentParser(description="Build a UE plugin via RunUAT.")
    parser.add_argument("--engine-version", required=True)
    parser.add_argument("--project-root", default=".")
    parser.add_argument(
        "--compiler",
        default=None,
        help="Override the toolchain via RunUAT -Compiler= (e.g. Clang). "
        "Omit to use the platform default (MSVC on Windows).",
    )
    parser.add_argument(
        "--no-host-platform",
        action="store_true",
        help="Build without the host platform (the editor) for this run only, without editing the "
        "project cache. The package goes to PrebuiltPlugins/<EngineVersion>-NoHostPlatform.",
    )
    args = parser.parse_args()

    project_root = os.path.abspath(args.project_root)
    cache = load_cache(project_root)
    if cache is None:
        print(
            f"ERROR: project cache not found at {get_cache_path(project_root)}. "
            f"Run the setup skill of unreal-plugin-release first.",
            file=sys.stderr,
        )
        sys.exit(2)

    uplugin_path = cache.get("uplugin_path", "")
    if not uplugin_path:
        print("ERROR: uplugin_path is not set in the project cache.", file=sys.stderr)
        sys.exit(2)
    if not os.path.isabs(uplugin_path):
        uplugin_path = os.path.join(project_root, uplugin_path)
    uplugin_path = uplugin_path.replace("\\", "/")
    if not os.path.exists(uplugin_path):
        print(f"ERROR: uplugin not found: {uplugin_path}", file=sys.stderr)
        sys.exit(2)

    platform_list_exit_code = check_platform_lists(uplugin_path)
    if platform_list_exit_code != 0:
        sys.exit(platform_list_exit_code)

    copyright_holder = (cache.get("build_options", {}).get("copyright_holder") or "").strip() or None
    copyright_exit_code = check_copyright_notices(uplugin_path, copyright_holder)
    if copyright_exit_code != 0:
        sys.exit(copyright_exit_code)

    uat_path = get_uat_for_version(args.engine_version)
    if not uat_path:
        print(
            f"ERROR: RunUAT.bat for engine {args.engine_version} not found. "
            f"Re-run the init skill of unreal-plugin-release to refresh engine installations.",
            file=sys.stderr,
        )
        sys.exit(2)

    cached_build_options = cache.get("build_options", {})
    build_options = apply_no_host_platform_override(cached_build_options, args.no_host_platform)

    use_friendly_name = cache.get("misc", {}).get("use_friendly_name", True)
    output_dir = resolve_output_directory(
        get_built_plugin_directory(uplugin_path, use_friendly_name, args.engine_version),
        cached_build_options,
        args.no_host_platform,
    )
    os.makedirs(output_dir, exist_ok=True)

    info = inspect_uplugin(uplugin_path)
    print("=" * 100)
    print(f"[Plugin] {info['friendly_name']} ({info['plugin_name']}) v{info['version_name']}")
    print(f"[Engine] {args.engine_version}")
    print(f"[Output] {output_dir}")
    if build_options.get("no_host_platform"):
        print("[Host] not built (-NoHostPlatform): only the game targets are compiled")
    print("-" * 100)

    arguments = build_uat_arguments(
        args.engine_version,
        uplugin_path,
        output_dir,
        build_options,
        compiler=args.compiler,
    )

    # Older engines (e.g. 4.27) run AutomationTool.exe via a bare filename after
    # `pushd Binaries\DotNET\`, relying on cmd.exe's implicit current-directory
    # executable search. When NoDefaultCurrentDirectoryInExePath is set, that
    # search is disabled and RunUAT.bat fails with "'AutomationTool.exe' is not
    # recognized...". PowerShell re-populates this var from the Machine scope
    # on its own regardless of the environment passed to the subprocess, so it
    # must be cleared inside the PowerShell session itself (not via env=) right
    # before invoking RunUAT.bat. This doesn't touch the machine/registry
    # setting and has no effect on newer engines, which don't rely on that
    # lookup.
    ps_command = (
        "Remove-Item Env:NoDefaultCurrentDirectoryInExePath -ErrorAction SilentlyContinue; "
        "& '" + uat_path + "' " + " ".join(arguments) + "; exit $LASTEXITCODE"
    )
    print(f"[UAT] {ps_command}")
    print("-" * 100)

    engine_root = get_engine_root_from_uat(uat_path)
    is_clang = normalize_compiler(args.compiler) == "Clang"
    with engine_build_lease(engine_root):
        with clang_compiler_override(engine_root, is_clang):
            result = subprocess.run(["powershell", "-Command", ps_command])
    if result.returncode != 0:
        sys.exit(result.returncode)

    # Outside the lease: the check only reads files and does not contend for the engine.
    sys.exit(run_optional_import_check(output_dir, engine_root, project_root, build_options))


if __name__ == "__main__":
    main()
