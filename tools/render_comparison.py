#!/usr/bin/env python3
"""Render the SAM 3 / SAM 3 + MEMOIR video pair for the "Video results" player.

Reads the JPEG frames of one benchmark video and the prediction PNGs written by the MEMOIR
evaluator (palette PNG with one index per object, as for DAVIS / YouTube-VOS / MOSE / LVOS,
or SA-V's one folder of binary PNGs per object), overlays the masks, and writes

    static/videos/<id>.mp4

one video with SAM 3 on the left and SAM 3 + MEMOIR on the right (a GAP-px strip in the page colour between
them), then prints the clips.js entry for it.

Example (LVOSv2, 6 fps annotations, keep 60-130 s, play at 2x):

    python tools/render_comparison.py --id lvos-garage \
        --frames  /data/LVOSv2/valid/JPEGImages/<video> \
        --sam3    /runs/sam3_baseline/lvosv2_val/<video> \
        --memoir  /runs/sam3_memoir/lvosv2_val/<video> \
        --fps 6 --start 60 --end 130 --speed 2 \
        --absent 72.8-114.2 --mark 124.7:0.00:0.88

Requirements: numpy, pillow, imageio-ffmpeg (pip install numpy pillow imageio-ffmpeg).
"""
import argparse
import json
import os
import subprocess
import sys

import numpy as np
from PIL import Image

# object colours: blue first (as in the paper's figures), then distinct hues
PALETTE = np.array([
    [37, 99, 235], [236, 72, 153], [234, 179, 8], [16, 185, 129], [139, 92, 246],
    [249, 115, 22], [6, 182, 212], [244, 63, 94], [132, 204, 22], [168, 85, 247],
], dtype=np.float32)


def ffmpeg_exe():
    try:
        import imageio_ffmpeg
        return imageio_ffmpeg.get_ffmpeg_exe()
    except ImportError:
        return "ffmpeg"


def list_frames(d):
    exts = (".jpg", ".jpeg", ".png")
    return sorted(f for f in os.listdir(d) if f.lower().endswith(exts))


def load_mask(pred_dir, stem, shape, objs=None):
    """Return an int array (0 = background, k = object k) or None if there is no prediction.

    objs: optional list of object ids to keep (palette index, or SA-V object folder number)."""
    p = os.path.join(pred_dir, stem + ".png")
    if os.path.isfile(p):
        m = np.array(Image.open(p))
        if m.ndim == 3:  # RGB-encoded mask: map unique colours to indices
            flat = m.reshape(-1, m.shape[2])
            _, inv = np.unique(flat, axis=0, return_inverse=True)
            m = inv.reshape(m.shape[:2])
        m = m.astype(np.int32)
        if objs:
            keep = np.zeros_like(m)
            for k, o in enumerate(objs, 1):
                keep[m == o] = k
            m = keep
        return m
    # SA-V layout: <pred_dir>/<obj_id>/<frame>.png, one binary mask per object
    subs = sorted(s for s in os.listdir(pred_dir) if os.path.isdir(os.path.join(pred_dir, s)))
    if objs:
        subs = [s for o in objs for s in subs if s.isdigit() and int(s) == o]
    if not subs:
        return None
    out = None  # masks are at source resolution; overlay() resizes them to the output frame
    for k, s in enumerate(subs, 1):
        q = os.path.join(pred_dir, s, stem + ".png")
        if os.path.isfile(q):
            b = np.array(Image.open(q).convert("L")) > 0
            if out is None:
                out = np.zeros(b.shape, np.int32)
            out[b] = k
    return out


def overlay(img, mask, alpha):
    a = img.astype(np.float32)
    if mask is None:
        return img
    if mask.shape != a.shape[:2]:
        mask = np.array(Image.fromarray(mask.astype(np.uint8)).resize((a.shape[1], a.shape[0]), Image.NEAREST)).astype(np.int32)
    for k in np.unique(mask):
        if k == 0:
            continue
        sel = mask == k
        c = PALETTE[(k - 1) % len(PALETTE)]
        a[sel] = a[sel] * (1 - alpha) + c * alpha
        # 2 px white boundary
        edge = sel & ~(np.roll(sel, 1, 0) & np.roll(sel, -1, 0) & np.roll(sel, 1, 1) & np.roll(sel, -1, 1))
        edge |= np.roll(edge, 1, 0) | np.roll(edge, 1, 1)
        a[edge & sel] = 255
    return a.clip(0, 255).astype(np.uint8)


GAP = 12                     # px between the two panels; static/js/main.js uses the same value
GAP_RGB = (250, 248, 244)    # page background (--paper), so the panels read as two cards


