# MEMOIR run tracer (for the memory-building visualization)

Records one MEMOIR run (SAM 3 + graph memory, release code at `/work/u2045749/MEMOIR`)
on one SA-V clip into `trace.json` + `trace.bin`. The MEMOIR code is **not modified**:
`trace_run.py` imports the unchanged evaluator (`src.graph_memory.evaluation.sam3_video.main`)
and runs it in-process with `--workers 1`. The single-worker path never spawns a process, so the
runtime patches are live where the tracker runs. Every recorded quantity comes from wrapping
functions and methods at runtime; `meta.patched` lists all 34 of them.

| file | purpose |
|---|---|
| `trace_run.py` | `run` (traced evaluation, SLURM GPU job only) and `selftest` (CPU-only checks) |
| `trace_kernels.py` | logging copies of the FGAL numba kernels and the replay helpers |
| `read_trace.py` | loads a trace, prints a per-frame summary; `--check` replays everything |
| `trace.sbatch` | SLURM job (account mst113264, partition 8gpus, 1 GPU, 12 min; `dev` rejects this account with QOSMinGRES) |

## Running

```bash
cd /work/u2045749/MEMOIR-page/tools/trace
# light check on the login node (single thread, about 5 s)
OMP_NUM_THREADS=1 NUMBA_NUM_THREADS=1 nice -n 19 /work/u2045749/env/venv/bin/python trace_run.py selftest --quick
# the page uses SA-V val sav_030268, object 1 (the Fig. 1 dancer), paper configuration: about 2.5 min of GPU
VIDEO=sav_030268 OBJ=1 sbatch trace.sbatch paper
/work/u2045749/env/venv/bin/python read_trace.py /work/u2045749/memoir_trace/sav_030268_paper --check
# then export it for the page (CPU, about 20 s)
OMP_NUM_THREADS=1 nice -n 19 /work/u2045749/env/venv/bin/python export_web.py
```

The "SAM 3 reads now" layer of the 3D view (frame 0 plus the K = 6 most recent frames SAM 3's own memory keeps,
Proposition 1 of the paper) comes from SAM 3's output masks of the same video and object, not from the trace:
```bash
nice -n 19 /work/u2045749/env/venv/bin/python export_sam3_masks.py   # writes static/data/sgm/sam3.json
```
It lists the frames where SAM 3 alone found the target (non-empty mask), which approximates the frames whose
prediction passed SAM 3's memory selection; the page labels the layer as estimated from the masks.

**Playback speeds** in the 3D section: the labels 0.5x to 8x each play at twice their value
(`RATE` in `static/js/sgm/app.js`), so the default "2x" runs the beats at 4 times their listed durations.

**Guided tour.** It starts from the prompt over the 3D view (shown until the visitor uses the app), the toolbar
button, any element of the page with the attribute `data-sgm-tour`, or the address `#tour`; the bootstrap at the end
of `index.html` queues such a request until `app.js` has loaded. The prompt's "~N min" is computed from the beats at
the current speed. Finishing, closing or skipping the tour stores `memoir-sgm-tour` in `localStorage`, after which
only the toolbar button offers it (clear that key to see the prompt again). The region tiles of the Seeds to Payload
steps are cut from the same `static/images/sgm/fNNN.jpg` and `regions/cNNN.bin` as the node tooltips: no extra data.

The job runs these steps in order:
1. It exits before any GPU work if the frames, the annotations or the checkpoint are missing.
2. It symlinks only `$VIDEO` (default `sav_029254`) into `$OUT_ROOT/dataset/sav_val/{JPEGImages_24fps,Annotations_6fps}/`,
   which is the layout the evaluator expects.
3. It runs the full CPU `selftest` as a preflight and aborts with `PREFLIGHT FAILED` on any
   mismatch. The preflight also warms the numba cache.
4. It traces `$VIDEO`, object `$OBJ` (default 0), with no warm-up run.
5. It runs `read_trace.py --check` on the result.

Outputs go to `$OUT_ROOT/${VIDEO}_{paper,demo}/{trace.json,trace.bin,eval/,config/}`, where
`OUT_ROOT` defaults to `/work/u2045749/memoir_trace`. `trace_run.py run` refuses to start outside
a SLURM job.

