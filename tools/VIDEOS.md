# Rendering the comparison videos

The six clips in `static/js/clips.js` come from two benchmark splits. The predictions of both runs are still
on disk; only the JPEG frames have to be downloaded again.

| Clip id | Video | Object | Split | Window | Speed |
|---|---|---|---|---|---|
| `sav-030268` | `sav_030268` | 1 | SA-V val | full (21.9 s, 24 fps) | 1× |
| `sav-012436` | `sav_012436` | 0 | SA-V val | full (18.9 s) | 1× |
| `sav-051343` | `sav_051343` | 0 | SA-V val | full (22.5 s) | 1× |
| `lvos-EWCZAcdt` | `EWCZAcdt` | 2 | LVOSv2 val | 65–185 s (6 fps) | 3× |
| `lvos-o6HCvWAH` | `o6HCvWAH` | 1 | LVOSv2 val | 100–125 s | 2× |
| `lvos-nfcT3owb` | `nfcT3owb` | 1 | LVOSv2 val | 80–115 s | 2× |

## 1. Download only what is needed

| Split | Source | Keep after extracting |
|---|---|---|
| SA-V val | `sav_val.tar` from <https://ai.meta.com/datasets/segment-anything-video-downloads/> (links are generated after accepting the license; about 16 GB) | `sav_val/JPEGImages_24fps/{sav_030268,sav_012436,sav_051343}` |
| LVOSv2 val | "Eval" Google Drive / Baidu link on <https://github.com/lingyihongfd/lvos> | `valid/JPEGImages/{EWCZAcdt,o6HCvWAH,nfcT3owb}` |

Extract only those folders, then delete the archives (paths inside the archives may differ slightly: list
them first with `tar -tf sav_val.tar | head` / `unzip -l valid.zip | head`):

```bash
mkdir -p ~/memoir_frames && cd ~/memoir_frames
tar -xf sav_val.tar --wildcards 'sav_val/JPEGImages_24fps/sav_030268/*' \
    'sav_val/JPEGImages_24fps/sav_012436/*' 'sav_val/JPEGImages_24fps/sav_051343/*' && rm sav_val.tar
unzip -q valid.zip 'valid/JPEGImages/EWCZAcdt/*' 'valid/JPEGImages/o6HCvWAH/*' \
    'valid/JPEGImages/nfcT3owb/*' && rm valid.zip
```

## 2. Render

```bash
pip install numpy pillow imageio-ffmpeg
F=~/memoir_frames
OURS=/work/u2045749/Memory-Framework-for-Video-Object-Segmentation/output/SAM3Graph
SAM3=/work/u2045749/MEMOIR-cvpr/output/cvpr/ablations/native
R="python tools/render_comparison.py"

$R --id sav-030268 --obj 1 --fps 24 --frames $F/sav_val/JPEGImages_24fps/sav_030268 \
   --sam3 $SAM3/sav_val/pred/sav_030268 --memoir $OURS/sav_val/sav_030268 \
   --absent 8.2-16.2 --mark 16.7:0.00:0.93
$R --id sav-012436 --obj 0 --fps 24 --frames $F/sav_val/JPEGImages_24fps/sav_012436 \
   --sam3 $SAM3/sav_val/pred/sav_012436 --memoir $OURS/sav_val/sav_012436 \
   --absent 11.7-17.7 --mark 18.2:0.00:0.88
$R --id sav-051343 --obj 0 --fps 24 --frames $F/sav_val/JPEGImages_24fps/sav_051343 \
   --sam3 $SAM3/sav_val/pred/sav_051343 --memoir $OURS/sav_val/sav_051343 \
   --absent 8.3-10.8 --absent 12.0-16.7 --mark 11.3:0.00:0.85 --mark 17.0:0.00:0.90

$R --id lvos-EWCZAcdt --obj 2 --fps 6 --start 65 --end 185 --speed 3 --frames $F/valid/JPEGImages/EWCZAcdt \
   --sam3 $SAM3/lvosv2/pred/EWCZAcdt --memoir $OURS/lvosv2/EWCZAcdt \
   --absent 72.8-114.0 --absent 171.3-174.7 --absent 177.8-181.2 --mark 124.7:0.00:0.88 --mark 181.7:0.00:0.90
$R --id lvos-o6HCvWAH --obj 1 --fps 6 --start 100 --end 125 --speed 2 --frames $F/valid/JPEGImages/o6HCvWAH \
   --sam3 $SAM3/lvosv2/pred/o6HCvWAH --memoir $OURS/lvosv2/o6HCvWAH \
   --absent 107.8-112.5 --mark 113.0:0.00:0.99
$R --id lvos-nfcT3owb --obj 1 --fps 6 --start 80 --end 115 --speed 2 --frames $F/valid/JPEGImages/nfcT3owb \
   --sam3 $SAM3/lvosv2/pred/nfcT3owb --memoir $OURS/lvosv2/nfcT3owb \
   --absent 84.3-91.3 --absent 105.0-111.3 --mark 91.8:0.00:0.93 --mark 111.8:0.00:0.99
```

