"""
video-edit narration agent
Reads project.json, generates TTS audio per section, applies atempo,
inserts silence gaps, and concatenates into narration.wav.

Usage:
  python narration_agent.py <project.json> [--sections hook,toolset]
"""
from __future__ import annotations

import argparse
import json
import os
import re
import subprocess
import sys
from pathlib import Path


def load_project(path: Path) -> dict:
    return json.loads(path.read_text(encoding="utf-8"))


def save_project(path: Path, data: dict) -> None:
    path.write_text(json.dumps(data, ensure_ascii=False, indent=2), encoding="utf-8")


def probe_duration(path: Path) -> float:
    r = subprocess.run(
        ["ffprobe", "-v", "error", "-show_entries", "format=duration",
         "-of", "default=noprint_wrappers=1:nokey=1", str(path)],
        capture_output=True, text=True,
    )
    return float(r.stdout.strip())


def make_silence(duration_s: float, dst: Path) -> None:
    subprocess.run(
        ["ffmpeg", "-y", "-f", "lavfi",
         "-i", "anullsrc=r=48000:cl=mono",
         "-t", str(duration_s),
         "-ar", "48000", "-ac", "1", "-c:a", "pcm_s16le", str(dst)],
        check=True, capture_output=True,
    )


def apply_atempo(src: Path, dst: Path, tempo: float) -> None:
    subprocess.run(
        ["ffmpeg", "-y", "-i", str(src),
         "-af", f"atempo={tempo}",
         "-ar", "48000", "-ac", "1", "-c:a", "pcm_s16le", str(dst)],
        check=True, capture_output=True,
    )


def concatenate_wavs(paths: list[Path], output: Path) -> None:
    inputs: list[str] = []
    for p in paths:
        inputs += ["-i", str(p)]
    filter_str = "".join(f"[{i}:a]" for i in range(len(paths)))
    filter_str += f"concat=n={len(paths)}:v=0:a=1[out]"
    subprocess.run(
        ["ffmpeg", "-y"] + inputs + [
            "-filter_complex", filter_str,
            "-map", "[out]",
            "-ar", "48000", "-ac", "1", "-c:a", "pcm_s16le",
            str(output),
        ],
        check=True, capture_output=True,
    )


# Characters the VoxCPM tokenizer refuses outright ("Tokenization failed:
# TextEncodeInput must be Union[...]"), verified 2026-09-23 by probing the inner
# script one character class at a time. Characters that passed the same probe --
# U+2019 (curly apostrophe), U+2026 (ellipsis), ASCII hyphen -- are left alone.
TTS_CHAR_SUBSTITUTIONS = {
    "—": ",",   # em dash  -> comma: same pause, and the dash is never voiced
    "–": ",",   # en dash  -> comma
    "“": '"',   # left double quotation mark
    "”": '"',   # right double quotation mark
    "‘": "'",   # left single quotation mark
}


def sanitize_for_tts(text: str) -> tuple[str, list[str]]:
    """Replace characters the TTS tokenizer cannot encode.

    Only the text handed to the TTS engine is rewritten. The project's own
    section text is left exactly as written, so subtitles keep the original
    typography.
    """
    replaced: list[str] = []
    for src, dst in TTS_CHAR_SUBSTITUTIONS.items():
        if src in text:
            # Report by code point, never the raw character: this string is
            # printed, and a Windows console defaulting to cp932 cannot encode
            # U+2014 -- writing it raw kills the run before any TTS happens.
            replaced.append(f"U+{ord(src):04X} -> {dst}")
            text = text.replace(src, dst)
    if replaced:
        # " skin — warm " becomes " skin , warm "; close the gap the dash left
        # so the engine sees ordinary punctuation.
        text = re.sub(r"\s+([,.;:!?])", r"\1", text)
        text = re.sub(r"\s{2,}", " ", text)
    return text, replaced


