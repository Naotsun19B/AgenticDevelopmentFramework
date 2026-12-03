"""Unit tests for check_optional_imports.

Run with: python -m unittest discover -s tests (from the pack directory)

Every rule is tested as a pair: the input that must pass next to the smallest change that
must fail. A check that never fails proves nothing, so each "clean" case has its control.
Import lists are injected; no real DLL is read except the synthetic PE images built here.
"""

import json
import os
import struct
import subprocess
import sys
import tempfile
import unittest
from unittest import mock

HERE = os.path.dirname(os.path.abspath(__file__))
SCRIPTS = os.path.abspath(os.path.join(HERE, "..", "scripts"))
sys.path.insert(0, SCRIPTS)

import check_optional_imports as C  # noqa: E402
import plugin_cache  # noqa: E402


def build_pe64(import_names):
    """Return a minimal PE32+ image whose import directory lists import_names.

    Each imported DLL gets a one-entry thunk array importing a symbol by name, because pefile
    drops descriptors that import no symbol; real module DLLs always have one.
    """
    section_rva = 0x1000
    raw_pointer = 0x200

    descriptors_size = (len(import_names) + 1) * 20
    thunks_offset = descriptors_size
    hint_names_offset = thunks_offset + len(import_names) * 16
    hint_names = bytearray()
    hint_name_rvas = []
    for _ in import_names:
        hint_name_rvas.append(section_rva + hint_names_offset + len(hint_names))
        hint_names += b"\0\0Symbol\0\0"
    names_offset = hint_names_offset + len(hint_names)
    names_blob = bytearray()
    name_rvas = []
    for name in import_names:
        name_rvas.append(section_rva + names_offset + len(names_blob))
        names_blob += name.encode("ascii") + b"\0"

    section = bytearray()
    for index, name_rva in enumerate(name_rvas):
        thunk_rva = section_rva + thunks_offset + index * 16
        section += struct.pack("<IIIII", thunk_rva, 0, 0, name_rva, thunk_rva)
    section += b"\0" * 20
    for hint_name_rva in hint_name_rvas:
        section += struct.pack("<QQ", hint_name_rva, 0)
    section += hint_names
    section += names_blob
    section += b"\0" * (-len(section) % 0x200 or 0x200)

    dos = bytearray(0x40)
    dos[0:2] = b"MZ"
    struct.pack_into("<I", dos, 0x3C, 0x40)
    optional_header_size = 112 + 16 * 8
    coff = struct.pack("<HHIIIHH", 0x8664, 1, 0, 0, 0, optional_header_size, 0x2022)
    optional = bytearray(optional_header_size)
    struct.pack_into("<H", optional, 0, 0x20B)
    struct.pack_into("<Q", optional, 24, 0x180000000)
    struct.pack_into("<II", optional, 32, 0x1000, 0x200)
    struct.pack_into("<II", optional, 56, section_rva + ((len(section) + 0xFFF) & ~0xFFF), raw_pointer)
    struct.pack_into("<I", optional, 108, 16)
    struct.pack_into("<II", optional, 112 + 8, section_rva if import_names else 0, descriptors_size)
    section_header = struct.pack(
        "<8sIIIIIIHHI", b".idata", len(section), section_rva, len(section), raw_pointer, 0, 0, 0, 0, 0
    )
    headers = dos + b"PE\0\0" + coff + optional + section_header
    headers += b"\0" * (raw_pointer - len(headers))
    return bytes(headers + section)


class PluginFixture:
    """A plugin folder with a .uplugin, a module manifest and empty DLL files.

    imports maps DLL file name -> the import list returned by the injected reader.
    """

    def __init__(self, root, modules, plugins=None, imports=None, manifest_name="UnrealEditor.modules"):
        self.root = root
        self.binaries = os.path.join(root, "Binaries", "Win64")
        os.makedirs(self.binaries, exist_ok=True)
        descriptor = {"Modules": [], "Plugins": plugins or []}
        manifest = {"BuildId": "1", "Modules": {}}
        for name, phase in modules.items():
            entry = {"Name": name, "Type": "Editor"}
            if phase is not None:
                entry["LoadingPhase"] = phase
            descriptor["Modules"].append(entry)
            dll = f"UnrealEditor-{name}.dll"
            manifest["Modules"][name] = dll
            open(os.path.join(self.binaries, dll), "wb").close()
        with open(os.path.join(root, "Foo.uplugin"), "w", encoding="utf-8") as f:
            json.dump(descriptor, f)
        with open(os.path.join(self.binaries, manifest_name), "w", encoding="utf-8") as f:
            json.dump(manifest, f)
        self.descriptor = descriptor
        self.imports = imports or {}

    def read_imports(self, dll_path):
        return self.imports.get(os.path.basename(dll_path), [])

    def check(self, dll_index, requirements=None):
        manifests = C.read_module_manifests(self.binaries)
        return C.check_imports(self.descriptor, manifests, self.binaries, dll_index, requirements, self.read_imports)


def standard_index():
    return C.DllIndex(
        engine_core={"unrealeditor-core.dll", "unrealeditor-engine.dll"},
        plugin_dlls={
            "unrealeditor-gameplayabilities.dll": (C.KIND_ENGINE_PLUGIN, "GameplayAbilities"),
            "unrealeditor-gameplaytags.dll": (C.KIND_ENGINE_PLUGIN, "GameplayTagsEditor"),
            "unrealeditor-niagara.dll": (C.KIND_ENGINE_PLUGIN, "Niagara"),
            "unrealeditor-otherprojectplugin.dll": (C.KIND_PROJECT_PLUGIN, "OtherProjectPlugin"),
        },
    )


class PeParserTests(unittest.TestCase):
    def test_reads_import_names(self):
        image = build_pe64(["KERNEL32.dll", "UnrealEditor-Core.dll"])
        self.assertEqual(C.parse_pe_import_names(image), ["KERNEL32.dll", "UnrealEditor-Core.dll"])

    def test_no_import_directory(self):
        self.assertEqual(C.parse_pe_import_names(build_pe64([])), [])

    def test_rejects_non_pe(self):
        with self.assertRaises(ValueError):
            C.parse_pe_import_names(b"not a pe image" * 10)

    def test_rejects_missing_pe_signature(self):
        image = bytearray(build_pe64(["KERNEL32.dll"]))
        image[0x40:0x44] = b"XX\0\0"
        with self.assertRaises(ValueError):
            C.parse_pe_import_names(bytes(image))

    def test_read_pe_imports_on_a_file(self):
        with tempfile.TemporaryDirectory() as directory:
            path = os.path.join(directory, "UnrealEditor-Foo.dll")
            with open(path, "wb") as f:
                f.write(build_pe64(["KERNEL32.dll", "UnrealEditor-Engine.dll"]))
            self.assertEqual(
                [name.lower() for name in C.read_pe_imports(path)],
                ["kernel32.dll", "unrealeditor-engine.dll"],
            )

    def test_read_pe_imports_without_pefile_uses_the_builtin_reader(self):
        with tempfile.TemporaryDirectory() as directory:
            path = os.path.join(directory, "UnrealEditor-Foo.dll")
            with open(path, "wb") as f:
                f.write(build_pe64(["KERNEL32.dll", "UnrealEditor-Engine.dll"]))
            # A None entry in sys.modules makes `import pefile` raise ImportError.
            with mock.patch.dict(sys.modules, {"pefile": None}):
                self.assertEqual(C.read_pe_imports(path), ["KERNEL32.dll", "UnrealEditor-Engine.dll"])


