/*
 * Clips shown in the "Video results" player. Edit this list to add, remove or reorder videos.
 *
 * Per clip:
 *   id        short name, also the file stem: static/videos/<id>_sam3.mp4 and <id>_memoir.mp4
 *   title     card title
 *   desc      one sentence under the title (optional)
 *   dataset   benchmark + split, shown as a chip
 *   duration  length of the video files in seconds (used to draw the timeline before the videos load)
 *   absent    [[start, end], ...] seconds where the target is out of view, in the time of the video FILE
 *             (if you trim or speed up the video, convert the times accordingly)
 *   marks     frames to flag on the timeline, e.g. the frame scored in the paper:
 *             { t: seconds, sam3: J of SAM 3, memoir: J of MEMOIR }  (J values optional)
 *   sam3, memoir   override the video paths if they do not follow the <id>_sam3 / <id>_memoir pattern
 *
 * The two videos of a clip must have the same length and frame rate; they are played in lock-step.
 *
 * TODO: the three entries below are the examples from the paper's figures. Check the dataset names and
 * the absence / mark times against the actual videos you export.
 */
window.MEMOIR_CLIPS = [
  {
    id: "lvos-garage",
    title: "Back after 41 s in a parking garage",
    desc: "The target leaves the view for 41 s. SAM 3's recent memory holds no view of it when it returns.",
    dataset: "LVOSv2 val",
    duration: 235,
    absent: [[72.8, 114.2]],
    marks: [{ t: 124.7, sam3: 0.00, memoir: 0.88 }]
  },
  {
    id: "stage-crowd",
    title: "A person returns to a crowded stage",
    desc: "After an 8 s absence SAM 3's memory shows only a shoe; MEMOIR retrieves views stored at 2.7–3.5 s.",
    dataset: "TODO dataset",
    duration: 20,
    absent: [[8.3, 16.3]],
    marks: [{ t: 16.3, sam3: 0.00, memoir: 0.91 }]
  },
  {
    id: "street-van",
    title: "Van versus a red bus",
    desc: "After a long disappearance SAM 3 latches onto a similar distractor; MEMOIR keeps the van.",
    dataset: "TODO dataset",
    duration: 30,
    absent: [],
    marks: []
  }
];
