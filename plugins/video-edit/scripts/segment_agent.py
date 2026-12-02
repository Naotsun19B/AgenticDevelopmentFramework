"""
video-edit segment agent
Extracts video segments from one or more source videos with speed adjustment
(setpts), then concatenates them into a single silent video track.

Each segment may carry its own "source" (absolute path, or relative to the
project root). Segments without one fall back to the project-level
"source_video", so single-source projects keep working unchanged.

Usage:
  python segment_agent.py <project.json> [--segments hook_graph,hook_action]
"""
from __future__ import annotations

import argparse
import json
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


def probe_wh(path: Path) -> tuple[int, int]:
    r = subprocess.run(
        ["ffprobe", "-v", "error", "-select_streams", "v:0",
         "-show_entries", "stream=width,height",
         "-of", "csv=p=0:s=x", str(path)],
        capture_output=True, text=True,
    )
    w, h = r.stdout.strip().splitlines()[0].split("x")
    return int(w), int(h)


def resolve_asset(raw: str, root: Path, label: str) -> Path:
    """Resolve a path from the project JSON.

    A relative path is resolved against the project root so that a project
    directory holding its own footage and cards stays portable.
    """
    path = Path(raw)
    if not path.is_absolute():
        path = root / path
    if not path.exists():
        raise RuntimeError(f"{label}: file not found: {path}")
    return path


def is_card(seg: dict) -> bool:
    """A card segment holds a still image instead of a cut from footage."""
    return bool(seg.get("card"))


def resolve_source(seg: dict, root: Path, default_source: Path | None) -> Path:
    """Per-segment "source" wins over the project-level "source_video"."""
    raw = seg.get("source")
    if not raw:
        if default_source is None:
            raise RuntimeError(
                f'segment "{seg["name"]}" has no "source" and the project has '
                f'no "source_video" to fall back to'
            )
        return default_source
    return resolve_asset(raw, root, f'segment "{seg["name"]}" source')


def render_card(name: str, image: Path, duration: float, w: int, h: int,
                out_path: Path) -> None:
    """Render a still image as a clip that concatenates with the cuts.

    Encoder settings are kept identical to extract_segment so the stream-copy
    concat downstream accepts it.
    """
    print(f"  {name}: card {duration:.1f}s  [{image.name}]")
    result = subprocess.run(
        [
            "ffmpeg", "-y",
            "-loop", "1", "-i", str(image),
            "-t", f"{duration:.6f}",
            "-vf", f"scale={w}:{h}:force_original_aspect_ratio=decrease,"
                   f"pad={w}:{h}:(ow-iw)/2:(oh-ih)/2:color=black,setsar=1,fps=30",
            "-an",
            "-c:v", "libx264", "-preset", "fast", "-crf", "20",
            "-pix_fmt", "yuv420p",
            str(out_path),
        ],
        capture_output=True, text=True,
    )
    if result.returncode != 0:
        print(f"  [FAIL]\n{result.stderr[-400:]}", file=sys.stderr)
        raise RuntimeError(f"ffmpeg card render failed: {name}")


def extract_segment(name: str, start: float, end: float, target_dur: float,
                    source: Path, out_path: Path) -> None:
    src_dur = end - start
    speed = src_dur / target_dur
    pts_factor = 1.0 / speed
    print(f"  {name}: {src_dur:.0f}s → {target_dur:.1f}s  ({speed:.2f}x)"
          f"  [{source.name}]")
    result = subprocess.run(
        [
            "ffmpeg", "-y",
            "-ss", str(start), "-to", str(end),
            "-i", str(source),
            "-vf", f"setpts={pts_factor:.6f}*PTS,fps=30",
            "-an",
            "-c:v", "libx264", "-preset", "fast", "-crf", "20",
            "-pix_fmt", "yuv420p",
            str(out_path),
        ],
        capture_output=True, text=True,
    )
    if result.returncode != 0:
        print(f"  [FAIL]\n{result.stderr[-400:]}", file=sys.stderr)
        raise RuntimeError(f"ffmpeg segment extraction failed: {name}")