class DescriptorTests(unittest.TestCase):
    def test_classify_modules(self):
        deferred, always = C.classify_modules({"Modules": [
            {"Name": "A"},
            {"Name": "B", "LoadingPhase": "PostEngineInit"},
            {"Name": "C", "LoadingPhase": "None"},
        ]})
        self.assertEqual(deferred, {"C"})
        self.assertEqual(always, {"A", "B"})

    def test_declared_required_plugins(self):
        required = C.declared_required_plugins({"Plugins": [
            {"Name": "Required", "Enabled": True},
            {"Name": "Optional", "Enabled": True, "Optional": True},
            {"Name": "Disabled", "Enabled": False, "Optional": True},
        ]})
        self.assertEqual(required, {"Required"})

    def test_find_uplugin_in_create_sub_folder_layout(self):
        with tempfile.TemporaryDirectory() as directory:
            nested = os.path.join(directory, "Foo")
            os.makedirs(nested)
            open(os.path.join(nested, "Foo.uplugin"), "w").close()
            self.assertTrue(C.find_uplugin(directory).endswith("Foo/Foo.uplugin"))

    def test_find_uplugin_missing(self):
        with tempfile.TemporaryDirectory() as directory:
            with self.assertRaises(C.CheckInputError):
                C.find_uplugin(directory)


class AlwaysLoadedModuleTests(unittest.TestCase):
    def test_own_core_os_and_engine_imports_are_not_violations(self):
        with tempfile.TemporaryDirectory() as directory:
            fixture = PluginFixture(
                directory,
                {"FooCore": None, "FooEditor": "PostEngineInit"},
                imports={
                    "UnrealEditor-FooEditor.dll": [
                        "UnrealEditor-FooCore.dll", "KERNEL32.dll", "VCRUNTIME140.dll",
                        "api-ms-win-crt-runtime-l1-1-0.dll", "UnrealEditor-Core.dll",
                    ],
                },
            )
            report = fixture.check(standard_index())
            self.assertEqual(C.summarize(report), (C.EXIT_CLEAN, "PASS"))
            self.assertEqual(report["ScannedDlls"], 2)
            self.assertEqual(report["ImportsMatched"], 5)

    def test_importing_an_optional_plugin_is_a_violation(self):
        # Control for the test above: the same module, plus one import of a plugin DLL.
        with tempfile.TemporaryDirectory() as directory:
            fixture = PluginFixture(
                directory,
                {"FooCore": None, "FooEditor": "PostEngineInit"},
                imports={
                    "UnrealEditor-FooEditor.dll": [
                        "UnrealEditor-FooCore.dll", "KERNEL32.dll", "UnrealEditor-GameplayAbilities.dll",
                    ],
                },
            )
            report = fixture.check(standard_index())
            self.assertEqual(C.summarize(report)[0], C.EXIT_VIOLATIONS)
            self.assertEqual(
                [(v["Module"], v["Owner"]) for v in report["Violations"]],
                [("FooEditor", "GameplayAbilities")],
            )

    def test_enabled_by_default_plugin_is_still_optional(self):
        # The index does not know about EnabledByDefault; only the .uplugin declaration makes a plugin safe.
        with tempfile.TemporaryDirectory() as directory:
            fixture = PluginFixture(
                directory,
                {"FooEditor": None},
                imports={"UnrealEditor-FooEditor.dll": ["UnrealEditor-GameplayTags.dll"]},
            )
            self.assertEqual(C.summarize(fixture.check(standard_index()))[0], C.EXIT_VIOLATIONS)

    def test_plugin_declared_enabled_is_safe(self):
        with tempfile.TemporaryDirectory() as directory:
            fixture = PluginFixture(
                directory,
                {"FooEditor": None},
                plugins=[{"Name": "GameplayAbilities", "Enabled": True}],
                imports={"UnrealEditor-FooEditor.dll": ["UnrealEditor-GameplayAbilities.dll"]},
            )
            self.assertEqual(C.summarize(fixture.check(standard_index()))[0], C.EXIT_CLEAN)

    def test_plugin_declared_optional_is_not_safe(self):
        # Control for the test above.
        with tempfile.TemporaryDirectory() as directory:
            fixture = PluginFixture(
                directory,
                {"FooEditor": None},
                plugins=[{"Name": "GameplayAbilities", "Enabled": True, "Optional": True}],
                imports={"UnrealEditor-FooEditor.dll": ["UnrealEditor-GameplayAbilities.dll"]},
            )
            self.assertEqual(C.summarize(fixture.check(standard_index()))[0], C.EXIT_VIOLATIONS)

    def test_project_plugin_import_is_a_violation(self):
        with tempfile.TemporaryDirectory() as directory:
            fixture = PluginFixture(
                directory,
                {"FooEditor": None},
                imports={"UnrealEditor-FooEditor.dll": ["UnrealEditor-OtherProjectPlugin.dll"]},
            )
            report = fixture.check(standard_index())
            self.assertEqual([v["Owner"] for v in report["Violations"]], ["OtherProjectPlugin"])

    def test_importing_own_deferred_module_is_a_violation(self):
        with tempfile.TemporaryDirectory() as directory:
            fixture = PluginFixture(
                directory,
                {"FooEditor": None, "FooGAS": "None"},
                imports={
                    "UnrealEditor-FooEditor.dll": ["UnrealEditor-FooGAS.dll"],
                    "UnrealEditor-FooGAS.dll": ["UnrealEditor-GameplayAbilities.dll"],
                },
            )
            requirements = {"FooGAS": {"RequiredPlugins": {"GameplayAbilities"}, "DependsOnModules": []}}
            report = fixture.check(standard_index(), requirements)
            self.assertEqual(
                [(v["Module"], v["Owner"]) for v in report["Violations"]],
                [("FooEditor", "FooGAS")],
            )

    def test_plugin_without_deferred_modules_still_checks_and_says_so(self):
        with tempfile.TemporaryDirectory() as directory:
            fixture = PluginFixture(
                directory,
                {"FooEditor": None},
                imports={"UnrealEditor-FooEditor.dll": ["UnrealEditor-Niagara.dll"]},
            )
            report = fixture.check(standard_index())
            self.assertEqual(C.summarize(report)[0], C.EXIT_VIOLATIONS)
            self.assertTrue(any("no deferred modules" in note for note in report["Notes"]))

    def test_violation_reported_once_across_configurations(self):
        with tempfile.TemporaryDirectory() as directory:
            fixture = PluginFixture(
                directory,
                {"FooEditor": None},
                imports={"UnrealEditor-FooEditor.dll": ["UnrealEditor-Niagara.dll"]},
            )
            # A second manifest (another build configuration) naming the same DLL.
            with open(os.path.join(fixture.binaries, "UnrealEditor-Win64-DebugGame.modules"), "w") as f:
                json.dump({"Modules": {"FooEditor": "UnrealEditor-FooEditor.dll"}}, f)
            report = fixture.check(standard_index())
            self.assertEqual(report["ScannedDlls"], 2)
            self.assertEqual(len(report["Violations"]), 1)


