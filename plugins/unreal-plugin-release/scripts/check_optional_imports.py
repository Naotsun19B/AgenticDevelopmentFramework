"""
Check that a built UE plugin never makes the OS loader pull in a plugin that may be disabled.

A module DLL fails to load when it statically imports a DLL the OS loader cannot find.
For an engine or project plugin that the user has disabled, that is exactly what happens:
its binaries are not on the module search path. So a module that is always loaded must not
import anything that may be disabled, and a module that is only loaded on demand
(`"LoadingPhase": "None"` in the .uplugin) must only import the plugins its loader checks
before loading it.

Steps:
  1. Read the .uplugin and split the modules into deferred (`LoadingPhase: None`) and
     always-loaded (everything else).
  2. Read every module DLL's import table. DLL names come from the `Binaries/Win64/*.modules`
     manifests (one per build configuration), never from a guessed `UnrealEditor-<Module>.dll`.
  3. Attribute each imported DLL to where it lives: this plugin, the engine core
     (`Engine/Binaries`), an engine plugin, a project plugin, or the OS / CRT.
  4. An always-loaded module is in violation when it imports from a plugin that may be
     disabled, or from one of this plugin's deferred modules.
  5. A deferred module is in violation when it imports from a plugin that may be disabled
     and that plugin is not among the module's RequiredPlugins (including those of the
     modules it depends on, transitively), or when it imports another deferred module that is
     not among its DependsOnModules.
  6. An import that cannot be attributed makes the result undeterminable (fail-closed).

"May be disabled" is decided by listing the safe side: the engine core, this plugin's own
always-loaded modules, known OS / CRT DLLs, and plugins the .uplugin declares with
`"Enabled": true` and no `"Optional": true`. Everything else may be disabled, including
engine plugins that are `EnabledByDefault`: a project can still turn those off.

Only the regular import directory is read. Delay-loaded imports do not fail at load time.

The per-module requirements (step 5) are supplied with --requirements, in one of two forms:
  - JSON: {"Modules": {"<Module>": {"RequiredPlugins": [...], "DependsOnModules": [...]}}}
    or  {"Integrations": [{"Name": "<Module>", "RequiredPlugins": [...], "DependsOn": [...]}]}
  - An Unreal C++ source file holding the table as brace initializers, one row per line,
    whose first three fields are the module name, its required plugins and the modules it
    depends on:  { TEXT("Module"), { TEXT("PluginA") }, { TEXT("OtherModule") }, ... },
    A row may continue over several lines while its braces are unbalanced; conditional
    directive lines inside it are skipped, so both arms of an #if read as one list.

Without --requirements, the file named by build_options.optional_import_check.requirements in
<working directory>/.agents/unreal-plugin-release/ue-plugin-cache.json (or, when that is missing,
in the legacy .claude/ue-plugin-cache.json) is used (relative to the working directory),
and one "Requirements (from ...)" line names it. This is the table the release build passes, so a
manual run from the project root judges the same table. With neither, no table is read.

--extra-requirements adds more rows from further files (same two forms; repeat the option for
several files). The rows are merged with the --requirements rows into one table. A module named
in two of the files is an error, because neither row can be preferred. An extra file that is
missing, unreadable or holds no row makes the result undeterminable. Use it for a deferred
module that is deliberately kept out of the main table, so that the table's loader never loads it.

The conventional file is read without any option: <ProjectRoot>/Config/UnrealPluginRelease/
ExtraImportRequirements.json (ProjectRoot is --project-root, or the nearest ancestor of the plugin
folder holding a .uproject). It lives in the project, outside every plugin folder, so BuildPlugin
never packages it, and being in the repository it needs no per-machine cache setting. If it exists
it is merged like an --extra-requirements file and one "Auto-loaded" line names it; if it does not
exist nothing changes. Naming the same file with --extra-requirements as well is not an error: it
is read once (files are compared by their real path).

Optional: --compare-definitions <other Intermediate> --pattern <regex> compares the values
of the macros matching the pattern across the `Definitions.*.h` files of this build and of
another build (for example, a packaged build against a development build).

Usage:
  python check_optional_imports.py --plugin-root <PluginDir> --engine-root <EngineRoot>
      [--project-root <ProjectDir>] [--requirements <File>]
      [--extra-requirements <File> ...] [--json]
  python check_optional_imports.py --plugin-root <PluginDir> --definitions-only
      --compare-definitions <OtherIntermediate> --pattern "^UAIP_WITH_"

Exit codes:
  0  No violation, and everything was attributed.
  1  One or more violations (definitions mismatch included).
  2  The result could not be determined (nothing scanned, unattributed imports, missing or
     unreadable inputs).
"""

import argparse
import fnmatch
import json
import os
import re
import struct
import sys
from typing import Final

sys.path.insert(0, os.path.dirname(__file__))
from engine_discovery import load_global_cache  # noqa: E402
from plugin_cache import find_cache_path  # noqa: E402

# The unreal-toolbox pack's project cache, relative to the working directory, the new place first.
# The second is where earlier versions kept it (legacy), read when the new one is missing.
PROJECT_CACHE_PATHS: Final = (
    os.path.join(".agents", "unreal-toolbox", "ue-project-cache.json"),
    os.path.join(".claude", "ue-project-cache.json"),  # legacy
)

EXIT_CLEAN = 0
EXIT_VIOLATIONS = 1
EXIT_UNDETERMINABLE = 2

LOG_PREFIX = "[OptionalImports]"

# Where an imported DLL was attributed to.
KIND_OWN_ALWAYS = "own-always-loaded"
KIND_OWN_DEFERRED = "own-deferred"
KIND_ENGINE_CORE = "engine-core"
KIND_ENGINE_PLUGIN = "engine-plugin"
KIND_PROJECT_PLUGIN = "project-plugin"
KIND_OS = "os"

