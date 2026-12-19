# Updating the project page

Notes for whoever edits the site. Visitors: see the [README](../README.md) or open the
[website](https://cwh555.github.io/MEMOIR-page/).

The site is static (plain HTML, CSS and JavaScript, no build step) and GitHub Pages serves it from the root of
`main`: *Settings → Pages → Deploy from a branch → main / (root)*. A push to `main` is live about a minute later.

## Files

Page order: title and teaser, Abstract, Video results, How it works, Inside the memory, Results, BibTeX. Layout rule:
every figure and the controls that drive it fit one screen height at 1366x657 and at 390x664 (the page itself scrolls
normally); on phones the method steps become a row of chips, and the player legend, Proposition 1 and the rest of the
abstract open on request. Paths below are relative to the repository root.

```text
index.html                 the page
static/css/style.css       styles (palette from the paper's figures)
static/js/clips.js         list of video clips for the "Video results" player  <- edit this
static/js/main.js          hero loop, method carousel (with the region-node, reachability and memory panels), video
                           player, result deck (one chart card at a time), charts and tables, glossary popovers
                           (<span class="gl" data-gl="KEY">), lightbox, BibTeX copy
static/js/clip_scores.js   per-frame J of each clip from the masks it shows (tools/make_clip_scores.py): live score,
                           J strip and out-of-view spans in the player
static/js/memory_curve.js  memory over the longest LVOSv2 video, paper Fig. 3 (tools/make_memory_curve.py)
static/js/granularity.js   one frame cut into frame / grid / region nodes, "Why region nodes?" (tools/make_granularity.py)
static/js/sgm/, static/css/sgm.css   "Inside the memory": 3D replay of MEMOIR's graph memory (ES modules, lazy-loaded)
static/js/vendor/          three.js r170 and OrbitControls (MIT, see three.LICENSE)
static/data/sgm/, static/images/sgm/   trace data and frame thumbnails for that section (tools/trace/export_web.py)
static/images/             figures (cropped from the paper PDF; replace with the source exports for sharper images)
static/videos/             <id>.mp4 per clip (SAM 3 left, SAM 3 + MEMOIR right); hero.mp4, the 5.5 s loop at the top
tools/render_comparison.py renders a clip's side-by-side video from the evaluator's prediction PNGs
tools/trace/               records one MEMOIR run (SLURM GPU job) and exports it for "Inside the memory"
.nojekyll                  serve files as they are (no Jekyll processing)
```

## Preview locally

Serve the folder with a local server that supports HTTP Range requests, for example `npx http-server`
(Python's `http.server` does not, so videos will not seek with it). Opening `index.html` from `file://`
works for everything except "Inside the memory", whose ES modules and data files need a server.

## Assets

| File | Content | Status |
|---|---|---|
| `static/images/teaser.jpg` | Fig. 1, MEMOIR vs. SAM 3 at reappearance, the figure at the top | cropped from PDF |
| `static/videos/hero.mp4`, `static/images/hero-poster.jpg` | small loop of the same return beside the TL;DR, cut from `sav-030268.mp4` | see `tools/VIDEOS.md` |
| `static/images/og.jpg` | 1200×630 link preview (title over the hero frame) | generated |
| `static/images/granularity.jpg` | frame 72 of SA-V `sav_030268` with the tracked mask | `tools/make_granularity.py` |
| `static/images/overview.jpg` | Fig. 2, method overview | cropped from PDF |
| `static/images/sgm.jpg` | Fig. 4, structured graph memory | cropped from PDF |
| `static/images/retrieval.jpg` | Fig. 5, QCGR at reappearance (LVOSv2) | cropped from PDF |
| `static/videos/<id>.mp4` | side-by-side comparison video, one per clip in `clips.js` | done, see `tools/VIDEOS.md` |

A missing image or video shows a placeholder naming the expected path.

### Videos

Per clip, one MP4 file:
H.264, `yuv420p`, no audio, `+faststart`, one video per clip with both results side by side (SAM 3 left, SAM 3 + MEMOIR right, a 12 px strip in the page colour between them; `GAP` in `tools/render_comparison.py` and `static/js/main.js` must match), panels 800 px wide (landscape) or 540 px (portrait), a keyframe every 1 s at fixed positions, bitrate capped at 1.5 Mbit/s (`--maxrate`; noisy SA-V scenes otherwise peak near 4 Mbit/s and stall on slower connections), ideally under 5 MB each. The player downloads a clip completely before playing it. A single video keeps the two results in sync by construction; the "SAM 3" and "MEMOIR" layouts crop it
(trim long videos or speed them up). `tools/render_comparison.py` produces exactly this from the frame
folder and the two prediction folders, and prints the matching `clips.js` entry:

```bash
pip install numpy pillow imageio-ffmpeg
python tools/render_comparison.py --id lvos-garage \
    --frames <LVOSv2>/valid/JPEGImages/<video> \
    --sam3   <sam3 run>/<video> --memoir <memoir run>/<video> \
    --fps 6 --start 60 --end 130 --speed 2 \
    --absent 72.8-114.2 --mark 124.7:0.00:0.88
```

Times in `clips.js` (`absent`, `marks`, `duration`) are in the exported video's own clock; the script converts them.

## Cache busting

GitHub Pages lets browsers cache files for 10 minutes. `index.html` loads the CSS and JS with a `?v=<timestamp>`
suffix; bump it whenever those files change (e.g. `sed -i -E 's/\?v=[0-9]+/?v='$(date +%Y%m%d%H%M)'/g' index.html`)
so visitors get the new files immediately. A hard reload (Cmd+Shift+R) also bypasses the cache.


## Search engines

`index.html` carries a canonical URL, schema.org `ScholarlyArticle` data (JSON-LD) and Google Scholar style
`citation_*` tags; `sitemap.xml` lists the page. The paper links to OpenReview (hero button, `citation_pdf_url`, `sameAs` in the JSON-LD). When the code or an arXiv
version becomes public: add it to the hero buttons and to `sameAs`, and update `<lastmod>` in
`sitemap.xml`. Google Search Console (URL-prefix property `https://cwh555.github.io/MEMOIR-page/`) verifies with the
HTML file it offers, placed in the repository root next to `index.html`.
