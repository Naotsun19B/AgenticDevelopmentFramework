"""
video-edit build agent
Assembles the final video:
  title card + main segments (silent) + end card
  + narration (delayed by title card duration)
  + BGM (EQ + zone-based dynamic volume)

Narration is optional: with "narration_enabled": false the timeline is driven by
the rendered segments instead of narration section durations, and the result
carries BGM only -- or no audio track at all when no BGM is configured.

An optional "output" block re-encodes the finished video at a chosen frame size.

Usage:
  python build_agent.py <project.json>
"""
from __future__ import annotations

import json
import re
import subprocess
import sys
from pathlib import Path


def load_project(path: Path) -> dict:
    return json.loads(path.read_text(encoding="utf-8"))


def save_project(path: Path, data: dict) -> None:
    path.write_text(json.dumps(data, ensure_ascii=False, indent=2), encoding="utf-8")


def probe(path: Path, entry: str = "format=duration") -> str:
    r = subprocess.run(
        ["ffprobe", "-v", "error", "-show_entries", entry,
         "-of", "default=noprint_wrappers=1:nokey=1", str(path)],
        capture_output=True, text=True,
    )
    return r.stdout.strip()


def probe_wh(path: Path) -> tuple[int, int]:
    w = probe(path, "stream=width").splitlines()[0]
    h = probe(path, "stream=height").splitlines()[0]
    return int(w), int(h)


def run_ff(args: list[str], label: str) -> None:
    print(f"  {label}")
    result = subprocess.run(args, capture_output=True, text=True, encoding="utf-8",
                            errors="replace")
    if result.returncode != 0:
        print(f"[FAIL] {label}\n{result.stderr[-600:]}", file=sys.stderr)
        raise RuntimeError(f"ffmpeg failed: {label}")


def build_vol_timeline(project: dict, dur_data: dict) -> list[tuple[float, float, float]]:
    """Return (t_start, t_end, volume) segments covering the full video timeline."""
    cards = project["cards"]
    title_dur = cards["title"]["duration_s"]
    end_dur = cards["end"].get("duration_s", 0.0) if cards.get("end", {}).get("image") else 0.0
    sections = project["script"]["sections"]
    sec_durs = dur_data["sections"]
    silence_gap = dur_data["silence_gap_s"]
    zones = project["bgm"]["zones"]

    timeline: list[tuple[float, float, float]] = []
    timeline.append((0.0, title_dur, zones.get("intro", 0.50)))

    t = title_dur
    for idx, section in enumerate(sections):
        name = section["name"]
        sec_dur = sec_durs.get(name, 0.0)
        gap = silence_gap if idx < len(sections) - 1 else 0.0
        zone = section.get("bgm_zone", "narr")
        vol = zones.get(zone, zones.get("narr", 0.10))
        timeline.append((t, t + sec_dur + gap, vol))
        t += sec_dur + gap

    if end_dur > 0:
        timeline.append((t, t + end_dur, zones.get("end", 0.40)))

    return timeline