def run_tts_batch(tts: dict, sections: list[dict], raw_dir: Path) -> None:
    """Call the configured TTS inner script inside the user-provided venv."""
    venv_python = tts["venv_python"]
    inner_script = tts["inner_script"]
    cache_dir = tts.get("cache_dir") or str(raw_dir / ".cache")
    voice_prompt = ""
    if tts.get("voice_prompt"):
        voice_prompt = Path(tts["voice_prompt"]).read_text(encoding="utf-8").strip()

    payload_sections = []
    for s in sections:
        clean, replaced = sanitize_for_tts(s["text"])
        if replaced:
            print(f"  {s['name']}: sanitized for TTS ({'; '.join(replaced)})")
        payload_sections.append({"name": s["name"], "text": clean})

    config = {
        "sections": payload_sections,
        "voice_design_prompt": voice_prompt,
        "output_dir": str(raw_dir),
        "cache_dir": cache_dir,
        "model": tts.get("model", "openbmb/VoxCPM2"),
        "regenerate": False,
    }

    system_root = os.environ.get("SystemRoot", r"C:\Windows")
    venv_scripts = str(Path(venv_python).parent)
    temp_dir = Path(cache_dir) / "temp"
    temp_dir.mkdir(parents=True, exist_ok=True)

    env = {
        "PYTHONPATH": str(Path(inner_script).parent.parent / "src"),
        "HF_HOME": str(Path(cache_dir) / "hf_home"),
        "HUGGINGFACE_HUB_CACHE": str(Path(cache_dir) / "hub"),
        "TRANSFORMERS_CACHE": str(Path(cache_dir) / "transformers"),
        "PATH": os.pathsep.join([
            venv_scripts,
            str(Path(system_root) / "System32"),
            system_root,
        ]),
        "SystemRoot": system_root,
        "TEMP": str(temp_dir),
        "TMP": str(temp_dir),
    }

    result = subprocess.run(
        [venv_python, inner_script],
        input=json.dumps(config, ensure_ascii=False),
        env=env,
        cwd=str(Path(inner_script).parent.parent),
        capture_output=True,
        text=True,
        encoding="utf-8",
        timeout=1800,
    )

    for line in result.stderr.splitlines():
        if line.startswith("BATCH_"):
            print(f"  {line}")

    if result.returncode != 0:
        # stdout carries the BATCH_ progress markers, which say which section
        # failed; stderr alone does not. Print both or the cause stays hidden.
        if result.stdout:
            print(f"TTS inner script stdout:\n{result.stdout[-800:]}", file=sys.stderr)
        print(f"TTS inner script stderr:\n{result.stderr[-2000:]}", file=sys.stderr)
        raise RuntimeError("TTS generation failed")

    outcome = json.loads(result.stdout.strip())
    print(f"TTS batch: {outcome['status']}")
    for r in outcome.get("results", []):
        print(f"  {r['name']}: {r['status']}")


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("project_json")
    parser.add_argument("--sections", help="Comma-separated section names to regenerate")
    args = parser.parse_args()

    project_path = Path(args.project_json)
    project = load_project(project_path)
    root = Path(project["project"]["root_dir"])
    tts = project["tts"]
    paths = project["paths"]
    sections = project["script"]["sections"]
    atempo = tts.get("atempo", 0.85)
    silence_gap = tts.get("silence_gap_s", 0.5)

    raw_dir = root / paths["narration_raw_dir"]
    sections_dir = root / paths["narration_sections_dir"]
    narration_wav = root / paths["narration_wav"]
    durations_json = root / paths["durations_json"]

    raw_dir.mkdir(parents=True, exist_ok=True)
    sections_dir.mkdir(parents=True, exist_ok=True)

    target_names = set(args.sections.split(",")) if args.sections else None

    # Generate only missing sections
    to_generate = [
        s for s in sections
        if (target_names is None or s["name"] in target_names)
        and not (raw_dir / f"{s['name']}.wav").exists()
    ]
    if to_generate:
        print(f"Generating TTS for {len(to_generate)} section(s)...")
        run_tts_batch(tts, to_generate, raw_dir)

    # Apply atempo and probe durations
    print(f"\nApplying atempo={atempo}...")
    durations: dict[str, float] = {}
    silence_path = sections_dir / "_silence.wav"
    make_silence(silence_gap, silence_path)

    for section in sections:
        name = section["name"]
        raw = raw_dir / f"{name}.wav"
        slow = sections_dir / f"{name}.wav"
        if not raw.exists():
            print(f"  ERROR: {name}.wav not found in raw dir", file=sys.stderr)
            return 1
        needs_atempo = (target_names is None or name in target_names) or not slow.exists()
        if needs_atempo:
            if slow.exists():
                slow.unlink()
            apply_atempo(raw, slow, atempo)
        durations[name] = probe_duration(slow)
        print(f"  {name}: {durations[name]:.2f}s")

    # Concatenate sections with silence gaps between them (not after the last)
    print(f"\nConcatenating with {silence_gap}s gaps...")
    parts: list[Path] = []
    for idx, section in enumerate(sections):
        parts.append(sections_dir / f"{section['name']}.wav")
        if idx < len(sections) - 1:
            parts.append(silence_path)

    concatenate_wavs(parts, narration_wav)
    total = probe_duration(narration_wav)

    dur_data = {"sections": durations, "silence_gap_s": silence_gap, "total_s": total}
    durations_json.write_text(json.dumps(dur_data, indent=2), encoding="utf-8")

    size_kb = narration_wav.stat().st_size // 1024
    print(f"\nNarration: {narration_wav.name}  ({size_kb} KB, {total:.1f}s = {total/60:.1f} min)")

    project["state"]["narration"] = "done"
    project.setdefault("dirty", [])
    if "narration" in project["dirty"]:
        project["dirty"].remove("narration")
    save_project(project_path, project)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