DEFERRED_LOADING_PHASE = "None"

# OS and C/C++ runtime DLLs a UE module may import. Anything else found in the Windows system
# directory is also treated as OS (see DllIndex.lookup); this list covers hosts where that
# directory cannot be read, and the redistributable runtime that is not always installed there.
KNOWN_OS_DLLS = {
    "advapi32.dll", "bcrypt.dll", "cfgmgr32.dll", "comctl32.dll", "comdlg32.dll", "crypt32.dll",
    "d3d11.dll", "d3d12.dll", "d3dcompiler_47.dll", "dbghelp.dll", "dinput8.dll", "dnsapi.dll",
    "dwmapi.dll", "dxgi.dll", "gdi32.dll", "hid.dll", "imm32.dll", "iphlpapi.dll",
    "kernel32.dll", "mpr.dll", "msvcrt.dll", "ncrypt.dll", "netapi32.dll", "normaliz.dll",
    "ntdll.dll", "ole32.dll", "oleaut32.dll", "opengl32.dll", "powrprof.dll", "psapi.dll",
    "rpcrt4.dll", "secur32.dll", "setupapi.dll", "shell32.dll", "shlwapi.dll", "user32.dll",
    "userenv.dll", "uxtheme.dll", "version.dll", "winhttp.dll", "wininet.dll", "winmm.dll",
    "wintrust.dll", "ws2_32.dll", "wsock32.dll", "xinput1_3.dll", "xinput1_4.dll",
    "ucrtbase.dll", "concrt140.dll", "msvcp140.dll", "msvcp140_1.dll", "msvcp140_2.dll",
    "msvcp140_atomic_wait.dll", "msvcp140_codecvt_ids.dll", "vcruntime140.dll",
    "vcruntime140_1.dll", "vccorlib140.dll",
}
KNOWN_OS_DLL_PREFIXES = ("api-ms-win-", "ext-ms-win-")

# Directories under a plugin that never hold its .uplugin or nested plugins. Pruned while
# walking the engine's plugin tree, which is otherwise slow to enumerate.
PRUNED_PLUGIN_SUBDIRECTORIES = {
    "binaries", "config", "content", "deriveddatacache", "docs", "extras", "intermediate",
    "resources", "saved", "shaders", "source",
}

ENGINE_PLUGIN_ROOTS = ("Plugins", "Platforms", "Restricted")

# One brace-initializer row of a C++ requirements table: the module name, then its required
# plugins, then the modules it depends on. String literals may or may not be wrapped in TEXT().
CPP_TABLE_ROW_PATTERN = re.compile(
    r'^\s*\{\s*(?:TEXT\(\s*)?"(?P<Name>[^"]+)"\s*\)?\s*,'
    r'\s*\{(?P<Required>[^{}]*)\}\s*,'
    r'\s*\{(?P<DependsOn>[^{}]*)\}'
)
CPP_STRING_LITERAL_PATTERN = re.compile(r'"([^"]*)"')
# The start of a row: an opening brace followed by the module name literal.
CPP_TABLE_ROW_START_PATTERN = re.compile(r'^\s*\{\s*(?:TEXT\(\s*)?"')
# A conditional preprocessor directive on a line of its own.
CPP_CONDITIONAL_DIRECTIVE_PATTERN = re.compile(r'^\s*#\s*(?:if|ifdef|ifndef|elif|else|endif)\b')

DEFINE_PATTERN = re.compile(r"^\s*#define\s+(?P<Name>[A-Za-z_][A-Za-z0-9_]*)(?:\s+(?P<Value>.*?))?\s*$")


class CheckInputError(Exception):
    """An input the check needs is missing or unreadable. Reported as undeterminable."""


# --- PE import table -----------------------------------------------------------------------


def parse_pe_import_names(data):
    """Return the names of the DLLs in a PE image's regular import directory.

    A minimal reader used when pefile is not installed. Handles PE32 and PE32+ images and
    raises ValueError on anything it cannot follow, so a malformed file is never mistaken for
    one that imports nothing.
    """
    if len(data) < 0x40 or data[:2] != b"MZ":
        raise ValueError("not a PE image (missing MZ header)")
    pe_offset = struct.unpack_from("<I", data, 0x3C)[0]
    if data[pe_offset:pe_offset + 4] != b"PE\0\0":
        raise ValueError("not a PE image (missing PE signature)")

    coff_offset = pe_offset + 4
    section_count = struct.unpack_from("<H", data, coff_offset + 2)[0]
    optional_header_size = struct.unpack_from("<H", data, coff_offset + 16)[0]
    optional_header_offset = coff_offset + 20
    magic = struct.unpack_from("<H", data, optional_header_offset)[0]
    if magic == 0x20B:
        data_directory_offset = optional_header_offset + 112
    elif magic == 0x10B:
        data_directory_offset = optional_header_offset + 96
    else:
        raise ValueError(f"unknown optional header magic 0x{magic:X}")

    directory_count = struct.unpack_from("<I", data, data_directory_offset - 4)[0]
    if directory_count < 2:
        return []
    import_rva = struct.unpack_from("<I", data, data_directory_offset + 8)[0]
    if import_rva == 0:
        return []

    sections = []
    section_table_offset = optional_header_offset + optional_header_size
    for section_index in range(section_count):
        _, virtual_size, virtual_address, raw_size, raw_pointer = struct.unpack_from(
            "<8sIIII", data, section_table_offset + section_index * 40
        )
        sections.append((virtual_address, max(virtual_size, raw_size), raw_pointer))

    def rva_to_offset(rva):
        for virtual_address, extent, raw_pointer in sections:
            if virtual_address <= rva < virtual_address + extent:
                return raw_pointer + (rva - virtual_address)
        raise ValueError(f"RVA 0x{rva:X} is outside every section")

    names = []
    descriptor_offset = rva_to_offset(import_rva)
    while True:
        descriptor = struct.unpack_from("<IIIII", data, descriptor_offset)
        if descriptor == (0, 0, 0, 0, 0):
            break
        name_offset = rva_to_offset(descriptor[3])
        name_end = data.index(b"\0", name_offset)
        names.append(data[name_offset:name_end].decode("ascii"))
        descriptor_offset += 20
    return names


