#!/usr/bin/env python
"""Export which frames SAM 3 (alone, no MEMOIR) found the target in, for the "SAM 3 reads now" layer of
"Inside the memory".

  export_sam3_masks.py [--pred DIR] [--video sav_030268] [--obj 1] [--out static/data/sgm/sam3.json]

Reads   <pred>/<video>/<obj:03d>/<frame:05d>.png   SAM 3's own per-frame output masks (native ablation run)
Writes  static/data/sgm/sam3.json                 {"video", "object", "num_frames", "K", "found": [[a, b], ...]}

`found` lists the runs of frames (inclusive) whose mask is non-empty. The page uses it to approximate SAM 3's
native memory at frame t (Proposition 1 of the paper): frame 0 plus the K = 6 most recent frames of O_t, where O_t
holds frame t-1 always and every earlier frame whose prediction passed SAM 3's selection; "passed selection" is
approximated by "the output mask is non-empty".

The page follows object 1, the dancer of Fig. 1 (static/data/sgm/index.json "object": 1; tools/trace/README.md).
Only numpy and Pillow are needed; a few seconds on one core.
"""

from __future__ import annotations

import argparse
import json
from pathlib import Path

import numpy as np
from PIL import Image

PRED = "/work/u2045749/MEMOIR-cvpr/output/cvpr/ablations/native/sav_val/pred"
REPO = Path(__file__).resolve().parents[2]


def main() -> None:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--pred", default=PRED)
    ap.add_argument("--video", default="sav_030268")
    ap.add_argument("--obj", type=int, default=1)
    ap.add_argument("--out", default=str(REPO / "static/data/sgm/sam3.json"))
    a = ap.parse_args()

    idx = json.loads((REPO / "static/data/sgm/index.json").read_text())
    assert idx["video"] == a.video and idx["object"] == a.obj, (idx["video"], idx["object"])
    d = Path(a.pred) / a.video / f"{a.obj:03d}"
    files = sorted(d.glob("*.png"))
    n = idx["num_frames"]
    assert len(files) == n, (len(files), n)
    found = []
    for t in range(n):
        m = np.asarray(Image.open(d / f"{t:05d}.png"))
        found.append(bool((m > 0).any()))
    runs, s = [], None
    for t, ok in enumerate(found + [False]):
        if ok and s is None:
            s = t
        elif not ok and s is not None:
            runs.append([s, t - 1])
            s = None
    out = {"video": a.video, "object": a.obj, "num_frames": n, "K": 6,
           "source": "SAM 3 output masks (native ablation run); found = non-empty mask", "found": runs}
    Path(a.out).write_text(json.dumps(out, separators=(",", ":")) + "\n")
    print(f"{a.out}: {sum(found)} of {n} frames with a non-empty mask, runs {runs}")


if __name__ == "__main__":
    main()