class DeferredModuleTests(unittest.TestCase):
    def make(self, directory, imports):
        return PluginFixture(
            directory,
            {"FooCore": None, "FooGAS": "None", "FooGASExtra": "None"},
            imports=imports,
        )

    def test_import_covered_by_required_plugins_passes(self):
        with tempfile.TemporaryDirectory() as directory:
            fixture = self.make(directory, {
                "UnrealEditor-FooGAS.dll": ["UnrealEditor-GameplayAbilities.dll", "UnrealEditor-FooCore.dll"],
            })
            requirements = {"FooGAS": {"RequiredPlugins": {"GameplayAbilities"}, "DependsOnModules": []}}
            self.assertEqual(C.summarize(fixture.check(standard_index(), requirements))[0], C.EXIT_CLEAN)

    def test_import_missing_from_required_plugins_is_a_violation(self):
        # Control for the test above: the row does not list the imported plugin.
        with tempfile.TemporaryDirectory() as directory:
            fixture = self.make(directory, {
                "UnrealEditor-FooGAS.dll": ["UnrealEditor-GameplayAbilities.dll", "UnrealEditor-Niagara.dll"],
            })
            requirements = {"FooGAS": {"RequiredPlugins": {"GameplayAbilities"}, "DependsOnModules": []}}
            report = fixture.check(standard_index(), requirements)
            self.assertEqual([(v["Module"], v["Owner"]) for v in report["Violations"]], [("FooGAS", "Niagara")])

    def test_required_plugins_of_dependencies_count_transitively(self):
        with tempfile.TemporaryDirectory() as directory:
            fixture = PluginFixture(
                directory,
                {"A": "None", "B": "None", "C": "None"},
                imports={"UnrealEditor-A.dll": ["UnrealEditor-Niagara.dll", "UnrealEditor-B.dll"]},
            )
            requirements = {
                "A": {"RequiredPlugins": set(), "DependsOnModules": ["B"]},
                "B": {"RequiredPlugins": set(), "DependsOnModules": ["C"]},
                "C": {"RequiredPlugins": {"Niagara"}, "DependsOnModules": []},
            }
            self.assertEqual(C.summarize(fixture.check(standard_index(), requirements))[0], C.EXIT_CLEAN)

    def test_deferred_import_needs_depends_on(self):
        with tempfile.TemporaryDirectory() as directory:
            fixture = self.make(directory, {
                "UnrealEditor-FooGASExtra.dll": ["UnrealEditor-FooGAS.dll"],
            })
            requirements = {
                "FooGAS": {"RequiredPlugins": set(), "DependsOnModules": []},
                "FooGASExtra": {"RequiredPlugins": set(), "DependsOnModules": []},
            }
            report = fixture.check(standard_index(), requirements)
            self.assertEqual([(v["Module"], v["Owner"]) for v in report["Violations"]], [("FooGASExtra", "FooGAS")])

            # Control: declaring the edge clears it.
            requirements["FooGASExtra"]["DependsOnModules"] = ["FooGAS"]
            self.assertEqual(C.summarize(fixture.check(standard_index(), requirements))[0], C.EXIT_CLEAN)

    def test_missing_row_is_undeterminable_not_clean(self):
        with tempfile.TemporaryDirectory() as directory:
            fixture = self.make(directory, {"UnrealEditor-FooGAS.dll": ["UnrealEditor-GameplayAbilities.dll"]})
            report = fixture.check(standard_index(), {})
            self.assertEqual(C.summarize(report)[0], C.EXIT_UNDETERMINABLE)
            self.assertEqual(report["Violations"], [])
            self.assertTrue(any("no requirements row" in problem for problem in report["Problems"]))

    def test_missing_row_is_fine_when_nothing_needs_justifying(self):
        with tempfile.TemporaryDirectory() as directory:
            fixture = self.make(directory, {"UnrealEditor-FooGAS.dll": ["UnrealEditor-Core.dll", "KERNEL32.dll"]})
            self.assertEqual(C.summarize(fixture.check(standard_index(), {}))[0], C.EXIT_CLEAN)

    def test_dependency_without_row_is_undeterminable(self):
        with tempfile.TemporaryDirectory() as directory:
            fixture = self.make(directory, {"UnrealEditor-FooGAS.dll": ["UnrealEditor-GameplayAbilities.dll"]})
            requirements = {"FooGAS": {"RequiredPlugins": {"GameplayAbilities"}, "DependsOnModules": ["Unknown"]}}
            report = fixture.check(standard_index(), requirements)
            self.assertEqual(C.summarize(report)[0], C.EXIT_UNDETERMINABLE)

    def test_dependency_on_own_always_loaded_module_needs_no_row(self):
        with tempfile.TemporaryDirectory() as directory:
            fixture = self.make(directory, {"UnrealEditor-FooGAS.dll": ["UnrealEditor-GameplayAbilities.dll"]})
            requirements = {"FooGAS": {"RequiredPlugins": {"GameplayAbilities"}, "DependsOnModules": ["FooCore"]}}
            self.assertEqual(C.summarize(fixture.check(standard_index(), requirements))[0], C.EXIT_CLEAN)


class FailClosedTests(unittest.TestCase):
    def test_unattributed_import_is_undeterminable(self):
        with tempfile.TemporaryDirectory() as directory:
            fixture = PluginFixture(
                directory,
                {"FooEditor": None},
                imports={"UnrealEditor-FooEditor.dll": ["KERNEL32.dll", "UnrealEditor-Mystery.dll"]},
            )
            report = fixture.check(standard_index())
            self.assertEqual(C.summarize(report)[0], C.EXIT_UNDETERMINABLE)
            self.assertEqual([entry["Import"] for entry in report["Unattributed"]], ["UnrealEditor-Mystery.dll"])

    def test_zero_scanned_is_a_failure(self):
        with tempfile.TemporaryDirectory() as directory:
            fixture = PluginFixture(directory, {})
            report = fixture.check(standard_index())
            self.assertEqual(report["ScannedDlls"], 0)
            self.assertEqual(C.summarize(report)[0], C.EXIT_UNDETERMINABLE)

    def test_no_manifest_is_a_failure(self):
        with tempfile.TemporaryDirectory() as directory:
            report = C.check_imports({"Modules": [{"Name": "Foo"}]}, [], directory, standard_index())
            self.assertEqual(C.summarize(report)[0], C.EXIT_UNDETERMINABLE)

    def test_missing_dll_is_a_problem(self):
        with tempfile.TemporaryDirectory() as directory:
            fixture = PluginFixture(directory, {"FooEditor": None, "FooOther": None})
            os.remove(os.path.join(fixture.binaries, "UnrealEditor-FooOther.dll"))
            report = fixture.check(standard_index())
            self.assertEqual(report["ScannedDlls"], 1)
            self.assertEqual(C.summarize(report)[0], C.EXIT_UNDETERMINABLE)

    def test_unreadable_import_table_is_a_problem(self):
        with tempfile.TemporaryDirectory() as directory:
            fixture = PluginFixture(directory, {"FooEditor": None})
            manifests = C.read_module_manifests(fixture.binaries)

            def broken(_):
                raise ValueError("truncated")

            report = C.check_imports(fixture.descriptor, manifests, fixture.binaries, standard_index(), None, broken)
            self.assertEqual(report["ScannedDlls"], 0)
            self.assertEqual(C.summarize(report)[0], C.EXIT_UNDETERMINABLE)

    def test_manifest_module_not_in_uplugin_is_a_problem(self):
        with tempfile.TemporaryDirectory() as directory:
            fixture = PluginFixture(directory, {"FooEditor": None})
            fixture.descriptor["Modules"] = []
            report = fixture.check(standard_index())
            self.assertEqual(C.summarize(report)[0], C.EXIT_UNDETERMINABLE)