Notes:
- LVOSv2 frames and predictions are every 5th frame of the 30 fps source (6 fps), named `00000001`, `00000006`, ...;
  the script pairs frames and masks by file name, so `--fps 6` gives the right seconds.
- SA-V predictions cover all 24 fps frames, so the SA-V clips play smoothly at 1×.
- Each command prints the `clips.js` entry; its `duration` should match the one already in `static/js/clips.js`. If
  it differs slightly, copy the printed value.
- Then regenerate the scores from the same masks: `python tools/make_clip_scores.py` (paths and cuts at its top, the
  same as above). It writes `static/js/clip_scores.js`: per-frame J against the ground truth, the out-of-view spans
  (the player uses these, not `absent` in `clips.js`), and the size of any false mask while the target is away.
  Keep each mark in `clips.js` on an annotated frame, with the J values of that frame.
- Check that each video is under about 10 MB; raise `--crf` (e.g. 28) or lower `--width` (panel width) if not.
- The renderer writes one side-by-side video per clip (`static/videos/<id>.mp4`) with a keyframe every 1 s (`--gop`), so seeking never decodes more than a second of video. The bitrate is capped at 1.5 Mbit/s (`--maxrate`): with plain CRF the noisy SA-V clips (dancers at night, the calf) peaked at 3.9 and 4.1 Mbit/s and stuttered on slower connections. Add `size: [w, h]` to the clip's `clips.js` entry (the renderer prints the frame size).

## Hero loop

`static/videos/hero.mp4` is 14.0–19.5 s of `sav-030268.mp4` (the dancer returns at 16.2 s), cropped to the middle half
of its height, and `static/images/hero-poster.jpg` is its frame at 3.6 s. With ffmpeg (e.g. the one in
`imageio-ffmpeg`):

```bash
ffmpeg -ss 14.0 -i static/videos/sav-030268.mp4 -t 5.5 -an -vf "crop=1092:480:0:144" \
  -c:v libx264 -profile:v high -pix_fmt yuv420p -crf 24 -maxrate 1.2M -bufsize 2.4M \
  -g 24 -keyint_min 24 -sc_threshold 0 -movflags +faststart static/videos/hero.mp4
ffmpeg -ss 3.6 -i static/videos/hero.mp4 -frames:v 1 -q:v 4 static/images/hero-poster.jpg
```

If you change the cut, update `BACK` (seconds into the loop at which the target returns) in the hero block of
`static/js/main.js`.

## Where the clips come from

Picked from the per-frame scores of the paper runs, computed against the ground truth before the data was removed:
`output/investigation/analysis/mose/perframe/<split>_SAM3Graph.npz` (MEMOIR) and
`output/investigation/analytics/perframe/<split>_SAM3native.npz` (SAM 3). Selection rule: the target is out of
view for at least 2 s, and over the first 3 s after its return SAM 3 averages J ≤ 0.35 while MEMOIR averages
J ≥ 0.7. That gives 24 events (12 LVOSv2, 7 SA-V val, 5 SA-V test); the six above are among the clearest.

Frames used for the rendered videos are in `/work/u2045749/memoir_frames/` (SA-V val: `sav_val/`, LVOSv2 val:
`valid/`, about 1 GB in total). SA-V val was streamed once from the signed tar URL and only these folders were
kept; LVOSv2 val members were fetched individually from the official Google Drive `valid.zip` with HTTP range
requests. The SA-V absence intervals and marks above were checked against the ground-truth annotations.
