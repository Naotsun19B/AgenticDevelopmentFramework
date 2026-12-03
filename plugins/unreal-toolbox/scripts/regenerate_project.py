#!/usr/bin/env python3
"""
Regenerate Unreal Engine project files for whichever IDEs the project uses.
Usage: python regenerate_project.py <project_root>
"""

import glob
import os
import subprocess
import sys

sys.path.insert(0, os.path.dirname(__file__))
import pack_calls  # noqa: E402
from setup_cache import CACHE_FILENAME, ensure_cache  # noqa: E402

# The script that finishes a VS Code workspace after UBT has rewritten it. It belongs to
# another pack, which may not be installed, so it is named and not located.
VSCODE_SETUP_ADDRESS = ("vscode-toolbox", "scripts/setup_vscode.py")

GUID_PREFIX = "6A2C4147-CA13-4F1A-932D-4126B7F9A"

# Project instruction files, in lookup order. AGENTS.md is the preferred name
# (shared with other coding agents); CLAUDE.md is kept for projects that have
# not been renamed yet. UBT lists every file in the project root as a <None>
# item, so whichever one exists also serves as the vcxproj injection anchor.
INSTRUCTION_FILES = ("AGENTS.md", "CLAUDE.md")


def find_instruction_file(project_root):
    """Name of the project instruction file present in the root, or None."""
    for name in INSTRUCTION_FILES:
        if os.path.isfile(os.path.join(project_root, name)):
            return name
    return None


def find_anchor_line(lines):
    """Index of the root-level instruction file <None Include> line, or -1.

    Matches only the root form (..\\..\\AGENTS.md) so a nested plugin's own
    instruction file never becomes the anchor.
    """
    for name in INSTRUCTION_FILES:
        needle = f'<None Include="..\\..\\{name}"'
        for i, line in enumerate(lines):
            if needle in line:
                return i
    return -1


def detect_ides(project_root):
    """Which IDEs this project is set up for, from what is on disk."""
    rider = (
        os.path.isdir(os.path.join(project_root, ".idea"))
        or any(f.endswith(".sln.DotSettings.user") for f in os.listdir(project_root))
    )
    vscode = os.path.isfile(os.path.join(project_root, ".vscode", "tasks.json"))
    # A project with neither is being set up for the first time; the Visual
    # Studio generator is the safe default because it also produces the .sln.
    if not rider and not vscode:
        rider = True
    return rider, vscode


def run_vscode_generation(project_root, ubt_path, uproject_path):
    """UBT -VSCode, then setup_vscode.py.

    The generator rewrites <Project>.code-workspace, which drops the
    dotnet.defaultSolution entry a multi-root workspace needs, and it can add or
    remove .Build.cs files from the rules project. setup_vscode.py restores both.
    """
    cmd = [ubt_path, "-projectfiles", f"-project={uproject_path}", "-game", "-rocket",
           "-progress", "-VSCode"]
    print("\n[VS Code] " + " ".join(cmd))
    result = subprocess.run(cmd)
    if result.returncode != 0:
        print(f"ERROR: UnrealBuildTool (-VSCode) failed with exit code {result.returncode}")
        return False

    setup_command = pack_calls.script_command(*VSCODE_SETUP_ADDRESS)
    if setup_command is None:
        print("WARNING: vscode-toolbox setup_vscode.py is not installed; skipping the VS Code refresh.")
        return True
    print("\n[VS Code] " + " ".join(VSCODE_SETUP_ADDRESS))
    return subprocess.run(setup_command, cwd=project_root).returncode == 0


def run_ubt(ubt_path, uproject_path):
    # -VisualStudio is not optional here. Left to choose for itself UBT takes the
    # format from the environment, and on a machine that also has VS Code set up
    # it picks VisualStudioCode - which writes no vcxproj, so the .ai-work
    # injection below finds nothing to open and the run dies on a file it was
    # never going to get.
    #
    # The switch is spelled -VisualStudio, -2022 or -2026. There is no
    # -VisualStudio2022, and UBT ignores an unknown switch without saying so,
    # which is what made this look like "UE5.8 stopped generating vcxproj".
    cmd = [ubt_path, "-projectfiles", f"-project={uproject_path}", "-game", "-rocket",
           "-progress", "-VisualStudio"]
    print("Running UBT...")
    result = subprocess.run(cmd)
    if result.returncode != 0:
        print(f"ERROR: UBT failed with exit code {result.returncode}")
        sys.exit(1)
    print("UBT completed successfully.")