class RequirementsParsingTests(unittest.TestCase):
    CPP_TABLE = "\n".join([
        "//   { ModuleName, RequiredPlugins, DependsOnModules, OriginalPhase, bDeferred, CommandMatchers }",
        "static const TArray<FString> FooExtraCommandMatchers = {",
        '\tTEXT("Foo.Extra.Command"),',
        "};",
        "static const FEntry Entries[] = {",
        '\t{ TEXT("FooGAS"), { TEXT("GameplayAbilities") }, {}, ELoadingPhase::Default, true, { TEXT("Foo.GAS.") } },',
        '\t{ TEXT("FooExtra"), { TEXT("Fracture"), TEXT("PlanarCut") }, { TEXT("FooGAS") }, '
        'ELoadingPhase::PostEngineInit, true, FooExtraCommandMatchers },',
        '\t{ "FooPlain", { "Niagara" }, {}, 0, true, {} },',
        "};",
    ])

    def test_cpp_table_rows(self):
        rows = C.parse_requirements_cpp(self.CPP_TABLE)
        self.assertEqual(sorted(rows), ["FooExtra", "FooGAS", "FooPlain"])
        self.assertEqual(rows["FooGAS"]["RequiredPlugins"], {"GameplayAbilities"})
        self.assertEqual(rows["FooGAS"]["DependsOnModules"], [])
        self.assertEqual(rows["FooExtra"]["RequiredPlugins"], {"Fracture", "PlanarCut"})
        self.assertEqual(rows["FooExtra"]["DependsOnModules"], ["FooGAS"])
        self.assertEqual(rows["FooPlain"]["RequiredPlugins"], {"Niagara"})

    def test_cpp_table_row_split_by_engine_version_reads_as_union(self):
        table = "\n".join([
            "static const FEntry Entries[] = {",
            '\t{ TEXT("FooRig"), { TEXT("ControlRig"),',
            "#if UE_5_08_OR_LATER",
            '\t\tTEXT("ControlRigDynamics"),',
            "#else",
            '\t\tTEXT("ControlRigLegacy"),',
            "#endif",
            '\t\tTEXT("PhysicsControl") }, { TEXT("FooGAS") }, ELoadingPhase::PostEngineInit, true, { TEXT("Foo.Rig.") } },',
            '\t{ TEXT("FooGAS"), { TEXT("GameplayAbilities") }, {}, ELoadingPhase::Default, true, {} },',
            "};",
        ])
        rows = C.parse_requirements_cpp(table)
        self.assertEqual(sorted(rows), ["FooGAS", "FooRig"])
        self.assertEqual(
            rows["FooRig"]["RequiredPlugins"],
            {"ControlRig", "ControlRigDynamics", "ControlRigLegacy", "PhysicsControl"},
        )
        self.assertEqual(rows["FooRig"]["DependsOnModules"], ["FooGAS"])
        self.assertEqual(rows["FooGAS"]["RequiredPlugins"], {"GameplayAbilities"})

    def test_cpp_table_without_rows_is_an_error(self):
        with self.assertRaises(C.CheckInputError):
            C.parse_requirements_cpp("int Unrelated = 0;\n")

    def test_cpp_table_duplicate_row_is_an_error(self):
        row = '\t{ TEXT("FooGAS"), { TEXT("GameplayAbilities") }, {}, ELoadingPhase::Default, true, {} },'
        with self.assertRaises(C.CheckInputError):
            C.parse_requirements_cpp(row + "\n" + row)

    def test_json_modules_shape(self):
        rows = C.parse_requirements_json(
            {"Modules": {"FooGAS": {"RequiredPlugins": ["GameplayAbilities"], "DependsOnModules": ["FooCore"]}}}
        )
        self.assertEqual(rows["FooGAS"], {"RequiredPlugins": {"GameplayAbilities"}, "DependsOnModules": ["FooCore"]})

    def test_json_integrations_shape(self):
        rows = C.parse_requirements_json(
            {"Integrations": [{"Name": "FooGAS", "RequiredPlugins": ["GameplayAbilities"], "DependsOn": ["B"]}]}
        )
        self.assertEqual(rows["FooGAS"], {"RequiredPlugins": {"GameplayAbilities"}, "DependsOnModules": ["B"]})

    def test_json_unknown_shape_is_an_error(self):
        with self.assertRaises(C.CheckInputError):
            C.parse_requirements_json({"Rows": []})

    def test_load_requirements_dispatches_on_extension(self):
        with tempfile.TemporaryDirectory() as directory:
            json_path = os.path.join(directory, "table.json")
            with open(json_path, "w") as f:
                json.dump({"Modules": {"A": {"RequiredPlugins": ["P"]}}}, f)
            cpp_path = os.path.join(directory, "Table.cpp")
            with open(cpp_path, "w") as f:
                f.write(self.CPP_TABLE)
            self.assertEqual(C.load_requirements(json_path)["A"]["RequiredPlugins"], {"P"})
            self.assertIn("FooExtra", C.load_requirements(cpp_path))