def concat_segments(concat_file: Path, output: Path) -> None:
    result = subprocess.run(
        [
            "ffmpeg", "-y",
            "-f", "concat", "-safe", "0",
            "-i", str(concat_file),
            "-c:v", "copy", "-an",
            str(output),
        ],
        capture_output=True, text=True,
    )
    if result.returncode != 0:
        print(f"[FAIL] concat:\n{result.stderr[-400:]}", file=sys.stderr)
        raise RuntimeError("segment concatenation failed")


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("project_json")
    parser.add_argument("--segments", help="Comma-separated segment names to rebuild")
    args = parser.parse_args()

    project_path = Path(args.project_json)
    project = load_project(project_path)
    root = Path(project["project"]["root_dir"])
    paths = project["paths"]
    source_video = Path(project["source_video"]) if project.get("source_video") else None
    segments_cfg = project.get("segments", [])

    cut_segs = [seg for seg in segments_cfg if not is_card(seg)]
    card_segs = [seg for seg in segments_cfg if is_card(seg)]

    # A project-level source_video is optional now: it is only the fallback for
    # cut segments that do not name their own "source".
    if source_video is not None and not source_video.exists():
        print(f"ERROR: source_video not found: {source_video}", file=sys.stderr)
        return 1
    if source_video is None:
        missing = [seg["name"] for seg in cut_segs if not seg.get("source")]
        if missing:
            print(f"ERROR: no source_video set, and these segments do not define "
                  f'their own "source": {", ".join(missing)}', file=sys.stderr)
            return 1
    if not cut_segs:
        print("ERROR: no footage segments; a project made only of cards has no "
              "frame size to render them at", file=sys.stderr)
        return 1

    try:
        seg_sources = {seg["name"]: resolve_source(seg, root, source_video)
                       for seg in cut_segs}
        card_images = {seg["name"]: resolve_asset(seg["card"], root,
                                                  f'segment "{seg["name"]}" card')
                       for seg in card_segs}
    except RuntimeError as exc:
        print(f"ERROR: {exc}", file=sys.stderr)
        return 1

    # Segments are re-encoded individually but concatenated with stream copy, so
    # every source has to agree on frame size; cards are rendered to match it.
    distinct_sources = sorted({p.resolve() for p in seg_sources.values()})
    dims = {p: probe_wh(p) for p in distinct_sources}
    if len(set(dims.values())) > 1:
        print("ERROR: sources have different frame sizes; concat with stream "
              "copy would produce a broken file:", file=sys.stderr)
        for p, (w, h) in dims.items():
            print(f"  {w}x{h}  {p}", file=sys.stderr)
        return 1
    frame_w, frame_h = next(iter(dims.values()))
    if len(distinct_sources) > 1 or card_segs:
        print(f"Sources: {len(distinct_sources)} file(s), "
              f"{len(card_segs)} card(s), {frame_w}x{frame_h}")

    # With narration disabled, segment timing comes entirely from each segment's
    # own "target_duration", so there is no durations.json to wait for.
    narration_enabled = project.get("narration_enabled", True)
    section_durations: dict[str, float] = {}
    silence_gap = 0.0
    if narration_enabled:
        durations_json = root / paths["durations_json"]
        if not durations_json.exists():
            print("ERROR: durations.json not found. Run /video-edit:narration first, "
                  'or set "narration_enabled": false for a silent project.',
                  file=sys.stderr)
            return 1
        dur_data = json.loads(durations_json.read_text(encoding="utf-8"))
        section_durations = dur_data["sections"]
        silence_gap = dur_data["silence_gap_s"]

    segments_dir = root / paths["segments_dir"]
    segments_dir.mkdir(parents=True, exist_ok=True)

    target_names = set(args.segments.split(",")) if args.segments else None
    # "segments" in dirty means the timing they were cut to is stale -- typically
    # the narration was regenerated, so every target_duration moved. Without this
    # the existing .mp4s are kept and the cut silently desyncs from the audio.
    rebuild_all = target_names is None and "segments" in project.get("dirty", [])
    if rebuild_all:
        print('dirty contains "segments": rebuilding every segment')
    segment_paths: list[Path] = []

    for seg in segments_cfg:
        name = seg["name"]
        out_path = segments_dir / f"{name}.mp4"

        # Resolve target duration: explicit > section-based
        if seg.get("target_duration"):
            target_dur = float(seg["target_duration"])
        elif seg.get("section") and seg["section"] in section_durations:
            target_dur = section_durations[seg["section"]] + silence_gap
        elif is_card(seg):
            print(f'ERROR: card segment "{name}" needs a "target_duration" '
                  f'(or a "section" with a narration duration)', file=sys.stderr)
            return 1
        else:
            target_dur = float(seg["end"]) - float(seg["start"])
            print(f"  WARNING: no target duration for {name}, using source duration")

        should_rebuild = (
            rebuild_all
            or (target_names is not None and name in target_names)
            or not out_path.exists()
        )
        if should_rebuild:
            if out_path.exists():
                out_path.unlink()
            if is_card(seg):
                render_card(name, card_images[name], target_dur,
                            frame_w, frame_h, out_path)
            else:
                extract_segment(name, float(seg["start"]), float(seg["end"]),
                                target_dur, seg_sources[name], out_path)
        else:
            print(f"  [skip] {name}.mp4")

        segment_paths.append(out_path)

    # Write concat list and merge
    concat_file = segments_dir / "concat.txt"
    with open(concat_file, "w", encoding="utf-8") as f:
        for p in segment_paths:
            f.write(f"file '{p.as_posix()}'\n")

    work_dir = root / paths["work_dir"]
    work_dir.mkdir(parents=True, exist_ok=True)
    main_video = work_dir / "main_video_silent.mp4"

    print(f"\nConcatenating {len(segment_paths)} segments...")
    concat_segments(concat_file, main_video)
    dur = probe_duration(main_video)
    print(f"Main video: {main_video.name}  {dur:.1f}s")

    project["state"]["segments"] = "done"
    project.setdefault("dirty", [])
    if "segments" in project["dirty"]:
        project["dirty"].remove("segments")
    save_project(project_path, project)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