**Capacities.** `--capacity paper` uses the release `method.yaml` unchanged. The page shows only this run
(`sbatch trace.sbatch both` or `demo` also records the reduced-capacity run described next, which the page no
longer uses: on the 526-frame video the paper configuration already evicts every 20 to 25 frames from frame 114).

`--capacity demo` writes a copy of `method.yaml` and `eval.yaml` to `<out>/config/` with smaller
SAM 3 capacities, so that capacity deletion, Anchor absorption and BG token downsampling fire on
a 106-frame clip:
- `target_nodes=60`, `trigger_nodes=80`
- `upper_tokens=62208` (12 frames of tokens), `lower_tokens=46656` (9 frames of tokens)

You can override single values with `--trigger_nodes N` and the other capacity flags. The values
in force are recorded in `meta.capacities_used`.

## Files

`trace.json` is one JSON object. Every large array lives in `trace.bin` and is referenced as
`{"o": byte_offset, "n": element_count, "d": dtype, "s": [shape]?}`:
- `d` is one of `u8 u16 u32 i32 f16 f32`; all arrays are little-endian.
- Every array is 8-byte aligned, so `new Uint16Array(buf, o, n)` works.
- `f16` needs `Float16Array` or a small decoder.

```
{
  version, meta, schema: {node_fields, unit_fields},
  partitions: {"<frame>": Partition},
  graph_events: [GraphEvent],          # apply in order to rebuild the graph at any time
  frames: [Frame],                     # one per tracking frame, sorted by t
  final_graph: {nodes, edges, units, uedges, attached, middle}   # for validation
}
```

### meta
Fields: `video, object, dataset, start_frame, num_frames, frame_names, video_hw [H,W], fps (24),
annotation_fps (6), grid (72), capacity_mode, capacities_used, capacity_override, config`
(the compiled data/retrieval/eval/sam3 sections), `memoir {commit, dirty, describe}, host,
slurm_job, checks {...}, hook_errors [...], partial, wall_s, eval_wall_s, edge_code, mask_codec,
patched [...]`.

`checks` repeats the selftest comparisons on every real call. These counters must be 0:
`fgal_label_mismatch`, `fgal_status_mismatch`, `partition_replay_fail`, `coarsen_mismatch`,
`ppr_log_mismatch`, `ppr_last_iter_mismatch`, `cand_log_mismatch`, `node_region_size_mismatch`,
`payload_lt_token_mismatch`, `payload_native_row_mismatch`, `hook_errors`.

On a mismatch the run keeps going and the method itself is never affected, because every
recording step is wrapped in try/except. `fgal_raw_root_mismatch` only counts different
union-find root ids, which is harmless because the partition is what gets compared.
`partial: true` means the job was cut short (SIGTERM) or crashed; the data recorded so far is
still written.

### Partition (FGAL region partition of one frame)
```
frame, computed_at_t, hw [72,72], fgal_hw [72,72], n_regions, raw_regions,
labels        ref u8/u16 [72*72] region id per cell (row-major); ids are consecutive 0..R-1
merge_codes   ref u16 [M] accepted unions in execution order, edge code (below)
merge_dist    ref f16 [M] corrected average-linkage distance of each union
phase_counts  [n0, n1, n2]: first n0 merges = ordinary pass, next n1 = minimum-size cleanup,
              last n2 = final ordinary pass
coarsen_pairs ref u16 [K*2] (only if the 100-region cap fired) (cell_keep, cell_absorbed)
              representative cells; coarsen_dist ref f16 [K]
params {threshold, size_k, min_size, min_regions}, labels_match_original, replay_ok
```

**Edge code `c`.**
- `cell = c >> 1`, with `cell = row*72 + col`.
- The other cell is `cell + 1` (right edge) when `c & 1 == 0`, and `cell + 72` (down edge)
  otherwise.

Start a union-find from 5184 singletons and replay the unions of `(cell, other)` in order (then
the coarsen pairs). This reproduces `labels` exactly, up to relabelling; `read_trace.py --check`
verifies it.

That replay is the "spreading" animation. The order is FGAL's global edge order (ascending
feature distance), so many small regions grow at once all over the frame, not as one flood
front. The trace holds no per-cell feature values; the distances are per merge.

**Grid to pixels.** SAM 3 resizes every frame to 1008x1008 **without** keeping the aspect ratio.
Cell (r, c) therefore covers pixels `y in [r*H/72, (r+1)*H/72)` and `x in [c*W/72, (c+1)*W/72)`
of the original `H x W` frame (`meta.video_hw`). Compute region centroids from `labels` in cell
units, then scale each axis separately.