def read_pe_imports(dll_path):
    """Return the DLL names a module DLL imports. Uses pefile when available."""
    try:
        import pefile
    except ImportError:
        pefile = None

    if pefile is None:
        with open(dll_path, "rb") as f:
            return parse_pe_import_names(f.read())

    pe = pefile.PE(dll_path, fast_load=True)
    try:
        pe.parse_data_directories(directories=[pefile.DIRECTORY_ENTRY["IMAGE_DIRECTORY_ENTRY_IMPORT"]])
        return [entry.dll.decode("ascii") for entry in getattr(pe, "DIRECTORY_ENTRY_IMPORT", [])]
    finally:
        pe.close()


# --- plugin descriptor and manifests -------------------------------------------------------


def read_json_file(path):
    with open(path, "r", encoding="utf-8-sig") as f:
        return json.load(f)


def find_uplugin(plugin_root):
    """Return the .uplugin in plugin_root, or in its single-level subfolder (-CreateSubFolder)."""
    if not os.path.isdir(plugin_root):
        raise CheckInputError(f"plugin root is not a directory: {plugin_root}")

    direct = sorted(fnmatch.filter(os.listdir(plugin_root), "*.uplugin"))
    if len(direct) == 1:
        return os.path.join(plugin_root, direct[0]).replace("\\", "/")
    if len(direct) > 1:
        raise CheckInputError(f"more than one .uplugin in {plugin_root}: {direct}")

    nested = []
    for entry in sorted(os.listdir(plugin_root)):
        subdirectory = os.path.join(plugin_root, entry)
        if os.path.isdir(subdirectory):
            nested.extend(
                os.path.join(subdirectory, name)
                for name in fnmatch.filter(os.listdir(subdirectory), "*.uplugin")
            )
    if len(nested) == 1:
        return nested[0].replace("\\", "/")
    if not nested:
        raise CheckInputError(f"no .uplugin found in {plugin_root}")
    raise CheckInputError(f"more than one .uplugin under {plugin_root}: {nested}")


def classify_modules(descriptor):
    """Return (deferred, always_loaded) module name sets from a .uplugin descriptor."""
    deferred = set()
    always_loaded = set()
    for module in descriptor.get("Modules", []) or []:
        name = module.get("Name")
        if not name:
            continue
        if module.get("LoadingPhase", "Default") == DEFERRED_LOADING_PHASE:
            deferred.add(name)
        else:
            always_loaded.add(name)
    return deferred, always_loaded


def declared_required_plugins(descriptor):
    """Return the plugins the .uplugin forces on: `Enabled: true` without `Optional: true`."""
    required = set()
    for reference in descriptor.get("Plugins", []) or []:
        name = reference.get("Name")
        if name and reference.get("Enabled") is True and not reference.get("Optional", False):
            required.add(name)
    return required


def read_module_manifests(binaries_directory):
    """Return [{"Path", "Modules": {module: dll file name}}] for every *.modules manifest."""
    if not os.path.isdir(binaries_directory):
        return []
    manifests = []
    for name in sorted(fnmatch.filter(os.listdir(binaries_directory), "*.modules")):
        path = os.path.join(binaries_directory, name).replace("\\", "/")
        try:
            data = read_json_file(path)
        except (OSError, ValueError) as error:
            raise CheckInputError(f"cannot read module manifest {path}: {error}")
        modules = data.get("Modules")
        if not isinstance(modules, dict):
            raise CheckInputError(f"module manifest has no Modules object: {path}")
        manifests.append({"Path": path, "Modules": dict(modules)})
    return manifests


# --- attribution index ---------------------------------------------------------------------


class DllIndex:
    """Knows where a DLL name lives outside the plugin under check.

    engine_core: lower-case names of DLLs shipped with the engine itself.
    plugin_dlls: lower-case name -> (kind, plugin name) for engine and project plugin DLLs.
    system_directory: the Windows system directory, consulted for OS DLLs not in the known list.
    """

    def __init__(self, engine_core=None, plugin_dlls=None, system_directory=None):
        self.engine_core = set(engine_core or ())
        self.plugin_dlls = dict(plugin_dlls or {})
        self.system_directory = system_directory

    def lookup(self, dll_name):
        """Return (kind, owner) for a DLL name, or None when it cannot be attributed."""
        lower = dll_name.lower()
        if lower in KNOWN_OS_DLLS or lower.startswith(KNOWN_OS_DLL_PREFIXES):
            return KIND_OS, lower
        if lower in self.engine_core:
            return KIND_ENGINE_CORE, lower
        if lower in self.plugin_dlls:
            return self.plugin_dlls[lower]
        if self.system_directory and os.path.isfile(os.path.join(self.system_directory, lower)):
            return KIND_OS, lower
        return None


def iter_plugin_descriptors(root):
    """Yield every .uplugin path under root, skipping directories that cannot hold one."""
    for current, directories, files in os.walk(root):
        directories[:] = [d for d in directories if d.lower() not in PRUNED_PLUGIN_SUBDIRECTORIES]
        for name in files:
            if name.lower().endswith(".uplugin"):
                yield os.path.join(current, name)


def collect_plugin_dlls(plugin_directory):
    """Return lower-case names of every DLL under a plugin's Binaries folder."""
    names = set()
    binaries = os.path.join(plugin_directory, "Binaries")
    for current, _, files in os.walk(binaries):
        for name in files:
            if name.lower().endswith(".dll"):
                names.add(name.lower())
    return names