def find_ai_work_docs(project_root):
    """Find all .md files under .ai-work/ directory."""
    ai_work_dir = os.path.join(project_root, ".ai-work")
    if not os.path.isdir(ai_work_dir):
        return []
    pattern = os.path.join(ai_work_dir, "**", "*.md")
    docs = glob.glob(pattern, recursive=True)
    docs.sort(key=lambda p: os.path.relpath(p, project_root).lower())
    return docs


def to_include_path(file_path, project_root):
    """Convert absolute path to vcxproj Include path (e.g. ..\\..\\.ai-work\\Knowledge\\Foo.md)"""
    rel = os.path.relpath(file_path, project_root).replace("/", "\\")
    return "..\\..\\" + rel


def get_filter_name(file_path, project_root):
    """Get Rider filter name for a file (e.g. '.ai-work\\Knowledge' or '.ai-work\\Features\\ColorParsingFix')"""
    rel = os.path.relpath(file_path, project_root)
    parts = rel.replace("\\", "/").split("/")
    # parts[0] = ".ai-work", parts[1] = subdir, ..., parts[-1] = filename
    if len(parts) <= 2:
        return parts[0]  # just ".ai-work"
    return "\\".join(parts[:-1])


def update_vcxproj(vcxproj_path, project_root, ai_work_docs):
    with open(vcxproj_path, "r", encoding="utf-8", newline="") as f:
        content = f.read()

    lines = content.split("\n")

    # The instruction file line (AGENTS.md / CLAUDE.md) is the anchor
    claude_md_line = find_anchor_line(lines)
    if claude_md_line == -1:
        print("WARNING: AGENTS.md / CLAUDE.md not found in vcxproj, skipping.")
        return

    # Find end of existing .ai-work entries after the anchor
    end_line = claude_md_line + 1
    while end_line < len(lines):
        stripped = lines[end_line].strip()
        if stripped.startswith('<None Include="..\\..\\Claude\\') or \
           stripped.startswith('<None Include="..\\..\\.ai-work\\'):
            end_line += 1
        else:
            break

    new_entries = [f'    <None Include="{to_include_path(doc, project_root)}"/>' for doc in ai_work_docs]
    new_lines = lines[:claude_md_line + 1] + new_entries + lines[end_line:]

    with open(vcxproj_path, "w", encoding="utf-8", newline="") as f:
        f.write("\n".join(new_lines))

    print(f"Updated {os.path.basename(vcxproj_path)}: {len(ai_work_docs)} .ai-work doc entries.")