### GraphEvent
```
{i, t, kind: "insert" | "manage" | "external", gframe?, current_frame?, conditioning?, <diff>}
diff keys (all optional):
  na / nc  [[node_id, *node_fields]]   nodes added / changed
  nr       [node_id]                   nodes removed
  ea / ec  [[src, dst, type, weight]]  graph edges added / weight changed  (type 0 spatial,
  er       [[src, dst, type]]            1 temporal, 2 similarity; MemoryStructure.edges)
  ua / uc  [[unit_id, *unit_fields]]   storage units added / changed
  ur       [unit_id]
  xa / xc  [[src_unit, dst_unit, weight]]  temporal storage-unit edges (older -> newer)
  xr       [[src_unit, dst_unit]]
  att_a / att_r                         Middle-attached (deleted but still readable) node ids
  middle   [frame...]                   Middle FIFO frames after the event
```

`node_fields` = `frame, region, ntok0, ntok, fg, fg_ratio, unit, parent, parent_score,
ever_linked, carrier, anchor_id, anchor_mem, fg_promoted, fg_tok0, bbox`:
- `frame`: the graph frame, i.e. the image frame id.
- `region`: the region id in `partitions[frame].labels`, so the node's cells are
  `labels == region`.
- `ntok0` / `ntok`: token count at admission / now (`ntok` drops after BG downsampling).
- `unit`: the node's temporal storage unit.
- `parent` / `parent_score`: the accepted temporal match (-1 if none).
- `carrier`: marks a topology-only Anchor carrier (no cells; skip it in the region view).
- `bbox`: the token bbox in grid coordinates.

`unit_fields` = `frame, members, fg (1/0/null = mixed), prev, next, redundancy_processed`.
The prev/next chain of units is a trajectory.

Event kinds:
- `insert`: everything `IncrementalMemoryBuilder.add_frame` does before management: new region
  nodes, spatial and similarity edges, temporal linking into units and unit edges, and Anchor
  carriers for the conditioning frame.
- `manage`: the management transaction of the same `add_frame` (orphans, redundancy, capacity
  deletion, BG downsampling) plus Middle attachment expiry.
- `external`: changes between two `add_frame` calls. Normally there are none, so normally this
  event is absent.

**Insertion lag.** A frame enters the graph only when it leaves the Short FIFO (capacity 1).
Frame `f` is therefore inserted while `before_frame(f+1)` (or later) prepares the next frame, and
the conditioning frame is inserted when the first non-conditioning output arrives.
`frames[t].graph_inserts` lists the graph frames inserted while preparing tracking frame `t`.
`t` (tracking frame) and `gframe` (graph frame) are different numbers.

### Frame (tracking frame t)
```
t, before_frame, provider_active, graph_nodes_at_start, graph_frames_at_start, short_fifo [frames],
graph_frames_processed,
mask ref u32 (RLE), mask_area, obj_score, state {SAM3GraphFrameState fields},
graph_inserts [{gframe, event}],
management [{gframe, current_frame, event (index of the "manage" GraphEvent), counters {...},
             events [...], removed, touched_anchors, real_nodes_before/after, nodes_before,
             tokens_before/after, utility? {ids ref u32, values ref f32}}],
routing {case: warmup|all_unstable|mixed|all_stable, n_regions, stability [per region | null],
         unstable_regions, n_query_tokens_allowed, threshold, history_frames, graph_lt_disabled},
retrieval [ Retrieval ]            # one per provider call (normally exactly one)
```
- The partition of the current frame is `partitions[t]`, computed for routing before tracking
  frame t.
- Mask RLE: row-major over `video_hw`, u32 runs alternating 0/1 and starting with a 0-run.

Management `events` kinds:
- `orphan {nodes}`: nodes that left the latest-protection window without temporal links. This
  runs every frame.
- `redundancy {removed, processed_units, rewind_unit_pairs, affected_keep, sealed_groups,
  affinity_threshold}`: runs whenever node or token pressure is on.