def build_dll_index(engine_directory, project_root=None, own_plugin_directory=None, system_directory=None):
    """Scan the engine and the project for DLLs an imported name can be attributed to."""
    engine_core = set()
    engine_binaries = os.path.join(engine_directory, "Binaries")
    win64 = os.path.join(engine_binaries, "Win64")
    if os.path.isdir(win64):
        engine_core.update(name.lower() for name in os.listdir(win64) if name.lower().endswith(".dll"))
    third_party = os.path.join(engine_binaries, "ThirdParty")
    for current, _, files in os.walk(third_party):
        engine_core.update(name.lower() for name in files if name.lower().endswith(".dll"))

    own_directory = os.path.normcase(os.path.abspath(own_plugin_directory)) if own_plugin_directory else None
    plugin_dlls = {}

    def add_plugins(root, kind):
        for descriptor_path in iter_plugin_descriptors(root):
            plugin_directory = os.path.dirname(descriptor_path)
            if own_directory and os.path.normcase(os.path.abspath(plugin_directory)) == own_directory:
                continue
            plugin_name = os.path.splitext(os.path.basename(descriptor_path))[0]
            for dll_name in collect_plugin_dlls(plugin_directory):
                plugin_dlls.setdefault(dll_name, (kind, plugin_name))

    for relative in ENGINE_PLUGIN_ROOTS:
        root = os.path.join(engine_directory, relative)
        if os.path.isdir(root):
            add_plugins(root, KIND_ENGINE_PLUGIN)

    if project_root:
        project_plugins = os.path.join(project_root, "Plugins")
        if os.path.isdir(project_plugins):
            add_plugins(project_plugins, KIND_PROJECT_PLUGIN)

    return DllIndex(engine_core=engine_core, plugin_dlls=plugin_dlls, system_directory=system_directory)


def default_system_directory():
    system_root = os.environ.get("SystemRoot") or os.environ.get("windir")
    if not system_root:
        return None
    path = os.path.join(system_root, "System32")
    return path if os.path.isdir(path) else None


# --- requirements --------------------------------------------------------------------------


def parse_requirements_json(data):
    """Return {module: {"RequiredPlugins": set, "DependsOnModules": list}} from a JSON value."""
    rows = {}
    if isinstance(data, dict) and isinstance(data.get("Modules"), dict):
        for name, row in data["Modules"].items():
            if not isinstance(row, dict):
                raise CheckInputError(f"requirements row for {name} is not an object")
            rows[name] = {
                "RequiredPlugins": set(row.get("RequiredPlugins") or []),
                "DependsOnModules": list(row.get("DependsOnModules") or []),
            }
        return rows
    if isinstance(data, dict) and isinstance(data.get("Integrations"), list):
        for row in data["Integrations"]:
            name = row.get("Name") if isinstance(row, dict) else None
            if not name:
                raise CheckInputError("requirements row without a Name")
            if name in rows:
                raise CheckInputError(f"requirements list {name} twice")
            rows[name] = {
                "RequiredPlugins": set(row.get("RequiredPlugins") or []),
                "DependsOnModules": list(row.get("DependsOn") or row.get("DependsOnModules") or []),
            }
        return rows
    raise CheckInputError('requirements JSON needs a "Modules" object or an "Integrations" list')


def join_cpp_table_rows(text):
    """Yield the table's rows one per logical line.

    A row that opens more braces than it closes continues on the following lines until they
    balance. Conditional directive lines inside such a row are dropped, so a list with an #if in
    it (a plugin that exists in one engine version only) reads as the union of its arms. That is
    enough for this check as long as a plugin named in one arm only does not exist in the other
    engine version, since a DLL built there cannot import from a plugin the engine lacks.
    """
    pending = None
    depth = 0
    for line in text.splitlines():
        stripped = line.lstrip()
        if stripped.startswith("//"):
            continue
        if pending is None:
            if not CPP_TABLE_ROW_START_PATTERN.match(line):
                yield line
                continue
            pending = line
        elif CPP_CONDITIONAL_DIRECTIVE_PATTERN.match(line):
            continue
        else:
            pending += " " + stripped
            line = stripped
        depth += line.count("{") - line.count("}")
        if depth <= 0:
            yield pending
            pending = None
            depth = 0
    if pending is not None:
        yield pending


def parse_requirements_cpp(text):
    """Return the same shape as parse_requirements_json from a C++ brace-initializer table."""
    rows = {}
    for line in join_cpp_table_rows(text):
        match = CPP_TABLE_ROW_PATTERN.match(line)
        if not match:
            continue
        name = match.group("Name")
        if name in rows:
            raise CheckInputError(f"requirements table lists {name} twice")
        rows[name] = {
            "RequiredPlugins": set(CPP_STRING_LITERAL_PATTERN.findall(match.group("Required"))),
            "DependsOnModules": CPP_STRING_LITERAL_PATTERN.findall(match.group("DependsOn")),
        }
    if not rows:
        # Zero rows means the reader did not recognise the table, not that the table is empty.
        raise CheckInputError("no table rows recognised in the C++ requirements source")
    return rows


def load_requirements(path):
    if not os.path.isfile(path):
        raise CheckInputError(f"requirements file not found: {path}")
    try:
        if path.lower().endswith(".json"):
            return parse_requirements_json(read_json_file(path))
        with open(path, "r", encoding="utf-8-sig") as f:
            return parse_requirements_cpp(f.read())
    except (OSError, ValueError) as error:
        raise CheckInputError(f"cannot read requirements {path}: {error}")


# Project-relative location read without an option. Outside every plugin folder, so it is never packaged.
CONVENTIONAL_EXTRA_REQUIREMENTS = ("Config", "UnrealPluginRelease", "ExtraImportRequirements.json")