def normalize_loudness(audio_inputs: list[Path], work_dir: Path,
                       target_i: float, target_tp: float) -> Path:
    """Mix the audio tracks down and bring them to an EBU R128 target.

    Two passes: measure the mix, then correct it with the measured values.
    A single pass would let loudnorm adapt dynamically, which pumps on a
    speech-over-music bed.
    """
    mixed = work_dir / "mixed_audio.wav"
    cmd = ["ffmpeg", "-y"]
    for a in audio_inputs:
        cmd += ["-i", str(a)]
    if len(audio_inputs) > 1:
        taps = "".join(f"[{i}:a]" for i in range(len(audio_inputs)))
        cmd += ["-filter_complex",
                f"{taps}amix=inputs={len(audio_inputs)}:normalize=0:duration=longest[m]",
                "-map", "[m]"]
    cmd += ["-ar", "48000", "-ac", "2", "-c:a", "pcm_s16le", str(mixed)]
    run_ff(cmd, "audio mixdown")

    probe_run = subprocess.run(
        ["ffmpeg", "-hide_banner", "-nostats", "-i", str(mixed),
         "-af", f"loudnorm=I={target_i}:TP={target_tp}:LRA=11:print_format=json",
         "-f", "null", "-"],
        capture_output=True, text=True, encoding="utf-8", errors="replace",
    )
    m = re.search(r"\{[^{}]*\"input_i\".*?\}", probe_run.stderr, re.S)
    if not m:
        print("  WARNING: could not measure loudness, leaving the mix as-is",
              file=sys.stderr)
        return mixed
    stats = json.loads(m.group(0))
    print(f"  measured {stats['input_i']} LUFS / {stats['input_tp']} dBTP"
          f"  -> target {target_i} LUFS / {target_tp} dBTP")

    out = work_dir / "mixed_audio_norm.wav"
    apply_cmd = [
        "ffmpeg", "-y", "-i", str(mixed),
        "-af",
        f"loudnorm=I={target_i}:TP={target_tp}:LRA=11"
        f":measured_I={stats['input_i']}:measured_TP={stats['input_tp']}"
        f":measured_LRA={stats['input_lra']}:measured_thresh={stats['input_thresh']}"
        f":offset={stats['target_offset']}:linear=true:print_format=summary",
        "-ar", "48000", "-ac", "2", "-c:a", "pcm_s16le", str(out),
    ]
    print(f"  loudness normalise to {target_i} LUFS")
    result = subprocess.run(apply_cmd, capture_output=True, text=True,
                            encoding="utf-8", errors="replace")
    if result.returncode != 0:
        print(f"[FAIL] loudness normalise\n{result.stderr[-600:]}", file=sys.stderr)
        raise RuntimeError("ffmpeg failed: loudness normalise")

    # linear=true is a request, not a guarantee: ffmpeg silently falls back to
    # dynamic when the linear gain would breach TP. Dynamic mode re-gains each
    # passage separately, which flattens the bgm zone envelope -- the quiet
    # stretches get the most makeup, so deliberate level choices are undone.
    mode = re.search(r"Normalization Type:\s*(\w+)", result.stderr)
    mode_name = mode.group(1) if mode else "unknown"
    if mode_name.lower() == "linear":
        print(f"  normalisation type: {mode_name} (zone levels preserved)")
    else:
        headroom = float(stats["input_tp"]) + (target_i - float(stats["input_i"]))
        print(f"  WARNING: normalisation type is {mode_name}, not linear. The bgm "
              f"zone envelope will be reshaped: quieter passages receive more "
              f"makeup gain than loud ones.\n"
              f"           linear would need TP >= {headroom:.2f} dBTP, but "
              f"true_peak_db is {target_tp}. Raise output.true_peak_db to about "
              f"{headroom:.1f}, or lower output.loudness_lufs, to keep it linear.",
              file=sys.stderr)
    return out


def build_vol_timeline_silent(project: dict, root: Path, title_dur: float,
                              end_dur: float) -> list[tuple[float, float, float]]:
    """Volume timeline for a project without narration.

    Zones come from each segment's optional "bgm_zone"; the spans come from the
    rendered segment files, which are the only timing that exists here.
    """
    segments_dir = root / project["paths"]["segments_dir"]
    zones = project["bgm"]["zones"]

    timeline: list[tuple[float, float, float]] = [
        (0.0, title_dur, zones.get("intro", 0.50))
    ]
    t = title_dur
    for seg in project.get("segments", []):
        seg_file = segments_dir / f"{seg['name']}.mp4"
        if not seg_file.exists():
            continue
        dur = float(probe(seg_file))
        vol = zones.get(seg.get("bgm_zone", "narr"), zones.get("narr", 0.10))
        timeline.append((t, t + dur, vol))
        t += dur

    if end_dur > 0:
        timeline.append((t, t + end_dur, zones.get("end", 0.40)))

    return timeline


def vol_expr(timeline: list[tuple[float, float, float]], ramp_s: float) -> str:
    """Build additive ffmpeg volume filter expression from timeline."""
    parts: list[str] = []
    for idx, (t0, t1, v) in enumerate(timeline):
        prev_v = timeline[idx - 1][2] if idx > 0 else v
        if idx == 0 or abs(v - prev_v) < 0.001 or ramp_s <= 0:
            parts.append(f"between(t,{t0:.3f},{t1:.3f})*{v:.4f}")
        else:
            ramp_end = min(t0 + ramp_s, t1)
            parts.append(
                f"between(t,{t0:.3f},{ramp_end:.3f})*"
                f"({prev_v:.4f}+({v:.4f}-{prev_v:.4f})*min(1.0,(t-{t0:.3f})/{ramp_s:.3f}))"
            )
            if ramp_end < t1:
                parts.append(f"between(t,{ramp_end:.3f},{t1:.3f})*{v:.4f}")
    return "volume='" + "+".join(parts) + "':eval=frame"