def update_vcxproj_filters(filters_path, project_root, ai_work_docs):
    with open(filters_path, "r", encoding="utf-8", newline="") as f:
        content = f.read()

    lines = content.split("\n")

    # The instruction file line (AGENTS.md / CLAUDE.md) is the anchor
    claude_md_line = find_anchor_line(lines)
    if claude_md_line == -1:
        print("WARNING: AGENTS.md / CLAUDE.md not found in vcxproj.filters, skipping.")
        return

    def is_ai_work_line(line):
        s = line.strip()
        return (
            s.startswith('<Filter Include="Claude') or
            s.startswith('<Filter Include=".ai-work') or
            s.startswith('<None Include="..\\..\\Claude\\') or
            s.startswith('<None Include="..\\..\\.ai-work\\') or
            s.startswith('<UniqueIdentifier>') or
            s in ('</Filter>', '</None>')
        )

    # Find end of existing Claude/.ai-work section
    end_line = claude_md_line + 1
    while end_line < len(lines):
        stripped = lines[end_line].strip()
        if not stripped:
            # Peek ahead
            peek = end_line + 1
            while peek < len(lines) and not lines[peek].strip():
                peek += 1
            if peek < len(lines) and is_ai_work_line(lines[peek]):
                end_line = peek
                continue
            break
        if is_ai_work_line(lines[end_line]):
            end_line += 1
        else:
            break

    # Build new entries: Filter definitions inserted just before first file using that filter
    new_entries = []
    emitted_filters = set()
    guid_counter = 1

    for doc in ai_work_docs:
        filter_name = get_filter_name(doc, project_root)
        if filter_name not in emitted_filters:
            guid = f"{{{GUID_PREFIX}{guid_counter:03d}}}"
            guid_counter += 1
            new_entries.append(f'    <Filter Include="{filter_name}">')
            new_entries.append(f'      <UniqueIdentifier>{guid}</UniqueIdentifier>')
            new_entries.append(f'    </Filter>')
            emitted_filters.add(filter_name)

        include_path = to_include_path(doc, project_root)
        new_entries.append(f'    <None Include="{include_path}">')
        new_entries.append(f'      <Filter>{filter_name}</Filter>')
        new_entries.append(f'    </None>')

    new_lines = lines[:claude_md_line + 1] + new_entries + lines[end_line:]

    with open(filters_path, "w", encoding="utf-8", newline="") as f:
        f.write("\n".join(new_lines))

    print(f"Updated {os.path.basename(filters_path)}: {len(ai_work_docs)} .ai-work doc entries.")


def main():
    # Default to the current directory instead of requiring the caller to pass
    # "$(pwd)". An agent's permission check cannot validate a path argument
    # produced by command substitution, so that form can make every invocation
    # ask for approval. Same behaviour, no prompt.
    project_root = os.path.abspath(sys.argv[1] if len(sys.argv) > 1 else os.getcwd())

    if not os.path.isdir(project_root):
        print(f"ERROR: Project root not found: {project_root}")
        sys.exit(1)

    ubt_path, uproject_path = ensure_cache(project_root)
    project_name = os.path.splitext(os.path.basename(uproject_path))[0]

    rider, vscode = detect_ides(project_root)
    print(f"Detected IDEs: Rider/VS={rider}, VS Code={vscode}")

    done = []

    # --- VS Code -------------------------------------------------------------
    # Runs first: the -VSCode generator also refreshes the .sln, so doing the
    # Visual Studio pass afterwards leaves the vcxproj doc injection intact.
    if vscode:
        if run_vscode_generation(project_root, ubt_path, uproject_path):
            done.append("VS Code (c_cpp_properties, compileCommands, workspace, tasks)")

    # --- Rider / Visual Studio ----------------------------------------------
    if rider:
        print("\n[Rider/VS] regenerating .sln and vcxproj")
        run_ubt(ubt_path, uproject_path)

        # Rider does not show files that are absent from the project tree, so the
        # .ai-work documents are injected into the vcxproj. VS Code needs none of
        # this: its Explorer lists everything on disk.
        if find_instruction_file(project_root) is None:
            print("AGENTS.md / CLAUDE.md not found in project root. Skipping vcxproj doc injection.")
        else:
            ai_work_docs = find_ai_work_docs(project_root)
            if not ai_work_docs:
                print("No docs found in .ai-work/. Skipping vcxproj doc injection.")
            else:
                intermediate_dir = os.path.join(project_root, "Intermediate", "ProjectFiles")
                vcxproj_path = os.path.join(intermediate_dir, f"{project_name}.vcxproj")
                filters_path = vcxproj_path + ".filters"
                if not os.path.exists(vcxproj_path):
                    print(f"ERROR: vcxproj not found: {vcxproj_path}")
                    sys.exit(1)
                if not os.path.exists(filters_path):
                    print(f"ERROR: vcxproj.filters not found: {filters_path}")
                    sys.exit(1)
                update_vcxproj(vcxproj_path, project_root, ai_work_docs)
                update_vcxproj_filters(filters_path, project_root, ai_work_docs)
        done.append("Rider/VS (.sln, vcxproj, .ai-work docs)")

    print("\nDone: " + "; ".join(done) if done else "\nNothing to do.")
    if rider:
        print("Reload the project in Rider.")
    if vscode:
        print("Reload the window in VS Code.")


if __name__ == "__main__":
    main()