def merge_requirements(base, extras):
    """Merge requirement tables into one. extras is a list of (path, rows).

    A module that two tables both list is an error: the check cannot know which row is meant, and
    picking one silently could hide a missing RequiredPlugins entry.
    """
    merged = dict(base)
    owners = {name: "--requirements" for name in base}
    for path, rows in extras:
        for name, row in rows.items():
            if name in merged:
                raise CheckInputError(
                    f"requirements for {name} are given twice: by {owners[name]} and by {path}"
                )
            merged[name] = row
            owners[name] = path
    return merged


def find_conventional_extra_requirements(project_root):
    """Return the conventional extra requirements file of a project, or None when it has none."""
    if not project_root:
        return None
    path = os.path.join(project_root, *CONVENTIONAL_EXTRA_REQUIREMENTS)
    return path if os.path.isfile(path) else None


def collect_extra_requirements_paths(explicit_paths, project_root):
    """Return (paths to read, conventional file that was added or None).

    The conventional file is appended unless an explicit path already names the same file, so
    naming it both ways reads it once instead of failing as a duplicated module.
    """
    paths = list(explicit_paths or [])
    conventional = find_conventional_extra_requirements(project_root)
    if conventional is None:
        return paths, None
    known = {os.path.normcase(os.path.realpath(path)) for path in paths}
    if os.path.normcase(os.path.realpath(conventional)) in known:
        return paths, None
    paths.append(conventional)
    return paths, conventional


def load_extra_requirements(path):
    """Load one --extra-requirements file. A file without a row is an error, not an empty table."""
    rows = load_requirements(path)
    if not rows:
        raise CheckInputError(f"extra requirements file holds no row: {path}")
    return rows


def resolve_allowances(module, requirements, deferred, always_loaded):
    """Return (allowed plugins, allowed deferred modules, problems) for a deferred module.

    Follows DependsOnModules transitively: the loader only loads a module once everything it
    depends on is loaded, so every plugin required anywhere in that chain is known to be on.
    A dependency on one of the plugin's always-loaded modules needs no row.
    """
    plugins = set()
    modules = set()
    problems = []
    pending = [module]
    visited = set()
    while pending:
        current = pending.pop()
        if current in visited:
            continue
        visited.add(current)
        row = requirements.get(current)
        if row is None:
            if current == module:
                problems.append(f"{module}: no requirements row for this deferred module")
            elif current not in always_loaded:
                problems.append(f"{module}: depends on {current}, which has no requirements row")
            continue
        plugins.update(row["RequiredPlugins"])
        for dependency in row["DependsOnModules"]:
            if dependency in deferred:
                modules.add(dependency)
            pending.append(dependency)
    return plugins, modules, problems


# --- evaluation ----------------------------------------------------------------------------


def check_imports(descriptor, manifests, binaries_directory, dll_index, requirements=None, read_imports=read_pe_imports):
    """Evaluate every module DLL listed in the manifests and return the report dictionary.

    read_imports is injected so tests can supply import lists without real PE files.
    """
    deferred, always_loaded = classify_modules(descriptor)
    safe_plugins = declared_required_plugins(descriptor)
    requirements = requirements or {}

    own_dlls = {}
    for manifest in manifests:
        for module, dll_name in manifest["Modules"].items():
            own_dlls[dll_name.lower()] = module

    report = {
        "DeferredModules": sorted(deferred),
        "AlwaysLoadedModules": sorted(always_loaded),
        "ScannedDlls": 0,
        "ImportsMatched": 0,
        "Unattributed": [],
        "Violations": [],
        "Problems": [],
        "Notes": [],
        "AttributionCounts": {},
    }

    built_modules = set()
    seen_violations = set()
    for manifest in manifests:
        for module, dll_name in sorted(manifest["Modules"].items()):
            built_modules.add(module)
            if module not in deferred and module not in always_loaded:
                report["Problems"].append(f"{manifest['Path']}: {module} is not in the .uplugin")
                continue

            dll_path = os.path.join(binaries_directory, dll_name).replace("\\", "/")
            if not os.path.isfile(dll_path):
                report["Problems"].append(f"{module}: DLL listed in the manifest is missing: {dll_path}")
                continue
            try:
                imports = read_imports(dll_path)
            except Exception as error:
                report["Problems"].append(f"{module}: cannot read the import table of {dll_path}: {error}")
                continue
            report["ScannedDlls"] += 1

            evaluate_module_imports(
                module, dll_name, imports, deferred, always_loaded, safe_plugins, own_dlls,
                dll_index, requirements, report, seen_violations,
            )

    not_built = sorted((deferred | always_loaded) - built_modules)
    if not_built:
        report["Notes"].append(f"modules in the .uplugin without a built DLL (not checked): {', '.join(not_built)}")

    orphan_rows = sorted(set(requirements) - deferred)
    if orphan_rows:
        report["Notes"].append(f"requirements rows for modules that are not deferred: {', '.join(orphan_rows)}")

    if not deferred:
        report["Notes"].append(
            "no deferred modules: checked that every always-loaded module imports nothing that may be disabled"
        )

    return report