class ExtraRequirementsTests(unittest.TestCase):
    """--extra-requirements: rows kept out of the main table, merged in before the check."""

    def write_json(self, directory, name, modules):
        path = os.path.join(directory, name)
        with open(path, "w", encoding="utf-8") as f:
            json.dump({"Reason": "kept out of the main table", "Modules": modules}, f)
        return path

    def make(self, directory, imports):
        return PluginFixture(directory, {"FooCore": None, "FooGAS": "None", "FooProbe": "None"}, imports=imports)

    def run_with(self, fixture, directory, main_path, extra_paths):
        engine = os.path.join(directory, "Engine")
        os.makedirs(os.path.join(engine, "Binaries", "Win64"), exist_ok=True)
        return C.run_check(
            fixture.root, engine, requirements_path=main_path, read_imports=fixture.read_imports,
            system_directory="", extra_requirements_paths=extra_paths,
        )

    def merged(self, main, extra):
        return C.merge_requirements(C.load_requirements(main), [(extra, C.load_extra_requirements(extra))])

    def test_extra_row_removes_the_missing_row_problem(self):
        with tempfile.TemporaryDirectory() as directory:
            plugin = os.path.join(directory, "Plugin")
            fixture = self.make(plugin, {"UnrealEditor-FooProbe.dll": ["UnrealEditor-FooGAS.dll"]})
            main = self.write_json(directory, "main.json", {
                "FooGAS": {"RequiredPlugins": ["GameplayAbilities"]},
            })
            extra = self.write_json(directory, "extra.json", {
                "FooProbe": {"RequiredPlugins": [], "DependsOnModules": ["FooGAS"]},
            })

            # Control: without the extra file the deferred module has no row.
            report = self.run_with(fixture, directory, main, None)
            self.assertIn("FooProbe: no requirements row for this deferred module", report["Problems"])
            self.assertEqual(C.summarize(report)[0], C.EXIT_UNDETERMINABLE)

            report = self.run_with(fixture, directory, main, [extra])
            self.assertEqual(report["Problems"], [])
            self.assertEqual(C.summarize(report), (C.EXIT_CLEAN, "PASS"))

    def test_extra_row_only_allows_what_it_lists(self):
        with tempfile.TemporaryDirectory() as directory:
            plugin = os.path.join(directory, "Plugin")
            fixture = self.make(plugin, {"UnrealEditor-FooProbe.dll": ["UnrealEditor-Niagara.dll"]})
            main = self.write_json(directory, "main.json", {"FooGAS": {"RequiredPlugins": ["Niagara"]}})
            extra = self.write_json(directory, "extra.json", {"FooProbe": {"RequiredPlugins": ["GameplayAbilities"]}})
            index = C.DllIndex(plugin_dlls={"unrealeditor-niagara.dll": (C.KIND_ENGINE_PLUGIN, "Niagara")})

            # The main table's Niagara does not carry over to the extra row's module.
            report = fixture.check(index, self.merged(main, extra))
            self.assertEqual([(v["Module"], v["Owner"]) for v in report["Violations"]], [("FooProbe", "Niagara")])

            # Control: listing the plugin in the extra row makes the same import pass.
            extra = self.write_json(directory, "extra.json", {"FooProbe": {"RequiredPlugins": ["Niagara"]}})
            self.assertEqual(fixture.check(index, self.merged(main, extra))["Violations"], [])

    def test_extra_row_dependency_resolves_across_files(self):
        with tempfile.TemporaryDirectory() as directory:
            plugin = os.path.join(directory, "Plugin")
            fixture = self.make(plugin, {
                "UnrealEditor-FooProbe.dll": ["UnrealEditor-Niagara.dll", "UnrealEditor-FooGAS.dll"],
            })
            main = self.write_json(directory, "main.json", {"FooGAS": {"RequiredPlugins": ["Niagara"]}})
            extra = self.write_json(directory, "extra.json", {
                "FooProbe": {"RequiredPlugins": [], "DependsOnModules": ["FooGAS"]},
            })
            index = C.DllIndex(plugin_dlls={"unrealeditor-niagara.dll": (C.KIND_ENGINE_PLUGIN, "Niagara")})
            self.assertEqual(fixture.check(index, self.merged(main, extra))["Violations"], [])

    def test_module_in_both_files_is_an_error(self):
        with tempfile.TemporaryDirectory() as directory:
            plugin = os.path.join(directory, "Plugin")
            fixture = self.make(plugin, {})
            main = self.write_json(directory, "main.json", {"FooGAS": {"RequiredPlugins": []}})
            same = self.write_json(directory, "same.json", {"FooGAS": {"RequiredPlugins": []}})
            with self.assertRaises(C.CheckInputError) as raised:
                self.run_with(fixture, directory, main, [same])
            self.assertIn("FooGAS", str(raised.exception))

            # Two extra files naming the same module are refused as well.
            other = self.write_json(directory, "other.json", {"FooProbe": {"RequiredPlugins": []}})
            another = self.write_json(directory, "another.json", {"FooProbe": {"RequiredPlugins": []}})
            with self.assertRaises(C.CheckInputError):
                self.run_with(fixture, directory, main, [other, another])

    def test_missing_unreadable_or_empty_extra_file_is_an_error(self):
        with tempfile.TemporaryDirectory() as directory:
            plugin = os.path.join(directory, "Plugin")
            fixture = self.make(plugin, {})
            main = self.write_json(directory, "main.json", {"FooGAS": {"RequiredPlugins": []}})
            broken = os.path.join(directory, "broken.json")
            with open(broken, "w") as f:
                f.write("{not json")
            empty = self.write_json(directory, "empty.json", {})
            for path in (os.path.join(directory, "Nope.json"), broken, empty):
                with self.assertRaises(C.CheckInputError, msg=path):
                    self.run_with(fixture, directory, main, [path])

    def test_cli_exits_undeterminable_for_a_missing_extra_file(self):
        with tempfile.TemporaryDirectory() as directory:
            engine = os.path.join(directory, "Engine")
            os.makedirs(os.path.join(engine, "Binaries", "Win64"))
            plugin = os.path.join(directory, "Plugin")
            PluginFixture(plugin, {"FooCore": None})
            completed = subprocess.run(
                [sys.executable, os.path.join(SCRIPTS, "check_optional_imports.py"),
                 "--plugin-root", plugin, "--engine-root", engine,
                 "--extra-requirements", os.path.join(directory, "Nope.json")],
                capture_output=True, text=True, cwd=directory,
            )
            self.assertEqual(completed.returncode, C.EXIT_UNDETERMINABLE)
            self.assertIn("requirements file not found", completed.stderr)

    def test_build_plugin_passes_extra_requirements_through(self):
        import build_plugin
        command = build_plugin.build_import_check_command(
            "/out", "/engine", "/project", {"extra_requirements": ["Tools/Extra.json", "/abs/Other.json"]}
        )
        values = [command[i + 1] for i, token in enumerate(command) if token == "--extra-requirements"]
        self.assertEqual(values, ["/project/Tools/Extra.json", "/abs/Other.json"])
        self.assertNotIn(
            "--extra-requirements", build_plugin.build_import_check_command("/out", "/engine", "/project", {})
        )


class ConventionalExtraRequirementsTests(unittest.TestCase):
    """The project's conventional file is read with no option, and only when it exists."""

    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.directory = self.temp.name
        self.engine = os.path.join(self.directory, "Engine")
        os.makedirs(os.path.join(self.engine, "Binaries", "Win64"))
        self.project = os.path.join(self.directory, "Project")
        os.makedirs(self.project)
        open(os.path.join(self.project, "Foo.uproject"), "w").close()
        self.plugin = os.path.join(self.project, "Plugins", "Plugin")
        self.write_dlls(PluginFixture(self.plugin, {"FooCore": None, "FooGAS": "None", "FooProbe": "None"}))
        self.conventional = os.path.join(self.project, *C.CONVENTIONAL_EXTRA_REQUIREMENTS)

    def write_dlls(self, fixture):
        imports = {"FooCore": [], "FooGAS": [], "FooProbe": ["UnrealEditor-FooGAS.dll"]}
        for name, names in imports.items():
            with open(os.path.join(fixture.binaries, f"UnrealEditor-{name}.dll"), "wb") as f:
                f.write(build_pe64(["KERNEL32.dll"] + names))

    def write_row(self, path):
        os.makedirs(os.path.dirname(path), exist_ok=True)
        with open(path, "w", encoding="utf-8") as f:
            json.dump({"Modules": {"FooGAS": {"RequiredPlugins": []}, "FooProbe": {"RequiredPlugins": [], "DependsOnModules": ["FooGAS"]}}}, f)

    def run_cli(self, *extra):
        return subprocess.run(
            [sys.executable, os.path.join(SCRIPTS, "check_optional_imports.py"),
             "--plugin-root", self.plugin, "--engine-root", self.engine, *extra],
            capture_output=True, text=True, cwd=self.directory,
        )

    def test_conventional_file_is_read_and_named_in_the_output(self):
        # Control: no file, so the deferred module has no row.
        before = self.run_cli()
        self.assertEqual(before.returncode, C.EXIT_UNDETERMINABLE)
        self.assertIn("no requirements row for this deferred module", before.stdout)
        self.assertNotIn("Auto-loaded", before.stdout)

        self.write_row(self.conventional)
        after = self.run_cli()
        self.assertNotIn("no requirements row", after.stdout)
        self.assertIn("Auto-loaded extra requirements:", after.stdout)
        self.assertIn("ExtraImportRequirements.json", after.stdout)

    def test_same_file_named_explicitly_is_read_once(self):
        self.write_row(self.conventional)
        completed = self.run_cli("--extra-requirements", self.conventional)
        self.assertNotIn("given twice", completed.stderr + completed.stdout)
        self.assertNotIn("no requirements row", completed.stdout)
        # Named explicitly, so it is not reported as auto-loaded.
        self.assertNotIn("Auto-loaded", completed.stdout)

    def test_collect_deduplicates_by_real_path(self):
        self.write_row(self.conventional)
        roundabout = os.path.join(self.project, "Config", "..", "Config", "UnrealPluginRelease",
                                  "ExtraImportRequirements.json")
        paths, auto = C.collect_extra_requirements_paths([roundabout], self.project)
        self.assertEqual(paths, [roundabout])
        self.assertIsNone(auto)
        paths, auto = C.collect_extra_requirements_paths([], self.project)
        self.assertEqual(paths, [self.conventional])
        self.assertEqual(auto, self.conventional)
        self.assertEqual(C.collect_extra_requirements_paths(None, None), ([], None))

    def test_another_explicit_file_for_the_same_module_still_conflicts(self):
        self.write_row(self.conventional)
        other = os.path.join(self.directory, "other.json")
        self.write_row(other)
        completed = self.run_cli("--extra-requirements", other)
        self.assertEqual(completed.returncode, C.EXIT_UNDETERMINABLE)
        self.assertIn("given twice", completed.stderr)

    def test_build_plugin_path_reads_the_conventional_file(self):
        import build_plugin
        package = os.path.join(self.directory, "Package")
        self.write_dlls(PluginFixture(package, {"FooCore": None, "FooGAS": "None", "FooProbe": "None"}))
        # Control: without the file the package check cannot judge the deferred module.
        self.assertEqual(
            build_plugin.run_optional_import_check(package, self.engine, self.project, {}),
            build_plugin.EXIT_IMPORT_UNDETERMINABLE,
        )
        self.write_row(self.conventional)
        self.assertEqual(build_plugin.run_optional_import_check(package, self.engine, self.project, {}), 0)