- `capacity {triggered, target_nodes, trigger_nodes, live_nodes_before, live_nodes_after_estimate,
  protected_nodes, removed, unit_scores, ...}`:
  - `unit_scores` is `[[mean node utility, [node ids]]]` in scoring order; a scored unit was
    deleted iff its nodes are in `removed`.
  - `utility` (in the bin) is the full node utility map used for the decision. It is present
    whenever node or token pressure triggered.
- `anchor_absorb {nodes, by_anchor {anchor_id: [node ids]}}`: deleted units fused into their
  trajectory Anchor. This runs inside capacity deletion.
- `token_plan {nodes, tokens_before, tokens_after_estimate}`: one per planning round.
- `token_downsample {rounds [[node, rounds]], window, tokens_reduced, changed}`.
- `counters` holds the method's own profile counters: `management/pressure/{node,token}`,
  `management/shared/*`, `management/redundancy/*`, `anchor/update/*`,
  `management/token_downsample/*`.

### Retrieval (inside one tracking frame)
```
frame, long_term_slots, graph_lt_disabled, lt_action_cap,
candidates {n_eligible_in, n_scored, ids ref u32, scores ref f32 (Avg-MaxSim, descending),
            best_region ref u16 (current-frame region id of the best match per candidate),
            region_ids, top_per_region [[node, [score per region in region_ids]]] (top 10),
            log_matches_original},
steps [{kind: protected_native (Middle replay) | selected_raw_tokens (the PPR action), step, seed,
        source_frame, selected, ppr_seeds, seed_score, preexisting}],
selected_all,
ppr {seeds_in, seeds, budget_multiplier, node_budget, token_budget, alpha, iterations, min_score,
     node_ids ref u32 [N] (index order of every PPR vector), n_nodes,
     final ref f16 [N] (normalised relevance), final_max,
     iters {count (= iterations+1), k, idx ref u16 [count, k], val ref f16 [count, k]},
     selected, selected_scores, log_matches_original, last_iter_equals_returned},
consolidation [{step, selected, excluded, provenance, emitted, source_frames, fg_tokens, bg_tokens,
                tpc {nodes, units, trajectories, scores, affinity_threshold,
                     representative_units, coverage_owner [[unit, owner_unit]], retained_idx}}],
pointers {cond_frames, native_frames, native_tdiff, graph_frames, graph_frame_mass, tokens [c,n,g]},
payload {rows [{role: cond|middle|short|graph_lt|anchor, frames, ntok, nodes?[[id, frame, ntok, nfg]],
                provenance?}], condition_source, anchor_summary, ptr_tokens [cond, native, graph],
         total_keys, routed}
```
- `ppr.iters` stores the top-k of each normalised iterate. Iteration 0 is the restart
  distribution and the last iteration equals `final`.
- `candidates.region_ids` are ids in `partitions[t].labels`. When routing is "mixed", only the
  unstable regions take part, which is why the scores come per listed region.
- `retrieval` is absent while the provider is inactive (the first frames).
- `ppr` and `candidates` are absent when routing disabled Graph-LT
  (`routing.graph_lt_disabled`, all regions stable).
- The tracker memory's physical key order is
  `[Cond][Middle..][Short][Graph-LT..][Anchor][Cond ptr][Native ptr][Graph ptr]`.

## What the checks cover

`trace_run.py selftest` runs on the CPU (it sets `CUDA_VISIBLE_DEVICES=""` and asserts that no
GPU is visible) and checks:
- Every patch target resolves, and the wrapped call sites still exist in the release source.
- **FGAL:** random 72x72xC grids go through the real path
  `SpatialLinkage.build_partition_map -> MSTAgglomerativeGrouping.group -> _fgal_njit`, with
  C in {3, 16, 64, 256}, plain and smoothed grids, with and without the max-region cap. The
  logging copy gives identical labels, and the replay of the stored merge bytes equals the final
  labels.
- **PPR:** the logging iteration equals the original (`torch.equal`), and its last iterate equals
  the returned vector.
- **Avg-MaxSim:** the per-region copy reduces to the original scores.
- Synthetic graph snapshot/diff events replay to the final graph.
- The bin writer and the reader round-trip.

`--quick` runs a reduced set for the login node; the SLURM preflight runs the full set. The hooks
that need live SAM 3 / graph objects (graph diffs on real memory, management, routing, retrieval,
payload) are exercised only in the GPU job. Their consistency counters are in `meta.checks`, and
`read_trace.py --check` replays partitions and graph events against `final_graph`.