def evaluate_module_imports(module, dll_name, imports, deferred, always_loaded, safe_plugins, own_dlls,
                            dll_index, requirements, report, seen_violations):
    """Attribute one module's imports and record its violations into report."""
    is_deferred = module in deferred
    allowed_plugins = None
    allowed_modules = None

    def allowances():
        nonlocal allowed_plugins, allowed_modules
        if allowed_plugins is None:
            allowed_plugins, allowed_modules, problems = resolve_allowances(
                module, requirements, deferred, always_loaded
            )
            for problem in problems:
                if problem not in report["Problems"]:
                    report["Problems"].append(problem)
        return allowed_plugins, allowed_modules

    def add_violation(imported, owner, reason):
        key = (module, owner, reason)
        if key in seen_violations:
            return
        seen_violations.add(key)
        report["Violations"].append({
            "Module": module,
            "Dll": dll_name,
            "Import": imported,
            "Owner": owner,
            "Reason": reason,
        })

    for imported in imports:
        lower = imported.lower()
        if lower in own_dlls:
            target = own_dlls[lower]
            kind = KIND_OWN_DEFERRED if target in deferred else KIND_OWN_ALWAYS
            attribution = (kind, target)
        else:
            attribution = dll_index.lookup(imported)

        if attribution is None:
            report["Unattributed"].append({"Module": module, "Dll": dll_name, "Import": imported})
            continue

        kind, owner = attribution
        report["ImportsMatched"] += 1
        report["AttributionCounts"][kind] = report["AttributionCounts"].get(kind, 0) + 1

        if kind in (KIND_OS, KIND_ENGINE_CORE, KIND_OWN_ALWAYS):
            continue

        if kind == KIND_OWN_DEFERRED:
            if not is_deferred:
                add_violation(imported, owner, "always-loaded module imports a deferred module of this plugin")
                continue
            if module not in requirements:
                # Cannot be judged without the row; resolve_allowances records the problem.
                allowances()
                continue
            _, modules_ok = allowances()
            if owner not in modules_ok:
                add_violation(imported, owner, "deferred module imports a deferred module missing from DependsOnModules")
            continue

        # An engine or project plugin.
        if owner in safe_plugins:
            continue
        if not is_deferred:
            add_violation(imported, owner, "always-loaded module imports a plugin that may be disabled")
            continue
        if module not in requirements:
            # Cannot be judged without the row; resolve_allowances records the problem.
            allowances()
            continue
        plugins_ok, _ = allowances()
        if owner not in plugins_ok:
            add_violation(imported, owner, "deferred module imports a plugin missing from its RequiredPlugins")


def summarize(report):
    """Return (exit code, result label) for a finished report."""
    if report["Violations"]:
        return EXIT_VIOLATIONS, "FAIL (violations)"
    if report["ScannedDlls"] == 0:
        return EXIT_UNDETERMINABLE, "FAIL (undeterminable: no DLL scanned)"
    if report["Unattributed"] or report["Problems"]:
        return EXIT_UNDETERMINABLE, "FAIL (undeterminable)"
    return EXIT_CLEAN, "PASS"


def run_check(plugin_root, engine_directory, project_root=None, requirements_path=None,
              read_imports=read_pe_imports, system_directory=None, extra_requirements_paths=None):
    """Run the whole import check for a plugin folder and return the report."""
    uplugin_path = find_uplugin(plugin_root)
    plugin_directory = os.path.dirname(uplugin_path)
    try:
        descriptor = read_json_file(uplugin_path)
    except (OSError, ValueError) as error:
        raise CheckInputError(f"cannot read {uplugin_path}: {error}")

    binaries_directory = os.path.join(plugin_directory, "Binaries", "Win64")
    manifests = read_module_manifests(binaries_directory)
    requirements = load_requirements(requirements_path) if requirements_path else {}
    if extra_requirements_paths:
        requirements = merge_requirements(
            requirements,
            [(path, load_extra_requirements(path)) for path in extra_requirements_paths],
        )
    dll_index = build_dll_index(
        engine_directory,
        project_root=project_root,
        own_plugin_directory=plugin_directory,
        system_directory=system_directory if system_directory is not None else default_system_directory(),
    )

    report = check_imports(descriptor, manifests, binaries_directory, dll_index, requirements, read_imports)
    report["Plugin"] = os.path.splitext(os.path.basename(uplugin_path))[0]
    report["PluginDirectory"] = plugin_directory.replace("\\", "/")
    report["Manifests"] = [manifest["Path"] for manifest in manifests]
    if not manifests:
        report["Problems"].append(f"no *.modules manifest in {binaries_directory}")
    return report


# --- definitions comparison ----------------------------------------------------------------


def collect_definitions(intermediate_root, pattern):
    """Return {(target, configuration, module): {macro: value}} for macros matching pattern."""
    results = {}
    for current, _, files in os.walk(intermediate_root):
        for name in files:
            if not (name.startswith("Definitions.") and name.endswith(".h")):
                continue
            path = os.path.join(current, name)
            module_directory = os.path.dirname(path)
            configuration_directory = os.path.dirname(module_directory)
            key = (
                os.path.basename(os.path.dirname(configuration_directory)),
                os.path.basename(configuration_directory),
                os.path.basename(module_directory),
            )
            macros = results.setdefault(key, {})
            with open(path, "r", encoding="utf-8", errors="replace") as f:
                for line in f:
                    match = DEFINE_PATTERN.match(line)
                    if match and pattern.search(match.group("Name")):
                        macros[match.group("Name")] = (match.group("Value") or "").strip()
    return results


def compare_definitions(this_root, other_root, pattern_text):
    """Compare matching macro values between two Intermediate trees and return a report."""
    for root in (this_root, other_root):
        if not os.path.isdir(root):
            raise CheckInputError(f"Intermediate directory not found: {root}")
    try:
        pattern = re.compile(pattern_text)
    except re.error as error:
        raise CheckInputError(f"invalid --pattern: {error}")

    this_definitions = collect_definitions(this_root, pattern)
    other_definitions = collect_definitions(other_root, pattern)

    matched = 0
    differences = []
    for key in sorted(set(this_definitions) | set(other_definitions)):
        this_macros = this_definitions.get(key)
        other_macros = other_definitions.get(key)
        label = "/".join(key)
        if this_macros is None or other_macros is None:
            if (this_macros or other_macros):
                side = "this build" if this_macros is None else "the other build"
                differences.append(f"{label}: missing from {side}")
            continue
        for macro in sorted(set(this_macros) | set(other_macros)):
            matched += 1
            this_value = this_macros.get(macro)
            other_value = other_macros.get(macro)
            if this_value != other_value:
                differences.append(f"{label}: {macro} = {this_value!r} here, {other_value!r} in the other build")

    return {
        "ThisRoot": this_root.replace("\\", "/"),
        "OtherRoot": other_root.replace("\\", "/"),
        "Pattern": pattern_text,
        "MacrosCompared": matched,
        "Differences": differences,
    }