class DllIndexTests(unittest.TestCase):
    def write(self, path, content=b""):
        os.makedirs(os.path.dirname(path), exist_ok=True)
        with open(path, "wb") as f:
            f.write(content)

    def test_build_index_from_engine_and_project(self):
        with tempfile.TemporaryDirectory() as directory:
            engine = os.path.join(directory, "Engine")
            self.write(os.path.join(engine, "Binaries", "Win64", "UnrealEditor-Core.dll"))
            self.write(os.path.join(engine, "Binaries", "ThirdParty", "Foo", "Win64", "foo.dll"))
            gas = os.path.join(engine, "Plugins", "Runtime", "GameplayAbilities")
            self.write(os.path.join(gas, "GameplayAbilities.uplugin"), b"{}")
            self.write(os.path.join(gas, "Binaries", "Win64", "UnrealEditor-GameplayAbilities.dll"))
            # A .uplugin under Content must not be picked up (pruned directory).
            self.write(os.path.join(gas, "Content", "Nested", "Nested.uplugin"), b"{}")
            self.write(os.path.join(gas, "Content", "Nested", "Binaries", "Win64", "UnrealEditor-Nested.dll"))

            project = os.path.join(directory, "Project")
            own = os.path.join(project, "Plugins", "Foo")
            self.write(os.path.join(own, "Foo.uplugin"), b"{}")
            self.write(os.path.join(own, "Binaries", "Win64", "UnrealEditor-FooStale.dll"))
            other = os.path.join(project, "Plugins", "Other")
            self.write(os.path.join(other, "Other.uplugin"), b"{}")
            self.write(os.path.join(other, "Binaries", "Win64", "UnrealEditor-Other.dll"))

            index = C.build_dll_index(engine, project, own)
            self.assertEqual(index.lookup("UnrealEditor-Core.dll"), (C.KIND_ENGINE_CORE, "unrealeditor-core.dll"))
            self.assertEqual(index.lookup("foo.dll")[0], C.KIND_ENGINE_CORE)
            self.assertEqual(
                index.lookup("UnrealEditor-GameplayAbilities.dll"), (C.KIND_ENGINE_PLUGIN, "GameplayAbilities")
            )
            self.assertEqual(index.lookup("UnrealEditor-Other.dll"), (C.KIND_PROJECT_PLUGIN, "Other"))
            self.assertIsNone(index.lookup("UnrealEditor-Nested.dll"))
            # The plugin under check is excluded: a DLL of its own not named by a manifest stays unattributed.
            self.assertIsNone(index.lookup("UnrealEditor-FooStale.dll"))

    def test_system_directory_fallback(self):
        with tempfile.TemporaryDirectory() as directory:
            self.write(os.path.join(directory, "rareos.dll"))
            self.assertEqual(C.DllIndex(system_directory=directory).lookup("RAREOS.dll"), (C.KIND_OS, "rareos.dll"))
            self.assertIsNone(C.DllIndex().lookup("RAREOS.dll"))

    def test_known_os_dlls_without_system_directory(self):
        index = C.DllIndex()
        self.assertEqual(index.lookup("KERNEL32.dll")[0], C.KIND_OS)
        self.assertEqual(index.lookup("api-ms-win-crt-heap-l1-1-0.dll")[0], C.KIND_OS)
        self.assertIsNone(index.lookup("UnrealEditor-Core.dll"))


class RunCheckTests(unittest.TestCase):
    def test_end_to_end_with_injected_imports(self):
        with tempfile.TemporaryDirectory() as directory:
            engine = os.path.join(directory, "Engine")
            os.makedirs(os.path.join(engine, "Binaries", "Win64"))
            open(os.path.join(engine, "Binaries", "Win64", "UnrealEditor-Core.dll"), "wb").close()
            plugin = os.path.join(directory, "Package")
            fixture = PluginFixture(
                plugin,
                {"FooEditor": None},
                imports={"UnrealEditor-FooEditor.dll": ["UnrealEditor-Core.dll", "KERNEL32.dll"]},
            )
            report = C.run_check(plugin, engine, read_imports=fixture.read_imports, system_directory="")
            self.assertEqual(C.summarize(report), (C.EXIT_CLEAN, "PASS"))
            self.assertEqual(report["Plugin"], "Foo")
            self.assertEqual(report["ScannedDlls"], 1)

            # Control: the same package, one more import the engine does not have.
            fixture.imports["UnrealEditor-FooEditor.dll"].append("UnrealEditor-Missing.dll")
            report = C.run_check(plugin, engine, read_imports=fixture.read_imports, system_directory="")
            self.assertEqual(C.summarize(report)[0], C.EXIT_UNDETERMINABLE)

    def test_cli_exit_code_for_missing_plugin_root(self):
        with tempfile.TemporaryDirectory() as directory:
            engine = os.path.join(directory, "Engine")
            os.makedirs(os.path.join(engine, "Binaries"))
            completed = subprocess.run(
                [sys.executable, os.path.join(SCRIPTS, "check_optional_imports.py"),
                 "--plugin-root", os.path.join(directory, "NoSuchPlugin"), "--engine-root", engine],
                capture_output=True, text=True, cwd=directory,
            )
            self.assertEqual(completed.returncode, C.EXIT_UNDETERMINABLE)
            self.assertIn("Result: FAIL (undeterminable)", completed.stdout)