def main() -> int:
    if len(sys.argv) < 2:
        print("Usage: build_agent.py <project.json>", file=sys.stderr)
        return 1

    project_path = Path(sys.argv[1])
    project = load_project(project_path)
    root = Path(project["project"]["root_dir"])
    paths = project["paths"]
    cards = project["cards"]
    bgm_cfg = project["bgm"]

    work_dir = root / paths["work_dir"]
    output_dir = root / paths["output_dir"]
    work_dir.mkdir(parents=True, exist_ok=True)
    output_dir.mkdir(parents=True, exist_ok=True)

    narration_wav = root / paths["narration_wav"]
    durations_json = root / paths["durations_json"]
    main_video_silent = work_dir / "main_video_silent.mp4"
    bgm_file = Path(bgm_cfg["file"]) if bgm_cfg.get("file") else None

    narration_enabled = project.get("narration_enabled", True)

    required = [(main_video_silent, "main_video_silent.mp4")]
    if narration_enabled:
        required += [(narration_wav, "narration.wav"),
                     (durations_json, "durations.json")]
    for f, label in required:
        if not f.exists():
            hint = ""
            if not narration_enabled and label == "main_video_silent.mp4":
                hint = " Run /video-edit:cut first."
            print(f"ERROR: {label} not found at {f}.{hint}", file=sys.stderr)
            return 1

    title_dur = cards["title"]["duration_s"]
    end_image = Path(cards["end"]["image"]) if cards.get("end", {}).get("image") else None
    end_dur = cards["end"].get("duration_s", 10.0) if end_image else 0.0

    if narration_enabled:
        dur_data = json.loads(durations_json.read_text(encoding="utf-8"))
        body_dur = dur_data["total_s"]
    else:
        # No narration to pace against: the cut itself is the body.
        dur_data = None
        body_dur = float(probe(main_video_silent))
    total_dur = title_dur + body_dur + end_dur

    # Probe source dimensions
    w, h = probe_wh(main_video_silent)
    print(f"Source: {w}x{h}  total={total_dur:.0f}s")

    # Title card
    title_image = Path(cards["title"]["image"]) if cards.get("title", {}).get("image") else None
    title_card = work_dir / "title_card.mp4"
    if title_image and title_image.exists():
        run_ff([
            "ffmpeg", "-y", "-loop", "1", "-i", str(title_image),
            "-t", str(title_dur),
            "-vf", f"scale={w}:{h}:force_original_aspect_ratio=disable,setsar=1,fps=30",
            "-c:v", "libx264", "-preset", "fast", "-pix_fmt", "yuv420p",
            str(title_card),
        ], "title card")
    else:
        # Black frame fallback
        run_ff([
            "ffmpeg", "-y", "-f", "lavfi",
            "-i", f"color=c=black:size={w}x{h}:rate=30",
            "-t", str(title_dur),
            "-c:v", "libx264", "-preset", "fast", "-pix_fmt", "yuv420p",
            str(title_card),
        ], "title card (black)")

    # End card
    end_card = work_dir / "end_card.mp4"
    if end_image and end_image.exists() and end_dur > 0:
        run_ff([
            "ffmpeg", "-y", "-loop", "1", "-i", str(end_image),
            "-t", str(end_dur),
            "-vf", f"scale={w}:{h}:force_original_aspect_ratio=disable,setsar=1,fps=30",
            "-c:v", "libx264", "-preset", "fast", "-pix_fmt", "yuv420p",
            str(end_card),
        ], "end card")

    # Concatenate video: title + main + end
    video_parts = [title_card, main_video_silent]
    if end_image and end_card.exists():
        video_parts.append(end_card)

    concat_file = work_dir / "video_concat.txt"
    with open(concat_file, "w", encoding="utf-8") as f:
        for p in video_parts:
            f.write(f"file '{p.as_posix()}'\n")

    combined_video = work_dir / "combined_video.mp4"
    run_ff([
        "ffmpeg", "-y", "-f", "concat", "-safe", "0",
        "-i", str(concat_file),
        "-c:v", "copy",
        str(combined_video),
    ], "video concat")

    # BGM: EQ + zone-based volume envelope
    bgm_processed = work_dir / "bgm_processed.wav"
    if bgm_file and bgm_file.exists():
        timeline = (build_vol_timeline(project, dur_data) if narration_enabled
                    else build_vol_timeline_silent(project, root, title_dur, end_dur))
        v_expr = vol_expr(timeline, bgm_cfg.get("ramp_s", 2.0))
        eq = bgm_cfg.get("eq", "")
        af = f"{eq},{v_expr}" if eq else v_expr
        run_ff([
            "ffmpeg", "-y", "-i", str(bgm_file),
            "-af", af,
            "-t", str(total_dur),
            "-ar", "48000", "-ac", "2", "-c:a", "pcm_s16le",
            str(bgm_processed),
        ], "BGM EQ + volume")
    else:
        print("  WARNING: no BGM file configured, skipping BGM track")

    # Narration: delay by title card duration
    narr_delayed = work_dir / "narration_delayed.wav"
    if narration_enabled:
        delay_ms = int(title_dur * 1000)
        run_ff([
            "ffmpeg", "-y", "-i", str(narration_wav),
            "-af", f"adelay={delay_ms}|{delay_ms},apad=whole_dur={total_dur}",
            "-ar", "48000", "-ac", "1", "-c:a", "pcm_s16le",
            str(narr_delayed),
        ], "narration delay")

    # Optional delivery resize. Done as its own pass so the mux below stays a
    # stream copy regardless of whether a resize was asked for.
    out_cfg = project.get("output") or {}
    out_w, out_h = out_cfg.get("width"), out_cfg.get("height")
    video_src = combined_video
    if out_w or out_h:
        if out_w and out_h:
            scale = f"scale={out_w}:{out_h}"
        elif out_w:
            scale = f"scale={out_w}:-2"
        else:
            scale = f"scale=-2:{out_h}"
        scaled_video = work_dir / "combined_video_scaled.mp4"
        run_ff([
            "ffmpeg", "-y", "-i", str(combined_video),
            "-vf", f"{scale},setsar=1",
            "-an",
            "-c:v", "libx264",
            "-crf", str(out_cfg.get("crf", 23)),
            "-preset", out_cfg.get("preset", "slow"),
            "-pix_fmt", "yuv420p",
            str(scaled_video),
        ], f"delivery resize ({scale})")
        video_src = scaled_video

    # Final combine: video + whichever audio tracks exist
    audio_inputs: list[Path] = []
    if narration_enabled:
        audio_inputs.append(narr_delayed)
    if bgm_file and bgm_processed.exists():
        audio_inputs.append(bgm_processed)

    # Optional loudness normalisation. Without it the delivered loudness is
    # whatever the TTS take happened to produce, so two releases of the same
    # series can land several LU apart. Two-pass: measure, then correct.
    target_lufs = out_cfg.get("loudness_lufs")
    if target_lufs is not None and audio_inputs:
        audio_inputs = [normalize_loudness(
            audio_inputs, work_dir, float(target_lufs),
            float(out_cfg.get("true_peak_db", -1.5)),
        )]

    project_name = project["project"]["name"].replace(" ", "_")
    output_file = output_dir / f"{project_name}-final.mp4"

    cmd = ["ffmpeg", "-y", "-i", str(video_src)]
    for a in audio_inputs:
        cmd += ["-i", str(a)]

    if len(audio_inputs) > 1:
        mix = "".join(f"[{i + 1}:a]" for i in range(len(audio_inputs)))
        cmd += ["-filter_complex",
                f"{mix}amix=inputs={len(audio_inputs)}:normalize=0:duration=longest[amix]",
                "-map", "0:v", "-map", "[amix]"]
        label = "final combine"
    elif audio_inputs:
        cmd += ["-map", "0:v", "-map", "1:a"]
        label = f"final combine ({audio_inputs[0].stem} only)"
    else:
        cmd += ["-map", "0:v", "-an"]
        label = "final combine (silent)"

    cmd += ["-c:v", "copy"]
    if audio_inputs:
        cmd += ["-c:a", "aac", "-b:a", "192k", "-ac", "2"]
    cmd += ["-shortest", str(output_file)]
    run_ff(cmd, label)

    dur = float(probe(output_file))
    size_mb = output_file.stat().st_size // (1024 * 1024)
    print(f"\nDone: {output_file.name}  {dur:.1f}s ({dur/60:.1f} min)  {size_mb} MB")

    project["state"]["build"] = "done"
    project.setdefault("dirty", [])
    if "build" in project["dirty"]:
        project["dirty"].remove("build")
    save_project(project_path, project)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