def open_writer(path, w, h, fps, crf, gop, maxrate):
    # A keyframe every `gop` seconds at fixed positions (no scene-cut keyframes): seeking or scrubbing in the
    # browser decodes at most `gop` seconds of frames.
    k = max(1, round(fps * gop))
    cmd = [ffmpeg_exe(), "-loglevel", "error", "-y", "-f", "rawvideo", "-pix_fmt", "rgb24",
           "-s", f"{w}x{h}", "-r", f"{fps:.6f}", "-i", "-", "-an", "-c:v", "libx264", "-preset", "slow",
           "-crf", str(crf), "-maxrate", f"{maxrate}M", "-bufsize", f"{2 * maxrate}M", "-profile:v", "high", "-g", str(k), "-keyint_min", str(k), "-sc_threshold", "0",
           "-pix_fmt", "yuv420p", "-movflags", "+faststart", path]
    return subprocess.Popen(cmd, stdin=subprocess.PIPE)


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--id", required=True, help="clip id; also the output file stem")
    ap.add_argument("--frames", required=True, help="folder of the video's JPEG frames")
    ap.add_argument("--sam3", required=True, help="SAM 3 prediction folder of this video")
    ap.add_argument("--memoir", required=True, help="SAM 3 + MEMOIR prediction folder of this video")
    ap.add_argument("--fps", type=float, required=True, help="frame rate of the frame folder (source seconds = index / fps)")
    ap.add_argument("--start", type=float, default=0.0, help="first second to keep (source time)")
    ap.add_argument("--end", type=float, default=None, help="last second to keep (source time)")
    ap.add_argument("--speed", type=float, default=1.0, help="playback speed-up of the exported video")
    ap.add_argument("--stride", type=int, default=1, help="keep every n-th frame")
    ap.add_argument("--width", type=int, default=None,
                    help="width of one panel in pixels (height follows); default 800 for landscape, 540 for portrait")
    ap.add_argument("--obj", type=int, action="append", default=None, help="only draw this object id (repeatable); default: all objects")
    ap.add_argument("--alpha", type=float, default=0.55, help="mask opacity")
    ap.add_argument("--crf", type=int, default=26, help="x264 quality (lower = better, larger)")
    ap.add_argument("--maxrate", type=float, default=1.5,
                    help="bitrate cap in Mbit/s (capped CRF); noisy, high-motion scenes otherwise peak at 4 Mbit/s and "
                         "stall on slower connections")
    ap.add_argument("--gop", type=float, default=1.0, help="seconds between keyframes (short = fast seeking)")
    ap.add_argument("--absent", action="append", default=[], help="source-time interval when the target is out of view, e.g. 72.8-114.2 (repeatable)")
    ap.add_argument("--mark", action="append", default=[], help="scored frame t[:J_sam3:J_memoir] in source time, e.g. 124.7:0.00:0.88 (repeatable)")
    ap.add_argument("--out", default=os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "static", "videos"))
    args = ap.parse_args()

    names = list_frames(args.frames)
    if not names:
        sys.exit(f"no frames in {args.frames}")
    idx = [i for i in range(0, len(names), args.stride)
           if i / args.fps >= args.start and (args.end is None or i / args.fps <= args.end)]
    if not idx:
        sys.exit("no frames in the requested time window")

    first = Image.open(os.path.join(args.frames, names[idx[0]])).convert("RGB")
    pw = args.width or (540 if first.height > first.width else 800)
    w = pw - pw % 2
    h = int(round(first.height * w / first.width / 2)) * 2
    out_fps = args.fps * args.speed / args.stride
    os.makedirs(args.out, exist_ok=True)
    # One video per clip, SAM 3 left and SAM 3 + MEMOIR right: the two results can never drift apart, and the
    # browser decodes and downloads a single stream.
    path = os.path.join(args.out, f"{args.id}.mp4")
    writer = open_writer(path, 2 * w + GAP, h, out_fps, args.crf, args.gop, args.maxrate)
    canvas = np.empty((h, 2 * w + GAP, 3), np.uint8)
    canvas[:, w:w + GAP] = GAP_RGB

    for n, i in enumerate(idx):
        stem = os.path.splitext(names[i])[0]
        img = np.array(Image.open(os.path.join(args.frames, names[i])).convert("RGB").resize((w, h), Image.BILINEAR))
        canvas[:, :w] = overlay(img, load_mask(args.sam3, stem, (h, w), args.obj), args.alpha)
        canvas[:, w + GAP:] = overlay(img, load_mask(args.memoir, stem, (h, w), args.obj), args.alpha)
        writer.stdin.write(canvas.tobytes())
        if n % 100 == 0:
            print(f"\r{n + 1}/{len(idx)} frames", end="", flush=True)
    writer.stdin.close()
    writer.wait()
    print(f"\rwrote {len(idx)} frames at {out_fps:g} fps, {2 * w + GAP}x{h}: {path}")

    # clips.js entry, times converted to the exported video's own clock
    t0 = idx[0] / args.fps
    conv = lambda t: round((t - t0) / args.speed, 2)
    absent = []
    for a in args.absent:
        s, e = (float(x) for x in a.split("-"))
        absent.append([conv(s), conv(e)])
    marks = []
    for m in args.mark:
        parts = m.split(":")
        k = {"t": conv(float(parts[0]))}
        if len(parts) == 3:
            k["sam3"], k["memoir"] = float(parts[1]), float(parts[2])
        marks.append(k)
    entry = {"id": args.id, "size": [2 * w + GAP, h], "title": "TODO", "desc": "TODO", "dataset": "TODO",
             "duration": round(len(idx) / out_fps, 2), "absent": absent, "marks": marks}
    print("\nAdd to static/js/clips.js:\n  " + json.dumps(entry, ensure_ascii=False) + ",")
    if args.speed != 1:
        print(f"(times are in the exported video's clock: source time minus {t0:g} s, divided by {args.speed:g})")


if __name__ == "__main__":
    main()