class CompareDefinitionsTests(unittest.TestCase):
    def write_definitions(self, root, module, lines):
        directory = os.path.join(root, "Build", "Win64", "x64", "UnrealEditor", "Development", module)
        os.makedirs(directory, exist_ok=True)
        with open(os.path.join(directory, f"Definitions.{module}.h"), "w") as f:
            f.write("\n".join(lines) + "\n")

    def test_equal_values_pass(self):
        with tempfile.TemporaryDirectory() as this_root, tempfile.TemporaryDirectory() as other_root:
            for root in (this_root, other_root):
                self.write_definitions(root, "FooGAS", ["#define FOO_WITH_GAS 1", "#define UNRELATED 3"])
            report = C.compare_definitions(this_root, other_root, r"^FOO_WITH_")
            self.assertEqual(C.summarize_definitions(report), (C.EXIT_CLEAN, "PASS"))
            self.assertEqual(report["MacrosCompared"], 1)

    def test_different_values_fail(self):
        # Control for the test above.
        with tempfile.TemporaryDirectory() as this_root, tempfile.TemporaryDirectory() as other_root:
            self.write_definitions(this_root, "FooGAS", ["#define FOO_WITH_GAS 1"])
            self.write_definitions(other_root, "FooGAS", ["#define FOO_WITH_GAS 0"])
            report = C.compare_definitions(this_root, other_root, r"^FOO_WITH_")
            self.assertEqual(C.summarize_definitions(report)[0], C.EXIT_VIOLATIONS)
            self.assertEqual(len(report["Differences"]), 1)

    def test_module_missing_on_one_side_fails(self):
        with tempfile.TemporaryDirectory() as this_root, tempfile.TemporaryDirectory() as other_root:
            self.write_definitions(this_root, "FooGAS", ["#define FOO_WITH_GAS 1"])
            self.write_definitions(this_root, "FooNiagara", ["#define FOO_WITH_NIAGARA 1"])
            self.write_definitions(other_root, "FooGAS", ["#define FOO_WITH_GAS 1"])
            report = C.compare_definitions(this_root, other_root, r"^FOO_WITH_")
            self.assertEqual(C.summarize_definitions(report)[0], C.EXIT_VIOLATIONS)

    def test_no_matching_macro_is_undeterminable(self):
        with tempfile.TemporaryDirectory() as this_root, tempfile.TemporaryDirectory() as other_root:
            for root in (this_root, other_root):
                self.write_definitions(root, "FooGAS", ["#define FOO_WITH_GAS 1"])
            report = C.compare_definitions(this_root, other_root, r"^BAR_")
            self.assertEqual(C.summarize_definitions(report)[0], C.EXIT_UNDETERMINABLE)

    def test_missing_root_is_an_error(self):
        with tempfile.TemporaryDirectory() as this_root:
            with self.assertRaises(C.CheckInputError):
                C.compare_definitions(this_root, os.path.join(this_root, "Nope"), r".")


class BuildPluginIntegrationTests(unittest.TestCase):
    """The blocking post-build step in build_plugin.py. RunUAT itself is never run here."""

    @classmethod
    def setUpClass(cls):
        import build_plugin
        cls.B = build_plugin

    def make_package(self, directory, imports):
        engine = os.path.join(directory, "Engine")
        os.makedirs(os.path.join(engine, "Binaries", "Win64"))
        open(os.path.join(engine, "Binaries", "Win64", "UnrealEditor-Core.dll"), "wb").close()
        package = os.path.join(directory, "Package")
        fixture = PluginFixture(package, {"FooEditor": None})
        with open(os.path.join(fixture.binaries, "UnrealEditor-FooEditor.dll"), "wb") as f:
            f.write(build_pe64(imports))
        project = os.path.join(directory, "Project")
        os.makedirs(project)
        return package, engine, project

    def test_command_resolves_requirements_against_the_project(self):
        command = self.B.build_import_check_command(
            "/out", "/engine", "/project", {"requirements": "Plugins/Foo/Table.cpp"}
        )
        self.assertEqual(command[1], self.B.CHECK_OPTIONAL_IMPORTS_SCRIPT)
        self.assertEqual(command[command.index("--requirements") + 1], "/project/Plugins/Foo/Table.cpp")
        self.assertNotIn("--requirements", self.B.build_import_check_command("/out", "/engine", "/project", {}))

    def test_exit_code_mapping(self):
        self.assertEqual(self.B.map_import_check_exit_code(0), 0)
        self.assertEqual(self.B.map_import_check_exit_code(1), self.B.EXIT_IMPORT_VIOLATIONS)
        self.assertEqual(self.B.map_import_check_exit_code(2), self.B.EXIT_IMPORT_UNDETERMINABLE)
        # Anything unexpected (a crash in the check) is undeterminable, never a pass.
        self.assertEqual(self.B.map_import_check_exit_code(-1), self.B.EXIT_IMPORT_UNDETERMINABLE)

    def test_disabled_check_is_skipped_out_loud(self):
        with mock.patch("sys.stdout") as stdout:
            code = self.B.run_optional_import_check("/out", "/engine", "/project",
                                                    {"optional_import_check": {"enabled": False}})
        self.assertEqual(code, 0)
        printed = "".join(call.args[0] for call in stdout.write.call_args_list)
        self.assertIn("NOT checked", printed)

    def test_check_without_host_platform_is_skipped_out_loud(self) -> None:
        """A build without the host platform reports the check as not run, never as passed."""
        with mock.patch("sys.stdout") as stdout:
            code = self.B.run_optional_import_check("/out", "/engine", "/project", {"no_host_platform": True})
        self.assertEqual(code, 0)
        printed = "".join(call.args[0] for call in stdout.write.call_args_list)
        self.assertIn("SKIPPED", printed)
        self.assertIn("NOT checked", printed)
        self.assertNotIn("PASS", printed)

    def test_check_with_host_platform_still_runs(self) -> None:
        """Control for the test above: with the option off, the check runs and reports what it reads."""
        with tempfile.TemporaryDirectory() as directory:
            package, engine, project = self.make_package(directory, ["KERNEL32.dll", "UnrealEditor-Mystery.dll"])
            self.assertEqual(
                self.B.run_optional_import_check(package, engine, project, {"no_host_platform": False}),
                self.B.EXIT_IMPORT_UNDETERMINABLE,
            )

    def test_no_host_platform_override_drops_the_host_platforms(self) -> None:
        """The command-line override replaces -HostPlatforms with -NoHostPlatform and leaves the cache alone."""
        cached = {"no_host_platform": False, "host_platforms": ["Win64"], "target_platforms": ["Win64"]}
        overridden = self.B.apply_no_host_platform_override(cached, True)
        arguments = self.B.build_uat_arguments("5.8", "/p.uplugin", "/out", overridden)
        self.assertIn("-NoHostPlatform", arguments)
        self.assertNotIn("-HostPlatforms=Win64", arguments)
        self.assertIn("-TargetPlatforms=Win64", arguments)
        # The cached options themselves are not changed.
        self.assertFalse(cached["no_host_platform"])

    def test_without_override_the_host_platforms_are_kept(self) -> None:
        """Control for the test above: without the override the cached host platforms are passed."""
        cached = {"no_host_platform": False, "host_platforms": ["Win64"]}
        arguments = self.B.build_uat_arguments("5.8", "/p.uplugin", "/out",
                                               self.B.apply_no_host_platform_override(cached, False))
        self.assertIn("-HostPlatforms=Win64", arguments)
        self.assertNotIn("-NoHostPlatform", arguments)

    def test_override_moves_the_output_but_the_cache_setting_does_not(self) -> None:
        """Only the command-line override moves the package away from the directory zip-up reads."""
        self.assertEqual(
            self.B.resolve_output_directory("/work/PrebuiltPlugins/5.8", {"no_host_platform": False}, True),
            "/work/PrebuiltPlugins/5.8-NoHostPlatform",
        )
        self.assertEqual(
            self.B.resolve_output_directory("/work/PrebuiltPlugins/5.8", {"no_host_platform": True}, True),
            "/work/PrebuiltPlugins/5.8",
        )
        self.assertEqual(
            self.B.resolve_output_directory("/work/PrebuiltPlugins/5.8", {"no_host_platform": False}, False),
            "/work/PrebuiltPlugins/5.8",
        )

    def test_malformed_options_are_undeterminable(self):
        code = self.B.run_optional_import_check("/out", "/engine", "/project", {"optional_import_check": "yes"})
        self.assertEqual(code, self.B.EXIT_IMPORT_UNDETERMINABLE)

    def test_clean_package_passes(self):
        with tempfile.TemporaryDirectory() as directory:
            package, engine, project = self.make_package(directory, ["KERNEL32.dll", "UnrealEditor-Core.dll"])
            self.assertEqual(self.B.run_optional_import_check(package, engine, project, {}), 0)

    def test_unattributed_import_fails_the_build(self):
        # Control for the test above.
        with tempfile.TemporaryDirectory() as directory:
            package, engine, project = self.make_package(
                directory, ["KERNEL32.dll", "UnrealEditor-Core.dll", "UnrealEditor-Mystery.dll"]
            )
            self.assertEqual(
                self.B.run_optional_import_check(package, engine, project, {}),
                self.B.EXIT_IMPORT_UNDETERMINABLE,
            )

    def test_optional_plugin_import_fails_the_build(self):
        with tempfile.TemporaryDirectory() as directory:
            package, engine, project = self.make_package(
                directory, ["KERNEL32.dll", "UnrealEditor-GameplayAbilities.dll"]
            )
            gas = os.path.join(engine, "Plugins", "Runtime", "GameplayAbilities")
            os.makedirs(os.path.join(gas, "Binaries", "Win64"))
            open(os.path.join(gas, "GameplayAbilities.uplugin"), "w").close()
            open(os.path.join(gas, "Binaries", "Win64", "UnrealEditor-GameplayAbilities.dll"), "wb").close()
            self.assertEqual(
                self.B.run_optional_import_check(package, engine, project, {}),
                self.B.EXIT_IMPORT_VIOLATIONS,
            )