def summarize_definitions(report):
    if report["Differences"]:
        return EXIT_VIOLATIONS, "FAIL (definitions differ)"
    if report["MacrosCompared"] == 0:
        # Zero means the pattern or the roots are wrong, not that the builds agree.
        return EXIT_UNDETERMINABLE, "FAIL (undeterminable: no macro matched the pattern)"
    return EXIT_CLEAN, "PASS"


# --- engine / project resolution -----------------------------------------------------------


def normalize_engine_directory(engine_root):
    """Accept either the install root or its Engine folder, and return the Engine folder."""
    candidate = engine_root
    if os.path.isdir(os.path.join(candidate, "Engine")):
        candidate = os.path.join(candidate, "Engine")
    if not os.path.isdir(os.path.join(candidate, "Binaries")):
        raise CheckInputError(f"not an engine directory (no Binaries folder): {engine_root}")
    return candidate.replace("\\", "/")


def resolve_engine_root(engine_root, engine_version, working_directory):
    """Explicit root first, then the version in the global engine cache, then the project cache."""
    if engine_root:
        return engine_root
    if engine_version:
        entry = load_global_cache().get("engine_installations", {}).get(engine_version)
        if entry and entry.get("root"):
            return entry["root"]
        raise CheckInputError(f"engine {engine_version} is not in the engine installations cache")
    project_cache = next(
        (
            os.path.join(working_directory, relative_path)
            for relative_path in PROJECT_CACHE_PATHS
            if os.path.isfile(os.path.join(working_directory, relative_path))
        ),
        "",
    )
    if project_cache:
        try:
            ubt_path = (read_json_file(project_cache).get("ubt_path") or "").replace("\\", "/")
        except (OSError, ValueError):
            ubt_path = ""
        marker = "/Engine/Binaries/"
        if marker in ubt_path:
            return ubt_path.split(marker)[0]
    raise CheckInputError("engine root could not be resolved; pass --engine-root or --engine-version")


def infer_project_root(plugin_root):
    """Return the nearest ancestor holding a .uproject, or None (e.g. a packaged build)."""
    current = os.path.abspath(plugin_root)
    for _ in range(6):
        parent = os.path.dirname(current)
        if parent == current:
            return None
        current = parent
        try:
            entries = os.listdir(current)
        except OSError:
            return None
        if fnmatch.filter(entries, "*.uproject"):
            return current
    return None


def resolve_plugin_root(plugin_root, working_directory):
    if plugin_root:
        return plugin_root
    plugin_cache = find_cache_path(working_directory)
    if os.path.isfile(plugin_cache):
        uplugin_path = (read_json_file(plugin_cache).get("uplugin_path") or "")
        if uplugin_path:
            if not os.path.isabs(uplugin_path):
                uplugin_path = os.path.join(working_directory, uplugin_path)
            return os.path.dirname(uplugin_path)
    raise CheckInputError("plugin root could not be resolved; pass --plugin-root")


def resolve_requirements_path(
    requirements_path: str | None,
    working_directory: str,
) -> tuple[str | None, str | None]:
    """Return (requirements file, where it came from) for the main requirements table.

    --requirements wins. Without it, the table configured for the release build
    (build_options.optional_import_check.requirements of the project settings in the
    working directory) is used, so a manual run judges the same table the build does instead of
    reporting every deferred module as lacking a row. (None, None) when neither names a file.
    """
    if requirements_path:
        explicit_path = (
            requirements_path
            if os.path.isabs(requirements_path)
            else os.path.join(working_directory, requirements_path)
        )
        return explicit_path, None

    plugin_cache = find_cache_path(working_directory)
    if not os.path.isfile(plugin_cache):
        return None, None

    build_options = read_json_file(plugin_cache).get("build_options") or {}
    if not isinstance(build_options, dict):
        raise CheckInputError(f"build_options in {plugin_cache} must be an object")

    check_options = build_options.get("optional_import_check") or {}
    if not isinstance(check_options, dict):
        raise CheckInputError(f"build_options.optional_import_check in {plugin_cache} must be an object")

    configured = str(check_options.get("requirements") or "").strip()
    if not configured:
        return None, None

    configured_path = (configured if os.path.isabs(configured) else os.path.join(working_directory, configured))
    return configured_path, plugin_cache


# --- output --------------------------------------------------------------------------------


def print_import_report(report, label):
    deferred = report["DeferredModules"]
    print(f"{LOG_PREFIX} Plugin: {report.get('Plugin', '?')} ({report.get('PluginDirectory', '?')})")
    print(
        f"{LOG_PREFIX} Modules: {len(report['AlwaysLoadedModules'])} always-loaded, "
        f"{len(deferred)} deferred (LoadingPhase None)"
    )
    for manifest in report.get("Manifests", []):
        print(f"{LOG_PREFIX} Manifest: {manifest}")
    if report.get("RequirementsFromCache"):
        from_cache = report["RequirementsFromCache"]
        print(f"{LOG_PREFIX} Requirements (from {from_cache['Cache']}): {from_cache['Requirements']}")
    if report.get("AutoLoadedRequirements"):
        print(f"{LOG_PREFIX} Auto-loaded extra requirements: {report['AutoLoadedRequirements']}")
    counts = ", ".join(f"{kind}={count}" for kind, count in sorted(report["AttributionCounts"].items()))
    print(
        f"{LOG_PREFIX} Scanned DLLs: {report['ScannedDlls']} | Imports matched: {report['ImportsMatched']} "
        f"| Unattributed: {len(report['Unattributed'])} | Violations: {len(report['Violations'])}"
    )
    if counts:
        print(f"{LOG_PREFIX} Attributed to: {counts}")
    for violation in report["Violations"]:
        print(
            f"{LOG_PREFIX} VIOLATION {violation['Module']} -> {violation['Import']} "
            f"({violation['Owner']}): {violation['Reason']}"
        )
    for entry in report["Unattributed"]:
        print(f"{LOG_PREFIX} UNATTRIBUTED {entry['Module']} -> {entry['Import']}")
    for problem in report["Problems"]:
        print(f"{LOG_PREFIX} PROBLEM {problem}")
    for note in report["Notes"]:
        print(f"{LOG_PREFIX} NOTE {note}")
    print(f"{LOG_PREFIX} Result: {label}")


