/*
 * Clips shown in the "Video results" player. Edit this list to add, remove or reorder videos.
 *
 * Per clip:
 *   id        short name, also the file stem: static/videos/<id>.mp4 (SAM 3 left, SAM 3 + MEMOIR right)
 *   title     card title
 *   desc      one sentence under the title (optional)
 *   dataset   benchmark + split, shown as a chip
 *   duration  length of the video files in seconds (used to draw the timeline before the videos load)
 *   absent    [[start, end], ...] seconds where the target is out of view (ground truth empty). Only a fallback:
 *             the player uses the spans computed from the ground truth in clip_scores.js (tools/make_clip_scores.py),
 *             in the time of the video FILE
 *   marks     frames to flag on the timeline: { t: seconds, sam3: per-frame J, memoir: per-frame J }
 *   speed     playback speed-up of the exported video (default 1); the card shows real-time absence
 *   src       override the video path if it does not follow the <id>.mp4 pattern
 *   size      [width, height] of the video in pixels (lays out the player before the video has loaded)
 *   inside    optional: this video is the one replayed in "Inside the memory"; a button jumps there, to the
 *             jump target of this name (static/js/sgm/app.js, JUMPS)
 *
 * The two videos of a clip must have the same length and frame rate; they are played in lock-step.
 *
 * The clips below were picked from the paper runs (SAM 3 native vs. SAM 3 + MEMOIR) with the per-frame
 * scores computed against the ground truth: every return marked here is one where SAM 3 scores J = 0.00.
 * Marks sit on annotated frames; their J values are the ones in clip_scores.js, computed from the masks the videos show; tools/VIDEOS.md has the commands that render the
 * videos (the script prints the same numbers).
 */
window.MEMOIR_CLIPS = [
  {
    id: "sav-030268",
    size: [1092, 960],
    title: "Back on the dance floor after 8 s",
    desc: "The paper's Fig. 1 video. When the person returns, SAM 3's recent memory holds only stale frames from the exit; MEMOIR retrieves earlier views.",
    dataset: "SA-V val",
    duration: 21.92,
    absent: [[8.2, 16.2]],
    marks: [{ t: 16.667, sam3: 0.00, memoir: 0.93 }],
    inside: "target_returns"     // also replayed in "Inside the memory": its jump button of that name
  },
  {
    id: "lvos-EWCZAcdt",
    size: [1612, 450],
    speed: 3,
    title: "A skateboard, 41 s out of view",
    desc: "The paper's Fig. 5 video, a parking garage at 3×. After the long absence, and again at two later returns, SAM 3 loses the board.",
    dataset: "LVOSv2 val",
    duration: 40.06,
    absent: [[2.6, 16.33], [35.43, 36.57], [37.6, 38.73]],
    marks: [{ t: 19.944, sam3: 0.00, memoir: 0.86 }, { t: 38.889, sam3: 0.00, memoir: 0.89 }]
  },
  {
    id: "lvos-o6HCvWAH",
    size: [1612, 450],
    speed: 2,
    title: "A red double-decker bus",
    desc: "Filmed from another bus at dusk, 2×. SAM 3 never recovers after this 4.7 s absence (video J 0.40); MEMOIR does (0.96).",
    dataset: "LVOSv2 val",
    duration: 12.58,
    absent: [[3.9, 6.25]],
    marks: [{ t: 6.5, sam3: 0.00, memoir: 0.98 }]
  },
  {
    id: "lvos-nfcT3owb",
    size: [1612, 450],
    speed: 2,
    title: "One white koi among look-alikes",
    desc: "A koi pond at night, 2×. The fish leaves the view twice within 30 s; each time MEMOIR finds the same one again.",
    dataset: "LVOSv2 val",
    duration: 17.58,
    absent: [[2.15, 5.65], [12.5, 15.65]],
    marks: [{ t: 5.833, sam3: 0.00, memoir: 0.94 }, { t: 15.833, sam3: 0.00, memoir: 0.99 }]
  },
  {
    id: "sav-012436",
    size: [1092, 954],
    title: "A calf back after 6 s",
    desc: "A small black calf in a village lane leaves the view for 6 s near the end of the video.",
    dataset: "SA-V val",
    duration: 18.92,
    absent: [[11.7, 17.7]],
    marks: [{ t: 18.167, sam3: 0.00, memoir: 0.88 }]
  },
  {
    id: "sav-051343",
    size: [1092, 972],
    title: "The right arm among many dancers",
    desc: "A night festival dance; the target is one dancer's arm. At both returns SAM 3 has no mask or the wrong arm (video J 0.36 vs. 0.85).",
    dataset: "SA-V val",
    duration: 22.54,
    absent: [[8.3, 10.8], [12.0, 16.7]],
    marks: [{ t: 11.333, sam3: 0.00, memoir: 0.85 }, { t: 17.0, sam3: 0.00, memoir: 0.90 }]
  }
];