class RequirementsFromPluginCacheTests(unittest.TestCase):
    """Without --requirements, the table the release build is configured with is used."""

    def setUp(self) -> None:
        """Build a plugin whose deferred module needs a requirements row, and that row."""
        # Holds the whole fixture tree; removed after each test.
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)

        # Working directory of the CLI runs, where the project settings are looked for.
        self.directory = self.temp.name

        # Engine root with an empty binaries folder, enough for attribution of the core imports.
        self.engine = os.path.join(self.directory, "Engine")
        os.makedirs(os.path.join(self.engine, "Binaries", "Win64"))

        # Plugin folder; FooProbe is deferred and imports the deferred FooGAS, so it needs a row.
        self.plugin = os.path.join(self.directory, "Plugins", "Plugin")
        fixture = PluginFixture(self.plugin, {"FooCore": None, "FooGAS": "None", "FooProbe": "None"})
        imports = {"FooCore": [], "FooGAS": [], "FooProbe": ["UnrealEditor-FooGAS.dll"]}
        for name, names in imports.items():
            with open(os.path.join(fixture.binaries, f"UnrealEditor-{name}.dll"), "wb") as dll_file:
                dll_file.write(build_pe64(["KERNEL32.dll"] + names))

        # Requirements table, relative to the working directory as the cache writes it.
        self.table = os.path.join("Config", "Requirements.json")
        os.makedirs(os.path.join(self.directory, "Config"))
        with open(os.path.join(self.directory, self.table), "w", encoding="utf-8") as table_file:
            json.dump(
                {
                    "Modules": {
                        "FooGAS": {"RequiredPlugins": []},
                        "FooProbe": {"RequiredPlugins": [], "DependsOnModules": ["FooGAS"]},
                    },
                },
                table_file,
            )

    def write_cache(self, build_options: object, is_legacy: bool = False) -> str:
        """Write the project settings with the given build_options and return their path.

        is_legacy writes them where earlier versions kept them instead of the new place.
        """
        relative_path = (
            plugin_cache.LEGACY_PROJECT_CACHE_FILENAME
            if is_legacy
            else plugin_cache.PROJECT_CACHE_FILENAME
        )
        cache_path = os.path.normpath(os.path.join(self.directory, relative_path))
        os.makedirs(os.path.dirname(cache_path), exist_ok=True)
        with open(cache_path, "w", encoding="utf-8") as cache_file:
            json.dump({"build_options": build_options}, cache_file)
        return cache_path

    def resolved_requirements(self) -> tuple[str | None, str | None]:
        """Resolve the table without --requirements, with both paths normalized for comparison."""
        table_path, cache_path = C.resolve_requirements_path(None, self.directory)
        return (
            (os.path.normpath(table_path) if table_path else None),
            (os.path.normpath(cache_path) if cache_path else None),
        )

    def test_legacy_settings_are_read_when_the_new_ones_are_missing(self) -> None:
        """A project not set up again since the move still gets its table from the legacy file."""
        cache_path = self.write_cache({"optional_import_check": {"requirements": self.table}}, is_legacy=True)
        self.assertEqual(self.resolved_requirements(), (os.path.join(self.directory, self.table), cache_path))

    def test_new_settings_win_over_legacy_ones(self) -> None:
        """With both files present the table comes from the new one."""
        self.write_cache({"optional_import_check": {"requirements": "Config/Legacy.json"}}, is_legacy=True)
        cache_path = self.write_cache({"optional_import_check": {"requirements": self.table}})
        self.assertEqual(self.resolved_requirements(), (os.path.join(self.directory, self.table), cache_path))

    def run_cli(self, *extra: str) -> subprocess.CompletedProcess:
        """Run the check from the fixture's working directory."""
        return subprocess.run(
            [
                sys.executable,
                os.path.join(SCRIPTS, "check_optional_imports.py"),
                "--plugin-root",
                self.plugin,
                "--engine-root",
                self.engine,
                *extra,
            ],
            capture_output=True,
            text=True,
            cwd=self.directory,
        )

    def test_cache_table_is_used_and_named_in_the_output(self) -> None:
        """The cache's table decides the result, and the output says where it came from."""
        # Control: no cache, so the deferred module has no row and the result is undeterminable.
        before = self.run_cli()
        self.assertEqual(before.returncode, C.EXIT_UNDETERMINABLE, before.stdout)

        self.write_cache({"optional_import_check": {"requirements": self.table}})
        after = self.run_cli()
        self.assertEqual(after.returncode, C.EXIT_CLEAN, after.stdout + after.stderr)
        self.assertIn("Requirements (from ", after.stdout)

    def test_explicit_requirements_win_over_the_cache(self) -> None:
        """--requirements is read instead of the cache's table, not in addition to it."""
        # The cache names a missing file; reading it would make the result undeterminable.
        self.write_cache({"optional_import_check": {"requirements": "Config/Missing.json"}})
        broken = self.run_cli()
        self.assertEqual(broken.returncode, C.EXIT_UNDETERMINABLE, broken.stdout)

        explicit = self.run_cli("--requirements", self.table)
        self.assertEqual(explicit.returncode, C.EXIT_CLEAN, explicit.stdout + explicit.stderr)
        self.assertNotIn("Requirements (from ", explicit.stdout)

    def test_cache_without_a_table_reads_nothing(self) -> None:
        """A cache that names no table leaves the check without one."""
        self.write_cache({"optional_import_check": {"enabled": True}})
        self.assertEqual(C.resolve_requirements_path(None, self.directory), (None, None))

    def test_cache_with_a_table_resolves_it_against_the_working_directory(self) -> None:
        """A relative table path in the cache is taken from the working directory."""
        # Control for the test above: the same cache with the table named.
        cache_path = self.write_cache({"optional_import_check": {"requirements": self.table}})
        self.assertEqual(self.resolved_requirements(), (os.path.join(self.directory, self.table), cache_path))

    def test_malformed_check_options_are_an_error_not_an_empty_table(self) -> None:
        """A malformed setting fails closed instead of silently reading no table."""
        self.write_cache({"optional_import_check": "Config/Requirements.json"})
        with self.assertRaises(C.CheckInputError):
            C.resolve_requirements_path(None, self.directory)


if __name__ == "__main__":
    unittest.main()
