"""
video-edit subtitle agent
Generates SRT subtitle files from script text and narration durations.
For manual languages, writes a review txt with section headers for human editing.

With "narration_enabled": false there are no narration durations to time against,
so cues come from each segment's "caption" and span that segment's rendered
duration instead.

Usage:
  python subtitle_agent.py <project.json> --lang en --mode auto
  python subtitle_agent.py <project.json> --lang ja --mode review
"""
from __future__ import annotations

import argparse
import json
import re
import subprocess
import sys
from pathlib import Path


def load_project(path: Path) -> dict:
    return json.loads(path.read_text(encoding="utf-8"))


def save_project(path: Path, data: dict) -> None:
    path.write_text(json.dumps(data, ensure_ascii=False, indent=2), encoding="utf-8")


def srt_time(t: float) -> str:
    h = int(t // 3600)
    m = int((t % 3600) // 60)
    s = int(t % 60)
    ms = int(round((t % 1) * 1000))
    if ms == 1000:
        ms = 999
    return f"{h:02d}:{m:02d}:{s:02d},{ms:03d}"


def split_cues(text: str) -> list[str]:
    """Split section text into subtitle cues (paragraph or 2-line chunks)."""
    paras = re.split(r'\n\n+', text.strip())
    cues: list[str] = []
    for para in paras:
        lines = para.split('\n')
        for i in range(0, len(lines), 2):
            chunk = '\n'.join(lines[i:i + 2]).strip()
            if chunk:
                cues.append(chunk)
    return cues


def calc_section_starts(project: dict, dur_data: dict) -> dict[str, float]:
    title_dur = project["cards"]["title"]["duration_s"]
    silence_gap = dur_data["silence_gap_s"]
    sec_durs = dur_data["sections"]
    sections = project["script"]["sections"]

    starts: dict[str, float] = {}
    t = title_dur
    for idx, section in enumerate(sections):
        name = section["name"]
        starts[name] = t
        t += sec_durs.get(name, 0.0) + (silence_gap if idx < len(sections) - 1 else 0.0)
    return starts


def display_text(section: dict) -> str:
    """The text to show as a subtitle, which is not always the spoken text.

    A narration script spells numbers out so the TTS voices them correctly
    ("one point two point zero"); a subtitle wants the numerals. A section may
    carry `subtitle_text` for the reading version; `text` stays the spoken one.
    """
    return section.get("subtitle_text") or section.get("text", "")


def build_entries(project: dict, dur_data: dict) -> list[tuple[float, float, str, str]]:
    """Return list of (t_in, t_out, text, section_name)."""
    starts = calc_section_starts(project, dur_data)
    sec_durs = dur_data["sections"]
    entries: list[tuple[float, float, str, str]] = []

    for section in project["script"]["sections"]:
        name = section["name"]
        sec_start = starts[name]
        sec_dur = sec_durs.get(name, 0.0)
        cues = split_cues(display_text(section))
        if not cues:
            continue
        total_chars = sum(len(c) for c in cues)
        t = sec_start
        for cue in cues:
            cue_dur = (sec_dur * len(cue) / total_chars) if total_chars > 0 else sec_dur / len(cues)
            entries.append((t, t + cue_dur, cue, name))
            t += cue_dur

    return entries


def probe_duration(path: Path) -> float:
    r = subprocess.run(
        ["ffprobe", "-v", "error", "-show_entries", "format=duration",
         "-of", "default=noprint_wrappers=1:nokey=1", str(path)],
        capture_output=True, text=True,
    )
    return float(r.stdout.strip())


def build_entries_from_segments(project: dict, root: Path
                                ) -> list[tuple[float, float, str, str]]:
    """Cue timing for a project without narration.

    One cue per segment that carries a "caption", spanning that segment's
    rendered duration. Segments without a caption still advance the clock.
    """
    segments_dir = root / project["paths"]["segments_dir"]
    title_dur = project["cards"]["title"]["duration_s"]

    entries: list[tuple[float, float, str, str]] = []
    t = title_dur
    for seg in project.get("segments", []):
        seg_file = segments_dir / f"{seg['name']}.mp4"
        if not seg_file.exists():
            raise RuntimeError(
                f"{seg_file.name} not found; run /video-edit:cut before generating "
                f"subtitles for a project without narration"
            )
        dur = probe_duration(seg_file)
        caption = (seg.get("caption") or "").strip()
        if caption:
            entries.append((t, t + dur, caption, seg["name"]))
        t += dur
    return entries


def write_srt(entries: list[tuple[float, float, str, str]], output: Path) -> int:
    lines: list[str] = []
    for idx, (t_in, t_out, text, _) in enumerate(entries, 1):
        lines.append(str(idx))
        lines.append(f"{srt_time(t_in)} --> {srt_time(t_out)}")
        lines.append(text)
        lines.append("")
    output.write_text('\n'.join(lines), encoding="utf-8-sig")
    return len(entries)


def write_review_txt(entries: list[tuple[float, float, str, str]], output: Path) -> int:
    """Write SRT cues for human editing, with a `# [<section>]` line before each section's cues."""
    lines: list[str] = []
    current_section = ""
    for idx, (t_in, t_out, text, section) in enumerate(entries, 1):
        if section != current_section:
            current_section = section
            lines.append(f"# [{section}]")
            lines.append("")
        lines.append(str(idx))
        lines.append(f"{srt_time(t_in)} --> {srt_time(t_out)}")
        lines.append(text)
        lines.append("")
    output.write_text('\n'.join(lines), encoding="utf-8-sig")
    return len(entries)


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("project_json")
    parser.add_argument("--lang", required=True)
    parser.add_argument("--mode", choices=["auto", "review"], default="auto")
    args = parser.parse_args()

    project_path = Path(args.project_json)
    project = load_project(project_path)
    root = Path(project["project"]["root_dir"])
    paths = project["paths"]

    narration_enabled = project.get("narration_enabled", True)
    dur_data = None
    if narration_enabled:
        durations_json = root / paths["durations_json"]
        if not durations_json.exists():
            print("ERROR: durations.json not found. Run /video-edit:narration first, "
                  'or set "narration_enabled": false for a silent project.',
                  file=sys.stderr)
            return 1
        dur_data = json.loads(durations_json.read_text(encoding="utf-8"))

    output_dir = root / paths["output_dir"]
    output_dir.mkdir(parents=True, exist_ok=True)

    if narration_enabled:
        entries = build_entries(project, dur_data)
    else:
        try:
            entries = build_entries_from_segments(project, root)
        except RuntimeError as exc:
            print(f"ERROR: {exc}", file=sys.stderr)
            return 1
        if not entries:
            print('ERROR: no segment carries a "caption", so there is nothing to '
                  "write as subtitles", file=sys.stderr)
            return 1

    if args.mode == "auto":
        out_srt = output_dir / f"{args.lang}.srt"
        count = write_srt(entries, out_srt)
        print(f"Written {count} cues → {out_srt}")
    else:
        # Find configured review_file for this language
        review_file = None
        for sub in project.get("subtitles", []):
            if sub.get("lang") == args.lang:
                review_file = sub.get("review_file")
        if not review_file:
            review_file = f"subtitle-{args.lang}-review.txt"
        out_review = root / review_file
        count = write_review_txt(entries, out_review)
        print(f"Written {count} cues → {out_review} (edit and re-import with --import {args.lang})")

    # Timing summary
    if narration_enabled:
        starts = calc_section_starts(project, dur_data)
        for section in project["script"]["sections"]:
            name = section["name"]
            cues = split_cues(display_text(section))
            print(f"  {name}: {len(cues)} cues  ({dur_data['sections'].get(name, 0):.1f}s"
                  f"  start={srt_time(starts[name])})")
    else:
        for t_in, t_out, _, name in entries:
            print(f"  {name}: {t_out - t_in:.1f}s  start={srt_time(t_in)}")

    # Update project state
    state_key = f"subtitle_{args.lang}"
    project["state"][state_key] = "review" if args.mode == "review" else "done"
    project.setdefault("dirty", [])
    dirty_key = f"subtitle_{args.lang}"
    if dirty_key in project["dirty"]:
        project["dirty"].remove(dirty_key)
    save_project(project_path, project)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