def print_definitions_report(report, label):
    print(f"{LOG_PREFIX} Definitions: {report['ThisRoot']} vs {report['OtherRoot']} (pattern {report['Pattern']})")
    print(f"{LOG_PREFIX} Macros compared: {report['MacrosCompared']} | Differences: {len(report['Differences'])}")
    for difference in report["Differences"]:
        print(f"{LOG_PREFIX} DIFFERENCE {difference}")
    print(f"{LOG_PREFIX} Definitions result: {label}")


def main():
    parser = argparse.ArgumentParser(description="Check a built UE plugin's DLL imports against optional plugins.")
    parser.add_argument("--plugin-root", default=None,
                        help="Plugin folder (development tree or BuildPlugin package output). "
                        "Default: the uplugin_path of the project settings of unreal-plugin-release "
                        "in the working directory.")
    parser.add_argument("--engine-root", default=None, help="Engine install root or its Engine folder.")
    parser.add_argument("--engine-version", default=None, help="Resolve the engine root from the engine installations cache.")
    parser.add_argument("--project-root", default=None,
                        help="Project whose Plugins folder may hold imported plugins. Default: nearest ancestor with a .uproject.")
    parser.add_argument("--requirements", default=None,
                        help="Module -> RequiredPlugins / DependsOnModules, as JSON or a C++ table source. "
                        "Default: build_options.optional_import_check.requirements of the project settings "
                        "of unreal-plugin-release in the working directory.")
    parser.add_argument("--extra-requirements", action="append", default=[], metavar="FILE",
                        help="Further requirement rows (JSON or C++ table), merged with --requirements. "
                        "May be repeated. A module listed in two files is an error.")
    parser.add_argument("--json", action="store_true", help="Print the reports as JSON instead of text.")
    parser.add_argument("--compare-definitions", default=None, metavar="OTHER_INTERMEDIATE",
                        help="Compare Definitions.*.h macro values with another build's Intermediate folder.")
    parser.add_argument("--pattern", default=None, help="Regular expression selecting the macros to compare.")
    parser.add_argument("--definitions-root", default=None,
                        help="This build's Intermediate folder. Default: <plugin folder>/Intermediate.")
    parser.add_argument("--definitions-only", action="store_true", help="Skip the import check.")
    args = parser.parse_args()

    if args.compare_definitions and not args.pattern:
        parser.error("--compare-definitions requires --pattern")
    if args.definitions_only and not args.compare_definitions:
        parser.error("--definitions-only requires --compare-definitions")

    working_directory = os.getcwd()
    output = {}
    exit_codes = []
    try:
        plugin_root = resolve_plugin_root(args.plugin_root, working_directory)

        if not args.definitions_only:
            engine_directory = normalize_engine_directory(
                resolve_engine_root(args.engine_root, args.engine_version, working_directory)
            )
            project_root = args.project_root or infer_project_root(plugin_root)
            requirements_path, requirements_from = resolve_requirements_path(args.requirements, working_directory)
            extra_paths = [
                path if os.path.isabs(path) else os.path.join(working_directory, path)
                for path in args.extra_requirements
            ]
            extra_paths, auto_loaded = collect_extra_requirements_paths(extra_paths, project_root)
            report = run_check(
                plugin_root, engine_directory, project_root, requirements_path,
                extra_requirements_paths=extra_paths,
            )
            report["AutoLoadedRequirements"] = auto_loaded.replace("\\", "/") if auto_loaded else None
            report["RequirementsFromCache"] = (
                {"Requirements": requirements_path.replace("\\", "/"), "Cache": requirements_from.replace("\\", "/")}
                if requirements_from else None
            )
            report["EngineDirectory"] = engine_directory
            report["ProjectRoot"] = project_root.replace("\\", "/") if project_root else None
            if not project_root:
                report["Notes"].append("no project root: project plugins were not indexed")
            code, label = summarize(report)
            report["Result"] = label
            output["Imports"] = report
            exit_codes.append(code)
            if not args.json:
                print_import_report(report, label)

        if args.compare_definitions:
            this_root = args.definitions_root or os.path.join(os.path.dirname(find_uplugin(plugin_root)), "Intermediate")
            definitions = compare_definitions(this_root, args.compare_definitions, args.pattern)
            code, label = summarize_definitions(definitions)
            definitions["Result"] = label
            output["Definitions"] = definitions
            exit_codes.append(code)
            if not args.json:
                print_definitions_report(definitions, label)
    except CheckInputError as error:
        output["Error"] = str(error)
        exit_codes.append(EXIT_UNDETERMINABLE)
        if not args.json:
            print(f"{LOG_PREFIX} ERROR {error}", file=sys.stderr)
            print(f"{LOG_PREFIX} Result: FAIL (undeterminable)")

    if args.json:
        print(json.dumps(output, indent=2, ensure_ascii=False))

    if EXIT_VIOLATIONS in exit_codes:
        sys.exit(EXIT_VIOLATIONS)
    if EXIT_UNDETERMINABLE in exit_codes:
        sys.exit(EXIT_UNDETERMINABLE)
    sys.exit(EXIT_CLEAN)


if __name__ == "__main__":
    main()
