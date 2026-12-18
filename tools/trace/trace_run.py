#!/usr/bin/env python
"""Record one MEMOIR (SAM 3 + graph memory) run into a compact trace for the web page.

Nothing in the MEMOIR repository is edited. The unchanged evaluator
``src.graph_memory.evaluation.sam3_video.main`` runs in-process (``--workers 1``,
so no spawned worker loses the patches) and every recorded quantity is captured
by wrapping functions/methods at runtime:

  partition   FGAL merge sequence (logging copy of the numba kernel, checked
              against the original on every call) + final 72x72 label map
  graph       node/edge/storage-unit diffs around each graph insertion and
              each management transaction
  management  orphan removal, redundancy cleanup, utility-guided capacity
              deletion (with the unit utility scores), Anchor absorption,
              BG token downsampling, plus the method's own profile counters
  retrieval   region-stability routing, candidate Avg-MaxSim scores (+ best
              matching current region), joint seeds, PPR iterations, extraction,
              temporal-path-coverage consolidation, physical payload rows,
              object-pointer source frames
  output      predicted mask (row-major RLE) and object score per frame

Usage (from anywhere; the script chdirs to the MEMOIR root):
  trace_run.py run --out DIR [--capacity paper|demo] [...]
  trace_run.py selftest            # CPU-only checks, never touches a GPU

See README.md for the trace schema.
"""

from __future__ import annotations

import argparse
import contextlib
import json
import math
import os
import signal
import subprocess
import sys
import time
from pathlib import Path

MEMOIR_ROOT = Path(os.environ.get("MEMOIR_ROOT", "/work/u2045749/MEMOIR")).resolve()
HERE = Path(__file__).resolve().parent
TRACE_VERSION = 1

DEMO_CAPACITY = {
    # ~8 regions/frame and 7 latest-protected frames: node pressure starts after
    # roughly 10 + 7 frames, token pressure after roughly 12 frames.
    "target_nodes": 60,
    "trigger_nodes": 80,
    "upper_tokens": 12 * 5184,
    "lower_tokens": 9 * 5184,
}


def _bootstrap(cpu_only: bool) -> None:
    if cpu_only:
        os.environ["CUDA_VISIBLE_DEVICES"] = ""
    for p in (str(HERE), str(MEMOIR_ROOT)):
        if p not in sys.path:
            sys.path.insert(0, p)
    os.chdir(MEMOIR_ROOT)


# ----------------------------------------------------------------------------------
# Small utilities
# ----------------------------------------------------------------------------------
def _r(x, nd=5):
    try:
        x = float(x)
    except Exception:
        return None
    if not math.isfinite(x):
        return None
    return round(x, nd)


def _ints(xs):
    return [int(x) for x in xs]


class BinWriter:
    """Typed little-endian arrays, 8-byte aligned, referenced as {o, n, d[, s]}."""

    CODES = {"u8": "<u1", "u16": "<u2", "u32": "<u4", "i32": "<i4", "f16": "<f2", "f32": "<f4"}

    def __init__(self):
        self.parts = []
        self.off = 0

    def add(self, arr, code, shape=None):
        import numpy as np

        a = np.ascontiguousarray(np.asarray(arr).astype(self.CODES[code], copy=False))
        pad = (-self.off) % 8
        if pad:
            self.parts.append(b"\0" * pad)
            self.off += pad
        ref = {"o": int(self.off), "n": int(a.size), "d": code}
        if shape is not None:
            ref["s"] = [int(s) for s in shape]
        b = a.tobytes()
        self.parts.append(b)
        self.off += len(b)
        return ref

    def write(self, path):
        with open(path, "wb") as fh:
            for p in self.parts:
                fh.write(p)


class Counter:
    """profile_ctx stand-in: a no-op context factory that keeps record_count values."""

    def __init__(self, sink):
        self.sink = sink

    def __call__(self, _name):
        return contextlib.nullcontext()

    def record_count(self, name, value):
        try:
            v = float(value)
            v = int(v) if v.is_integer() else round(v, 6)
        except Exception:
            v = str(value)
        self.sink[str(name)] = v


def mask_rle(mask):
    """Row-major run lengths of a bool mask, alternating, starting with a 0-run."""
    import numpy as np

    flat = np.asarray(mask, dtype=np.int8).reshape(-1)
    if flat.size == 0:
        return np.zeros(0, np.uint32)
    change = np.flatnonzero(np.diff(flat)) + 1
    bounds = np.concatenate([[0], change, [flat.size]])
    runs = np.diff(bounds)
    if flat[0] == 1:
        runs = np.concatenate([[0], runs])
    return runs.astype(np.uint32)


# ----------------------------------------------------------------------------------
# Graph snapshots and diffs
# ----------------------------------------------------------------------------------
NODE_FIELDS = [
    "frame", "region", "ntok0", "ntok", "fg", "fg_ratio", "unit", "parent", "parent_score",
    "ever_linked", "carrier", "anchor_id", "anchor_mem", "fg_promoted", "fg_tok0", "bbox",
]
UNIT_FIELDS = ["frame", "members", "fg", "prev", "next", "redundancy_processed"]


def snapshot(memory, store):
    tok = {}
    if store is not None and hasattr(store, "token_downsample_state"):
        try:
            tok = store.token_downsample_state()
        except Exception:
            tok = {}
    nodes = {}
    for nid, n in memory.nodes.items():
        reg = getattr(n, "region", None)
        ridx = int(getattr(reg, "region_idx", -1)) if reg is not None else -1
        n0 = int(getattr(reg, "n_tokens", -1)) if reg is not None else -1
        bbox = getattr(n, "token_bbox", None)
        bbox = None if bbox is None else [_r(v, 3) for v in bbox]
        row = tok.get(int(nid))
        nodes[int(nid)] = (
            int(getattr(n, "frame_idx", -1)), ridx, n0, int(row[0]) if row else -1,
            int(bool(getattr(n, "is_fg", False))), _r(getattr(n, "fg_ratio", None), 4),
            int(getattr(n, "storage_unit_id", -1)), int(getattr(n, "temporal_parent_node_id", -1)),
            _r(getattr(n, "temporal_match_score", None), 4),
            int(bool(getattr(n, "ever_temporal_linked", False))),
            int(bool(getattr(n, "is_structural_anchor", False))), int(getattr(n, "anchor_id", -1)),
            int(bool(getattr(n, "is_anchor_memory", False))),
            int(bool(getattr(n, "fg_fallback_promoted", False))),
            int(getattr(n, "original_fg_token_count", -1)), bbox,
        )
    edges = {
        (int(e.src_node_id), int(e.dst_node_id), int(e.edge_type)): _r(e.weight, 4)
        for e in memory.edges
    }
    units = {}
    for uid, u in getattr(memory, "storage_units", {}).items():
        fg = getattr(u, "is_fg", None)
        units[int(uid)] = (
            int(u.frame_idx), tuple(_ints(u.member_node_ids)), None if fg is None else int(bool(fg)),
            int(u.prev_unit_id), int(u.next_unit_id), int(bool(getattr(u, "redundancy_processed", False))),
        )
    uedges = {
        (int(k[0]), int(k[1])): _r(v.weight, 4)
        for k, v in getattr(memory, "temporal_unit_edges", {}).items()
    }
    attached = frozenset(int(x) for x in getattr(memory, "attached_node_metadata", {}).keys())
    middle = tuple(_ints(getattr(memory, "middle_term_frame_indices", []) or []))
    return {"nodes": nodes, "edges": edges, "units": units, "uedges": uedges,
            "attached": attached, "middle": middle}


def _dict_diff(a, b):
    added = [k for k in b if k not in a]
    removed = [k for k in a if k not in b]
    changed = [k for k in b if k in a and a[k] != b[k]]
    return added, removed, changed


def diff(a, b):
    out = {}
    na, nr, nc = _dict_diff(a["nodes"], b["nodes"])
    if na:
        out["na"] = [[k, *b["nodes"][k]] for k in sorted(na)]
    if nr:
        out["nr"] = sorted(nr)
    if nc:
        out["nc"] = [[k, *b["nodes"][k]] for k in sorted(nc)]
    ea, er, ec = _dict_diff(a["edges"], b["edges"])
    if ea:
        out["ea"] = [[*k, b["edges"][k]] for k in sorted(ea)]
    if er:
        out["er"] = [list(k) for k in sorted(er)]
    if ec:
        out["ec"] = [[*k, b["edges"][k]] for k in sorted(ec)]
    ua, ur, uc = _dict_diff(a["units"], b["units"])
    if ua:
        out["ua"] = [[k, b["units"][k][0], list(b["units"][k][1]), *b["units"][k][2:]] for k in sorted(ua)]
    if ur:
        out["ur"] = sorted(ur)
    if uc:
        out["uc"] = [[k, b["units"][k][0], list(b["units"][k][1]), *b["units"][k][2:]] for k in sorted(uc)]
    xa, xr, xc = _dict_diff(a["uedges"], b["uedges"])
    if xa:
        out["xa"] = [[*k, b["uedges"][k]] for k in sorted(xa)]
    if xr:
        out["xr"] = [list(k) for k in sorted(xr)]
    if xc:
        out["xc"] = [[*k, b["uedges"][k]] for k in sorted(xc)]
    if a["attached"] != b["attached"]:
        out["att_a"] = sorted(b["attached"] - a["attached"])
        out["att_r"] = sorted(a["attached"] - b["attached"])
    if a["middle"] != b["middle"]:
        out["middle"] = list(b["middle"])
    return out


EMPTY_SNAP = {"nodes": {}, "edges": {}, "units": {}, "uedges": {}, "attached": frozenset(), "middle": ()}


def snapshot_json(s):
    return {
        "nodes": [[k, *v] for k, v in sorted(s["nodes"].items())],
        "edges": [[*k, v] for k, v in sorted(s["edges"].items())],
        "units": [[k, v[0], list(v[1]), *v[2:]] for k, v in sorted(s["units"].items())],
        "uedges": [[*k, v] for k, v in sorted(s["uedges"].items())],
        "attached": sorted(s["attached"]),
        "middle": list(s["middle"]),
    }


# ----------------------------------------------------------------------------------
# Recorder
# ----------------------------------------------------------------------------------
class Recorder:
    def __init__(self, *, video=None, obj_id=None, topk_iter=64):
        self.video = video
        self.obj_id = obj_id
        self.topk_iter = int(topk_iter)
        self.active = False
        self.t = -1
        self.bin = BinWriter()
        self.meta = {}
        self.frames = {}
        self.partitions = {}
        self.events = []
        self.last_snap = EMPTY_SNAP
        self.final_snap = None
        self.runtime = None
        self.cur = None  # current retrieval-call record
        self.mgmt = None  # current management transaction
        self.mgmt_phase = None
        self.group_hw = None
        self.fgal_pending = None
        self.coarsen_pending = None
        self.ppr_pending = None
        self.cand_nodes = None
        self.cand_remap = None
        self.cand_pending = None
        self.tpc_pending = None
        self.checks = {
            "fgal_calls": 0, "fgal_label_mismatch": 0, "fgal_status_mismatch": 0,
            "fgal_raw_root_mismatch": 0, "partition_replay_fail": 0, "partition_projected": 0,
            "coarsen_calls": 0, "coarsen_mismatch": 0,
            "ppr_calls": 0, "ppr_log_mismatch": 0, "ppr_last_iter_mismatch": 0,
            "cand_calls": 0, "cand_log_mismatch": 0,
            "node_region_size_mismatch": 0, "node_region_checked": 0,
            "payload_lt_token_mismatch": 0, "payload_native_row_mismatch": 0,
            "hook_errors": 0,
        }
        self.hook_errors = []
        self.wall = {"start": time.time()}

    # frame records -------------------------------------------------------------
    def frame(self, t=None):
        t = self.t if t is None else int(t)
        rec = self.frames.get(t)
        if rec is None:
            rec = {"t": t}
            self.frames[t] = rec
        return rec

    def error(self, where, exc):
        self.checks["hook_errors"] += 1
        if len(self.hook_errors) < 50:
            self.hook_errors.append(f"t={self.t} {where}: {type(exc).__name__}: {exc}")
        print(f"[trace] hook error t={self.t} {where}: {type(exc).__name__}: {exc}", flush=True)

    def snap(self):
        rt = self.runtime
        if rt is None:
            return EMPTY_SNAP
        return snapshot(rt.manager.builder.memory, rt.manager.node_memory_store)

    def safe_snap(self):
        try:
            return self.snap()
        except Exception as exc:
            self.error("snapshot", exc)
            return None

    def emit_diff(self, kind, before, after, **extra):
        if before is None or after is None:
            ev = {"i": len(self.events), "t": int(self.t), "kind": kind, "snapshot_failed": True, **extra}
            self.events.append(ev)
            return ev["i"]
        d = diff(before, after)
        if not d and kind == "external":
            return None
        ev = {"i": len(self.events), "t": int(self.t), "kind": kind, **extra, **d}
        self.events.append(ev)
        return ev["i"]

    # output ----------------------------------------------------------------------
    def write(self, out_dir, partial=False):
        out_dir = Path(out_dir)
        out_dir.mkdir(parents=True, exist_ok=True)
        meta = dict(self.meta)
        meta["partial"] = bool(partial)
        meta["checks"] = dict(self.checks)
        meta["hook_errors"] = list(self.hook_errors)
        meta["wall_s"] = round(time.time() - self.wall["start"], 1)
        doc = {
            "version": TRACE_VERSION,
            "meta": meta,
            "schema": {"node_fields": NODE_FIELDS, "unit_fields": UNIT_FIELDS},
            "partitions": {str(k): v for k, v in sorted(self.partitions.items())},
            "graph_events": self.events,
            "frames": [self.frames[t] for t in sorted(self.frames)],
            "final_graph": snapshot_json(self.final_snap) if self.final_snap is not None else None,
        }
        self.bin.write(out_dir / "trace.bin")
        txt = json.dumps(doc, separators=(",", ":"), allow_nan=False, default=_json_default)
        (out_dir / "trace.json").write_text(txt)
        print(f"[trace] wrote {out_dir}/trace.json ({len(txt)/1e6:.2f} MB) "
              f"trace.bin ({self.bin.off/1e6:.2f} MB) frames={len(self.frames)} "
              f"partitions={len(self.partitions)} events={len(self.events)} partial={partial}",
              flush=True)


def _json_default(o):
    import numpy as np

    if isinstance(o, (np.integer,)):
        return int(o)
    if isinstance(o, (np.floating,)):
        return _r(o, 6)
    if isinstance(o, (set, frozenset, tuple)):
        return list(o)
    return str(o)


R: Recorder = None  # type: ignore


# ----------------------------------------------------------------------------------
# Patch installation
# ----------------------------------------------------------------------------------
INSTALLED = []


def _patch(owner, name, factory):
    """Replace owner.name by factory(original); returns the original."""
    orig = getattr(owner, name)
    if not callable(orig):
        raise TypeError(f"patch target {owner}.{name} is not callable")
    setattr(owner, name, factory(orig))
    INSTALLED.append(f"{getattr(owner, '__name__', owner)}.{name}")
    return orig


def _guard(where):
    """Decorator for recording code: never let a tracing bug change the method."""
    def deco(fn):
        def inner(*a, **k):
            try:
                return fn(*a, **k)
            except Exception as exc:  # pragma: no cover - reported in trace meta
                R.error(where, exc)
                return None
        return inner
    return deco


def install_patches():
    import numpy as np
    import torch

    import src.graph_memory.evaluation.sam3_video as ev
    import src.graph_memory.memory.edges.grouping.mst_agglomerative as mstmod
    import src.graph_memory.memory.lifecycle.deletion_manager as dmmod
    import src.graph_memory.memory.observation.temporal_linker as tlmod
    import src.graph_memory.retrieval.fifo.inventory as invmod
    import src.graph_memory.retrieval.readout.fifo as fifomod
    import src.graph_memory.retrieval.selection.ppr as pprmod
    import src.graph_memory.retrieval.similarity.candidate as candmod
    from src.graph_memory.memory.lifecycle.anchor_manager import AnchorManager
    from src.graph_memory.memory.lifecycle.deletion.redundancy import RedundancyCleanupDeletionManager
    from src.graph_memory.memory.node_store.core import NodeLevelMemoryStore
    from src.graph_memory.memory.observation.incremental_builder import IncrementalMemoryBuilder
    from src.graph_memory.memory.spatial.edge import SpatialLinkage
    from src.wrapper.memory_provider import SimilarityLayerMemoryProvider as P
    from src.wrapper.region_stability_routing import (
        QueryFilteredCandidateRanker,
        RegionPartitionStabilityTracker,
    )
    from src.wrapper.sam3_wrapper import SAM3GraphMemoryRuntime as RT

    import trace_kernels as tk

    # ------------------------------------------------------------------ evaluator
    def f_build_state(orig):
        def build_state(**kw):
            state, meta = orig(**kw)
            if state is not None:
                _begin_object(kw, state, meta)
            return state, meta
        return build_state

    _patch(ev, "_build_graph_object_state", f_build_state)

    @_guard("unpack")
    def _on_output(frame_idx, video_masks, scores):
        if not R.active:
            return
        t = int(frame_idx)
        rec = R.frame(t)
        m = (video_masks[0, 0] > 0).detach().cpu().numpy()
        R.meta.setdefault("video_hw", [int(m.shape[0]), int(m.shape[1])])
        rec["mask"] = R.bin.add(mask_rle(m), "u32")
        rec["mask_area"] = int(m.sum())
        if scores is not None:
            rec["obj_score"] = _r(scores.reshape(-1)[0].item(), 4)
        st = R.runtime.last_frame_state if R.runtime is not None else None
        if st is not None and int(st.frame_idx) == t:
            rec["state"] = {k: (list(v) if isinstance(v, tuple) else v)
                            for k, v in vars(st).items()
                            if isinstance(v, (int, float, str, bool, tuple))}

    def f_unpack(orig):
        def unpack(step):
            res = orig(step)
            frame_idx, _ids, _low, video_masks, scores = res
            _on_output(frame_idx, video_masks, scores)
            return res
        return unpack

    _patch(ev, "unpack_sam3_propagation_step", f_unpack)

    # ------------------------------------------------------------------ runtime
    def f_rt_init(orig):
        def __init__(self, **kw):
            orig(self, **kw)
            R.runtime = self
            _capture_config(kw.get("config", {}), self)
        return __init__

    _patch(RT, "__init__", f_rt_init)

    def f_before(orig):
        def before_frame(self, frame_idx):
            if R.active:
                R.t = int(frame_idx)
                rec = R.frame()
                rec["before_frame"] = True
                try:
                    s = R.safe_snap()
                    if s is not None and R.last_snap is not None:
                        R.emit_diff("external", R.last_snap, s)
                    R.last_snap = s
                except Exception as exc:
                    R.error("external_diff", exc)
            res = orig(self, frame_idx)
            if R.active:
                _after_before_frame(self, res)
            return res
        return before_frame

    _patch(RT, "before_frame", f_before)

    def f_release(orig):
        def release(self):
            if R.active:
                try:
                    R.final_snap = R.safe_snap()
                except Exception as exc:
                    R.error("final_snapshot", exc)
                R.active = False
            return orig(self)
        return release

    _patch(RT, "release", f_release)

    # ------------------------------------------------------------------ partition
    def f_group(orig):
        def group(self, maskmem, *a, **k):
            try:
                R.group_hw = tuple(int(x) for x in maskmem[0].shape[-2:])
            except Exception:
                R.group_hw = None
            return orig(self, maskmem, *a, **k)
        return group

    _patch(mstmod.MSTAgglomerativeGrouping, "group", f_group)

    def f_fgal(orig):
        def fgal(joint_flat, src, dst, threshold, size_k, min_size, min_num_regions):
            labels, status = orig(joint_flat, src, dst, threshold, size_k, min_size, min_num_regions)
            if R is not None and R.active:
                _log_fgal(joint_flat, src, dst, threshold, size_k, min_size, min_num_regions,
                          labels, status)
            return labels, status
        return fgal

    ORIG_FGAL = _patch(mstmod, "_fgal_njit", f_fgal)

    @_guard("fgal_log")
    def _log_fgal(joint_flat, src, dst, threshold, size_k, min_size, min_num_regions, labels, status):
        R.checks["fgal_calls"] += 1
        l2, s2, le, ld, lp, n = tk._fgal_log_njit(
            joint_flat, src, dst, threshold, size_k, min_size, min_num_regions)
        n = int(n)
        hw = R.group_hw
        N = int(joint_flat.shape[0])
        if hw is None or hw[0] * hw[1] != N:
            side = int(round(math.sqrt(N)))
            hw = (side, N // side)
        ok_status = int(status) == int(s2)
        if not ok_status:
            R.checks["fgal_status_mismatch"] += 1
        same = ok_status and int(status) == 0 and tk.same_partition(labels, l2)
        if int(status) == 0 and not same:
            R.checks["fgal_label_mismatch"] += 1
        if int(status) == 0 and not np.array_equal(np.asarray(labels), np.asarray(l2)):
            R.checks["fgal_raw_root_mismatch"] += 1
        e = le[:n]
        codes = tk.edge_code(src[e], dst[e], hw[1])
        R.fgal_pending = {
            "hw": list(hw), "codes": codes, "dist": ld[:n].copy(), "phase": lp[:n].copy(),
            "labels_match": bool(same), "status": int(status),
            "threshold": _r(threshold, 6), "size_k": _r(size_k, 6), "min_size": int(min_size),
            "min_regions": int(min_num_regions), "raw_regions": int(len(np.unique(labels))) if int(status) == 0 else 0,
        }

    def f_coarsen(orig):
        def coarsen(joint_flat, labels_flat, src, dst, max_num_regions):
            labels, status = orig(joint_flat, labels_flat, src, dst, max_num_regions)
            if R is not None and R.active:
                _log_coarsen(joint_flat, labels_flat, src, dst, max_num_regions, labels, status)
            return labels, status
        return coarsen

    ORIG_COARSEN = _patch(mstmod, "_coarsen_regions_dynamic_njit", f_coarsen)

    @_guard("coarsen_log")
    def _log_coarsen(joint_flat, labels_in, src, dst, max_num_regions, labels, status):
        R.checks["coarsen_calls"] += 1
        l2, s2, keep, gone, dist, n = tk._coarsen_log_njit(joint_flat, labels_in, src, dst, max_num_regions)
        n = int(n)
        if int(s2) != int(status) or not tk.same_partition(labels, l2):
            R.checks["coarsen_mismatch"] += 1
        _, first = np.unique(np.asarray(labels_in), return_index=True)
        R.coarsen_pending = {
            "pairs": np.stack([first[keep[:n]], first[gone[:n]]], 1).astype(np.int64),
            "dist": dist[:n].copy(), "max_regions": int(max_num_regions),
        }

    def f_bpm(orig):
        def build_partition_map(self, partition_features, *a, **k):
            if R.active:
                R.fgal_pending = None
                R.coarsen_pending = None
            out = orig(self, partition_features, *a, **k)
            if R.active and R.fgal_pending is not None:
                _record_partition(k.get("_cache_key"), out)
            if R.active:
                R.fgal_pending = None
                R.coarsen_pending = None
            return out
        return build_partition_map

    _patch(SpatialLinkage, "build_partition_map", f_bpm)

    @_guard("record_partition")
    def _record_partition(key, out):
        region_map = out[0] if isinstance(out, tuple) else out
        lab = region_map.detach().reshape(region_map.shape[-2], region_map.shape[-1]).cpu().numpy()
        fg = R.fgal_pending
        frame = int(key) if key is not None else -1 - len(R.partitions)
        n_regions = int(lab.max()) + 1
        rec = {
            "frame": frame, "computed_at_t": int(R.t), "hw": [int(lab.shape[0]), int(lab.shape[1])],
            "fgal_hw": fg["hw"], "n_regions": n_regions, "raw_regions": fg["raw_regions"],
            "labels": R.bin.add(lab.reshape(-1), "u8" if n_regions <= 256 else "u16", shape=lab.shape),
            "merge_codes": R.bin.add(fg["codes"], "u16"),
            "merge_dist": R.bin.add(fg["dist"], "f16"),
            "phase_counts": [int((fg["phase"] == p).sum()) for p in range(3)],
            "labels_match_original": fg["labels_match"], "status": fg["status"],
            "params": {k: fg[k] for k in ("threshold", "size_k", "min_size", "min_regions")},
        }
        pairs = list(zip(*tk.decode_edge_code(fg["codes"], fg["hw"][1])))
        cz = R.coarsen_pending
        if cz is not None and len(cz["pairs"]):
            rec["coarsen_pairs"] = R.bin.add(cz["pairs"].reshape(-1), "u16")
            rec["coarsen_dist"] = R.bin.add(cz["dist"], "f16")
            rec["coarsen_count"] = int(len(cz["pairs"]))
            pairs += [tuple(p) for p in cz["pairs"]]
        if list(lab.shape) != list(fg["hw"]):
            R.checks["partition_projected"] += 1
            rec["projected"] = True
            rec["replay_ok"] = None
        else:
            rep = tk.replay_merges(lab.size, pairs)
            rec["replay_ok"] = bool(tk.same_partition(rep, lab.reshape(-1)))
            if not rec["replay_ok"]:
                R.checks["partition_replay_fail"] += 1
        R.partitions[frame] = rec

    # ------------------------------------------------------------------ graph diffs
    def f_add_frame(orig):
        def add_frame(self, frame_idx, observation, current_frame_idx, *a, **k):
            if not R.active:
                return orig(self, frame_idx, observation, current_frame_idx, *a, **k)
            R.ins_ctx = {"gframe": int(frame_idx), "before": R.safe_snap(), "mgmt_before": None}
            res = orig(self, frame_idx, observation, current_frame_idx, *a, **k)
            ctx = R.ins_ctx
            R.ins_ctx = None
            try:
                after = R.safe_snap()
                mid = ctx["mgmt_before"] if "mgmt" in ctx else after
                i_ins = R.emit_diff("insert", ctx["before"], mid, gframe=int(frame_idx),
                                    current_frame=int(current_frame_idx),
                                    conditioning=bool(getattr(observation, "is_conditioning", False)))
                rec = R.frame()
                rec.setdefault("graph_inserts", []).append({"gframe": int(frame_idx), "event": i_ins})
                m = ctx.get("mgmt")
                if m is not None:
                    i_m = R.emit_diff("manage", mid, after, gframe=int(frame_idx))
                    m["event"] = i_m
                    rec.setdefault("management", []).append(m)
                R.last_snap = after
            except Exception as exc:
                R.error("add_frame_diff", exc)
            return res
        return add_frame

    R.ins_ctx = None
    _patch(IncrementalMemoryBuilder, "add_frame", f_add_frame)

    def f_mgmt_apply(orig):
        def apply(self, **kw):
            if not R.active or R.ins_ctx is None:
                return orig(self, **kw)
            store = kw.get("node_memory_store")
            m = {"gframe": int(kw.get("frame_idx", -1)), "current_frame": int(kw.get("current_frame_idx", -1)),
                 "counters": {}, "events": []}
            try:
                memory = kw["memory"]
                m.update({"real_nodes_before": int(memory.num_real_nodes), "nodes_before": int(memory.num_nodes),
                          "tokens_before": int(store.total_token_count()) if store is not None else None})
            except Exception as exc:
                R.error("mgmt_before", exc)
            R.ins_ctx["mgmt_before"] = R.safe_snap()
            R.ins_ctx["mgmt"] = m
            R.mgmt = m
            kw["profile_ctx"] = Counter(m["counters"])
            try:
                res = orig(self, **kw)
            finally:
                R.mgmt = None
                R.mgmt_phase = None
            try:
                m["removed"] = sorted(_ints(res.removed_ids))
                m["touched_anchors"] = sorted(_ints(res.touched_anchor_ids))
                m["real_nodes_after"] = int(res.memory.num_real_nodes)
                m["tokens_after"] = int(store.total_token_count()) if store is not None else None
            except Exception as exc:
                R.error("mgmt_after", exc)
            return res
        return apply

    _patch(dmmod.SharedCapacityDeletionManager, "apply", f_mgmt_apply)

    def f_orphan(orig):
        def plan_orphans(memory, **kw):
            ids = orig(memory, **kw)
            if R.mgmt is not None and ids:
                R.mgmt["events"].append({"kind": "orphan", "nodes": sorted(_ints(ids))})
            return ids
        return plan_orphans

    _patch(dmmod, "plan_temporal_orphan_deletion", f_orphan)

    def f_utility(orig):
        def view(graph_cache):
            v = orig(graph_cache)
            if R.mgmt is not None:
                try:
                    items = sorted((int(k), float(v[k])) for k in v)
                    R.mgmt["utility"] = {
                        "ids": R.bin.add([k for k, _ in items], "u32"),
                        "values": R.bin.add([x for _, x in items], "f32"),
                    }
                except Exception as exc:
                    R.error("utility_view", exc)
            return v
        return view

    _patch(dmmod, "get_ppr_node_utility_view", f_utility)

    def f_redundancy(orig):
        def apply(self, **kw):
            res = orig(self, **kw)
            if R.mgmt is not None:
                R.mgmt["events"].append({
                    "kind": "redundancy",
                    "affinity_threshold": _r(kw.get("affinity_threshold"), 4),
                    "removed": sorted(_ints(res.removed_ids)),
                    "processed_units": sorted(_ints(res.processed_unit_ids)),
                    "rewind_unit_pairs": [list(_ints(p)) for p in res.rewind_unit_pairs],
                    "affected_keep": sorted(_ints(res.affected_keep_ids)),
                    "sealed_groups": int(res.sealed_group_count),
                })
            return res
        return apply

    _patch(RedundancyCleanupDeletionManager, "apply", f_redundancy)

    def f_capacity(orig):
        def apply_cap(memory, **kw):
            if R.mgmt is None:
                return orig(memory, **kw)
            R.mgmt_phase = "capacity"
            R.mgmt["unit_scores"] = []
            try:
                res = orig(memory, **kw)
            finally:
                R.mgmt_phase = None
            _mem, removed, _aff, plan = res
            R.mgmt["events"].append({
                "kind": "capacity",
                "triggered": bool(plan.triggered),
                "target_nodes": int(kw.get("target_nodes", -1)),
                "trigger_nodes": int(kw.get("trigger_nodes", -1)),
                "live_nodes_before": int(plan.live_nodes_before),
                "live_nodes_after_estimate": int(plan.live_nodes_after_estimate),
                "protected_nodes": len(plan.protected_ids),
                "temporal_components": int(plan.temporal_component_count),
                "utility_hit_nodes": int(plan.utility_hit_nodes),
                "utility_missing_nodes": int(plan.utility_missing_nodes),
                "removed": sorted(_ints(removed)),
                # [mean node utility, oldest frame, [node ids]] for every scored unit,
                # in scoring order; units whose nodes are all in "removed" were deleted.
                "unit_scores": R.mgmt.pop("unit_scores", []),
            })
            return res
        return apply_cap

    _patch(dmmod, "apply_shared_capacity_management", f_capacity)

    def f_unit_util(orig):
        def unit_util(unit, node_utility):
            res = orig(unit, node_utility)
            if R.mgmt is not None and R.mgmt_phase == "capacity" and "unit_scores" in R.mgmt:
                R.mgmt["unit_scores"].append([_r(res[0], 6), _ints(unit)])
            elif R.mgmt is not None and R.mgmt_phase == "token":
                R.mgmt["token_unit_scored"] = R.mgmt.get("token_unit_scored", 0) + 1
            return res
        return unit_util

    _patch(tlmod, "_storage_unit_utility", f_unit_util)

    def f_token_plan(orig):
        def plan(memory, **kw):
            prev = R.mgmt_phase
            R.mgmt_phase = "token"
            try:
                res = orig(memory, **kw)
            finally:
                R.mgmt_phase = prev
            if R.mgmt is not None:
                R.mgmt["events"].append({
                    "kind": "token_plan", "nodes": _ints(res.node_ids),
                    "tokens_before": int(res.token_count_before),
                    "tokens_after_estimate": int(res.token_count_after_estimate),
                    "triggered": bool(res.triggered),
                })
            return res
        return plan

    _patch(dmmod, "plan_bg_token_downsample_prefixes", f_token_plan)

    def f_downsample(orig):
        def rounds(self, rounds_by_node, **kw):
            res = orig(self, rounds_by_node, **kw)
            if R.mgmt is not None:
                R.mgmt["events"].append({
                    "kind": "token_downsample",
                    "rounds": [[int(k), int(v)] for k, v in sorted(rounds_by_node.items())],
                    "window": int(kw.get("window_size", 2)),
                    "tokens_reduced": int(res.get("tokens_reduced", 0)),
                    "changed": sorted(_ints(res.get("changed_node_ids", []))),
                })
            return res
        return rounds

    _patch(NodeLevelMemoryStore, "downsample_bg_tokens_rounds", f_downsample)

    def f_anchor(orig):
        def pre_delete(self, graph_cache, memory, node_ids, **kw):
            res = orig(self, graph_cache, memory, node_ids, **kw)
            if R.mgmt is not None:
                by_anchor = {}
                for nid, row in (res or {}).items():
                    by_anchor.setdefault(int(row.get("anchor_id", -1)), []).append(int(nid))
                R.mgmt["events"].append({
                    "kind": "anchor_absorb", "nodes": sorted(_ints(node_ids)),
                    "by_anchor": {str(k): sorted(v) for k, v in sorted(by_anchor.items())},
                })
            return res
        return pre_delete

    _patch(AnchorManager, "pre_delete_nodes", f_anchor)

    # ------------------------------------------------------------------ routing
    def f_classify(orig):
        def classify(self, *, frame_idx, current_region_ids):
            allowed, stability = orig(self, frame_idx=frame_idx, current_region_ids=current_region_ids)
            if R.active:
                _record_routing(self, frame_idx, current_region_ids, allowed, stability)
            return allowed, stability
        return classify

    _patch(RegionPartitionStabilityTracker, "classify", f_classify)

    @_guard("routing")
    def _record_routing(self, frame_idx, ids, allowed, stability):
        ids = ids.detach().reshape(-1).cpu().numpy()
        al = allowed.detach().reshape(-1).cpu().numpy().astype(bool)
        n_regions = int(ids.max()) + 1
        if stability is None:
            case = "warmup"
        elif al.all():
            case = "all_unstable"
        elif not al.any():
            case = "all_stable"
        else:
            case = "mixed"
        unstable = sorted(set(int(x) for x in np.unique(ids[al])))
        R.frame(int(frame_idx))["routing"] = {
            "case": case, "n_regions": n_regions,
            "stability": None if stability is None else [_r(x, 4) for x in stability.detach().cpu().tolist()],
            "unstable_regions": unstable, "n_query_tokens_allowed": int(al.sum()),
            "threshold": _r(self.settings.stability_threshold, 4),
            "history_frames": int(self.settings.history_frames),
            "graph_lt_disabled": case == "all_stable",
        }

    # ------------------------------------------------------------------ retrieval
    def f_select(orig):
        def sel(self, *, tgt):
            if not R.active:
                return orig(self, tgt=tgt)
            rec = {"frame": int(self.current_frame_idx)}
            R.frame().setdefault("retrieval", []).append(rec)
            R.cur = rec
            try:
                s = self.graph_fifo_settings
                rec["long_term_slots"] = int(s.long_term_slots)
                rec["graph_lt_disabled"] = int(s.long_term_slots) <= 0
                rec["lt_action_cap"] = int(self._graph_fifo_long_term_action_cap())
            except Exception as exc:
                R.error("select_settings", exc)
            selected, steps = orig(self, tgt=tgt)
            try:
                rec["steps"] = [{
                    "kind": str(st.source_kind), "step": int(st.step_idx), "seed": int(st.seed_node_id),
                    "source_frame": int(st.source_frame_idx), "selected": _ints(st.selected_node_ids or []),
                    "ppr_seeds": _ints(st.ppr_seed_node_ids or []), "seed_score": _r(st.seed_score, 5),
                    "preexisting": _ints(st.preexisting_raw_node_ids or []),
                } for st in steps]
                rec["selected_all"] = _ints(selected)
            except Exception as exc:
                R.error("select_steps", exc)
            return selected, steps
        return sel

    _patch(P, "_select_nodes_for_layer", f_select)

    def f_score(orig):
        def score(self, *, tgt, candidate_node_ids):
            if R.cur is None:
                return orig(self, tgt=tgt, candidate_node_ids=candidate_node_ids)
            R.cand_remap = None
            R.cand_pending = None
            R.cand_nodes = None
            ids, scores = orig(self, tgt=tgt, candidate_node_ids=candidate_node_ids)
            _record_candidates(ids, scores, candidate_node_ids)
            R.cand_pending = None
            return ids, scores
        return score

    _patch(P, "_score_candidates", f_score)

    @_guard("candidates")
    def _record_candidates(ids, scores, cand_in):
        rec = {"n_eligible_in": len(cand_in), "n_scored": len(ids)}
        if ids:
            rec["ids"] = R.bin.add(ids, "u32")
            rec["scores"] = R.bin.add(scores, "f32")
        p = R.cand_pending
        if p is not None and ids:
            col = {int(n): i for i, n in enumerate(p["nodes"])}
            best = p["best_region"]
            rec["best_region"] = R.bin.add([best[col[int(n)]] for n in ids], "u16")
            rec["region_ids"] = p["region_ids"]
            k = min(10, len(ids))
            rec["top_per_region"] = [
                [int(n), [_r(x, 4) for x in p["per_region"][:, col[int(n)]].tolist()]] for n in ids[:k]
            ]
            rec["log_matches_original"] = p["match"]
        R.cur["candidates"] = rec

    def f_qf_rank(orig):
        def rank(self, **kw):
            if R.cur is not None:
                try:
                    allowed = self.query_graph_allowed_mask.detach().reshape(-1).cpu()
                    ids = kw["query_region_ids"].detach().reshape(-1).cpu()
                    R.cand_remap = None if bool(allowed.all()) else torch.unique(ids[allowed], sorted=True).tolist()
                except Exception as exc:
                    R.error("qf_rank", exc)
            return orig(self, **kw)
        return rank

    _patch(QueryFilteredCandidateRanker, "rank_from_cross_attention_query", f_qf_rank)

    def f_project(orig):
        def project(self, **kw):
            if R.cur is not None:
                R.cand_nodes = _ints(kw.get("node_ids", []))
            return orig(self, **kw)
        return project

    _patch(candmod.FrozenSAMCandidateRanker, "_project_candidate_nodes", f_project)

    def f_avgmax(orig):
        def scores_fn(q_projected, candidate_k_projected, candidate_mass, **kw):
            out = orig(q_projected, candidate_k_projected, candidate_mass, **kw)
            if R is not None and R.cur is not None:
                _log_avgmax(q_projected, candidate_k_projected, candidate_mass, kw, out)
            return out
        return scores_fn

    ORIG_AVGMAX = _patch(candmod, "_native_qk_avg_maxsim_scores", f_avgmax)

    @_guard("avgmax_log")
    def _log_avgmax(q, k, mass, kw, out):
        R.checks["cand_calls"] += 1
        per_region = per_region_avg_maxsim(candmod, q, k, mass, **kw)  # [B, R, N]
        recomputed = per_region.amax(dim=1)
        match = bool(torch.equal(recomputed, out.to(recomputed.dtype)))
        if not match:
            R.checks["cand_log_mismatch"] += 1
        pr = per_region[0].detach().float().cpu().numpy()
        best = pr.argmax(axis=0)
        remap = R.cand_remap
        region_ids = list(range(pr.shape[0])) if remap is None else [int(x) for x in remap]
        nodes = R.cand_nodes if R.cand_nodes is not None else list(range(pr.shape[1]))
        R.cand_pending = {"nodes": nodes, "best_region": [region_ids[int(b)] for b in best],
                          "per_region": pr, "region_ids": region_ids, "match": match}

    def f_prepare(orig):
        def prepare(self, *, state, seed_node_ids, budget_multiplier):
            if R.cur is None:
                return orig(self, state=state, seed_node_ids=seed_node_ids, budget_multiplier=budget_multiplier)
            R.ppr_pending = None
            res = orig(self, state=state, seed_node_ids=seed_node_ids, budget_multiplier=budget_multiplier)
            _record_ppr(self, seed_node_ids, budget_multiplier, res)
            R.ppr_pending = None
            return res
        return prepare

    _patch(pprmod.PPRGraphSelector, "prepare_joint_similarity_action", f_prepare)

    @_guard("ppr_record")
    def _record_ppr(sel, seeds_in, mult, res):
        rec = {"seeds_in": _ints(seeds_in), "budget_multiplier": int(mult),
               "alpha": _r(sel.ppr_alpha, 4), "iterations": int(sel.ppr_n_iter),
               "min_score": sel.ppr_min_score}
        if not res:
            rec["empty"] = True
            R.cur["ppr"] = rec
            return
        node_ids = _ints(res["node_ids"])
        row = res["ppr_row"].detach().float().cpu().numpy()
        rec.update({
            "node_ids": R.bin.add(node_ids, "u32"),
            "n_nodes": len(node_ids),
            "seeds": _ints(res["seed_node_ids"]),
            "selected": _ints(res["selected_node_ids"]),
            "selected_scores": [_r(res["ppr_scores"][n], 7) for n in res["selected_node_ids"]],
            "node_budget": int(res["node_budget"]), "token_budget": int(res["token_budget"]),
            "final": R.bin.add(row, "f16"),
            "final_max": _r(row.max(), 7),
        })
        p = R.ppr_pending
        if p is not None:
            vecs = p["vecs"]  # list of [N] float32, iteration 0 = restart distribution
            k = min(R.topk_iter, len(node_ids))
            idx = np.zeros((len(vecs), k), np.int64)
            val = np.zeros((len(vecs), k), np.float32)
            for i, v in enumerate(vecs):
                o = np.argsort(-v, kind="stable")[:k]
                idx[i] = o
                val[i] = v[o]
            rec["iters"] = {"count": len(vecs), "k": k,
                            "idx": R.bin.add(idx.reshape(-1), "u16", shape=idx.shape),
                            "val": R.bin.add(val.reshape(-1), "f16", shape=val.shape)}
            rec["log_matches_original"] = p["match"]
            rec["last_iter_equals_returned"] = p["last_equal"]
        R.cur["ppr"] = rec

    def f_iter(orig):
        def iterate(transition, teleport, *, alpha, iterations):
            out = orig(transition, teleport, alpha=alpha, iterations=iterations)
            if R is not None and R.cur is not None:
                _log_ppr_iter(transition, teleport, alpha, iterations, out)
            return out
        return iterate

    ORIG_ITER = _patch(pprmod, "_iterate_ppr_columns", f_iter)

    @_guard("ppr_iter_log")
    def _log_ppr_iter(transition, teleport, alpha, iterations, out):
        R.checks["ppr_calls"] += 1
        final, vecs = iterate_ppr_logged(transition, teleport, alpha=alpha, iterations=iterations)
        match = bool(torch.equal(final, out))
        last_equal = bool(np.array_equal(vecs[-1], final[:, 0].detach().float().cpu().numpy()))
        if not match:
            R.checks["ppr_log_mismatch"] += 1
        if not last_equal:
            R.checks["ppr_last_iter_mismatch"] += 1
        R.ppr_pending = {"vecs": vecs, "match": match, "last_equal": last_equal}

    def f_slot(orig):
        def slot(**kw):
            R.tpc_pending = None
            res = orig(**kw)
            if R.cur is not None:
                _record_slot(kw, res)
            R.tpc_pending = None
            return res
        return slot

    _patch(invmod, "build_graph_fifo_raw_token_slot_from_step", f_slot)

    @_guard("slot_record")
    def _record_slot(kw, res):
        step = kw["step"]
        rec = {"step": int(step.step_idx), "selected": _ints(step.selected_node_ids or []),
               "excluded": _ints(kw.get("excluded_node_ids") or [])}
        if res is not None:
            rec.update({
                "provenance": _ints(res.provenance_node_ids or []),
                "emitted": _ints(res.emitted_node_ids),
                "source_frames": _ints(getattr(res.memory_node, "source_frame_indices", [])),
                "fg_tokens": int(res.fg_tokens_used), "bg_tokens": int(res.bg_tokens_used),
            })
        else:
            rec["empty"] = True
        if R.tpc_pending is not None:
            rec["tpc"] = R.tpc_pending
        R.cur.setdefault("consolidation", []).append(rec)

    def f_tpc(orig):
        def tpc(**kw):
            res = orig(**kw)
            if R.cur is not None:
                try:
                    sel_, kept = res
                    R.tpc_pending = {
                        "nodes": _ints(kw["node_ids"]), "units": _ints(kw["storage_unit_ids"]),
                        "trajectories": _ints(kw["trajectory_ids"]),
                        "scores": [_r(x, 7) for x in kw["ppr_scores"]],
                        "affinity_threshold": _r(kw["affinity_threshold"], 4),
                        "representative_units": _ints(getattr(sel_, "representative_unit_ids", []) or []),
                        "coverage_owner": [list(_ints(p)) for p in (getattr(sel_, "coverage_owner_by_unit", []) or [])],
                        "retained_idx": _ints(kept),
                    }
                except Exception as exc:
                    R.error("tpc", exc)
            return res
        return tpc

    _patch(fifomod, "select_temporal_path_coverage_node_indices", f_tpc)

    # ------------------------------------------------------------------ pointers + payload
    def f_plan_ptr(orig):
        def plan_ptr(self, **kw):
            self._tr_ptr = {"encode": [], "native": [], "graph": ([], {})}
            res = orig(self, **kw)
            if R.cur is not None:
                try:
                    tr = self._tr_ptr
                    enc = tr["encode"] + [[]] * (3 - len(tr["encode"]))
                    nat_map = {}
                    for lst in tr["native"]:
                        for s, td in lst:
                            nat_map.setdefault(int(td), int(s))
                    cond_frames = sorted(int(f) for f in self._selected_cond_outputs().keys()) if enc[0] else []
                    R.cur["pointers"] = {
                        "cond_frames": cond_frames,
                        "native_frames": [nat_map.get(int(td), -1) for td in enc[1]],
                        "native_tdiff": _ints(enc[1]),
                        "graph_frames": _ints(tr["graph"][0]),
                        "graph_frame_mass": [[int(k), _r(v, 6)] for k, v in tr["graph"][1].items()],
                        "tokens": [int(res.cond_obj_tokens), int(res.native_obj_tokens), int(res.graph_obj_tokens)],
                    }
                except Exception as exc:
                    R.error("pointers", exc)
            return res
        return plan_ptr

    def f_encode(orig):
        def encode(self, *, ptr_entries, batch_size, dtype, device):
            lst = getattr(self, "_tr_ptr", None)
            if lst is not None:
                lst["encode"].append([int(t) for t, _p in ptr_entries])
            return orig(self, ptr_entries=ptr_entries, batch_size=batch_size, dtype=dtype, device=device)
        return encode

    def f_native_cand(orig):
        def native_cand(self, **kw):
            res = orig(self, **kw)
            lst = getattr(self, "_tr_ptr", None)
            if lst is not None:
                lst["native"].append([(int(s), int(td)) for s, td, _p in res])
            return res
        return native_cand

    def f_graph_ptr(orig):
        def graph_ptr(self, **kw):
            res = orig(self, **kw)
            lst = getattr(self, "_tr_ptr", None)
            if lst is not None:
                lst["graph"] = ([int(x) for x in res[1]], {int(a): float(b) for a, b in res[2].items()})
            return res
        return graph_ptr

    _patch(P, "_plan_fifo_pointer_phase", f_plan_ptr)
    _patch(P, "_encode_obj_ptrs", f_encode)
    _patch(P, "_native_noncond_obj_ptr_candidates", f_native_cand)
    _patch(P, "_select_long_term_obj_ptr_entries_by_storage_unit_ppr", f_graph_ptr)

    def f_compose(orig):
        def compose(self, *, role, tokens, pointers, device):
            bundle = orig(self, role=role, tokens=tokens, pointers=pointers, device=device)
            if R.cur is not None:
                _record_payload(self, role, tokens, pointers, bundle)
                R.cur = None
            return bundle
        return compose

    _patch(P, "_compose_fifo_layer_bundle", f_compose)

    @_guard("payload")
    def _record_payload(prov, role, tokens, pointers, bundle):
        store = prov.manager.node_memory_store
        rows = []
        cond_frames = sorted(int(f) for f in prov._selected_cond_outputs().keys())
        for x in role.cond_memory:
            rows.append({"role": "cond", "frames": cond_frames, "ntok": int(x.shape[0])})
        mid_items = [it for it in role.old_section_items if it[0] != "graph"]
        short_frames = [int(getattr(e, "frame_idx", -1)) for e in role.native_recent_entries]
        nat = list(tokens.native_memory)
        if len(nat) != len(mid_items) + len(short_frames):
            R.checks["payload_native_row_mismatch"] += 1
        for i, x in enumerate(nat):
            if i < len(mid_items):
                rows.append({"role": "middle", "frames": [int(mid_items[i][1])], "ntok": int(x.shape[0])})
            else:
                j = i - len(mid_items)
                rows.append({"role": "short", "frames": [short_frames[j] if j < len(short_frames) else -1],
                             "ntok": int(x.shape[0])})
        graph_items = [it for it in role.old_section_items if it[0] == "graph"]
        for gi, x in enumerate(tokens.graph_memory):
            item = graph_items[gi][2]
            node_ids = list(getattr(item.memory_node, "source_node_ids", []) or item.emitted_node_ids)
            nodes = []
            total = 0
            for nid in node_ids:
                slot = store.get_slot(int(nid))
                cnt = int(getattr(slot, "token_count", 0)) if slot is not None else 0
                nfg = int(getattr(slot, "fg_token_count", -1)) if slot is not None else -1
                fr = int(getattr(slot, "frame_idx", -1)) if slot is not None else -1
                nodes.append([int(nid), fr, cnt, nfg])
                total += cnt
            if total != int(x.shape[0]):
                R.checks["payload_lt_token_mismatch"] += 1
            rows.append({"role": "graph_lt", "frames": _ints(getattr(item.memory_node, "source_frame_indices", [])),
                         "ntok": int(x.shape[0]), "nodes": nodes,
                         "provenance": _ints(item.provenance_node_ids or [])})
        for x in role.anchor_memory:
            rows.append({"role": "anchor", "frames": [], "ntok": int(x.shape[0])})
        R.cur["payload"] = {
            "rows": rows,
            "condition_source": str(role.condition_source),
            "anchor_summary": {k: v for k, v in (role.anchor_payload_summary or {}).items()
                               if isinstance(v, (int, float, str, bool))},
            "ptr_tokens": [int(pointers.cond_obj_tokens), int(pointers.native_obj_tokens),
                           int(pointers.graph_obj_tokens)],
            "total_keys": int(bundle.memory.shape[1]),
            "routed": bundle.query_graph_allowed_mask is not None,
        }

    return {"fgal": ORIG_FGAL, "coarsen": ORIG_COARSEN, "iterate": ORIG_ITER, "avgmax": ORIG_AVGMAX}


# ----------------------------------------------------------------------------------
# Logging copies of torch code (exact same ops as the originals)
# ----------------------------------------------------------------------------------
def iterate_ppr_logged(transition, teleport, *, alpha, iterations):
    """Copy of ppr._iterate_ppr_columns that also returns every iterate (column 0).

    vecs[0] is the restart distribution, vecs[i] the normalised iterate after i
    multiplications; the last entry equals the returned (normalised) vector.
    """
    import torch

    if teleport.dim() != 2:
        raise ValueError(f"PPR teleport must be [N,B], got {tuple(teleport.shape)}")
    r = teleport.clone()
    next_r = torch.empty_like(r)
    restart = float(alpha)
    propagate = 1.0 - restart
    restart_term = teleport * restart
    vecs = []

    def norm_col(x):
        return (x / x.sum(dim=0, keepdim=True).clamp(min=1.0e-12))[:, 0].detach().float().cpu().numpy()

    vecs.append(norm_col(r))
    for _ in range(max(0, int(iterations))):
        torch.mm(transition, r, out=next_r)
        next_r.mul_(propagate)
        next_r.add_(restart_term)
        r, next_r = next_r, r
        vecs.append(norm_col(r))
    r.div_(r.sum(dim=0, keepdim=True).clamp(min=1.0e-12))
    return r, vecs


def per_region_avg_maxsim(candmod, q_projected, candidate_k_projected, candidate_mass, *,
                          num_heads, query_region_ids, query_region_count=None):
    """Copy of candidate._native_qk_avg_maxsim_scores returning [B, R, N] per-region scores.

    The original returns ``per_region.amax(dim=1)``; the tracer checks that identity.
    """
    import torch

    batch, queries, channels = [int(v) for v in q_projected.shape]
    candidates, pooled_tokens, _ = [int(v) for v in candidate_k_projected.shape]
    heads = int(num_heads)
    region_ids = query_region_ids.to(device=q_projected.device, dtype=torch.long)
    if region_ids.dim() == 1:
        region_ids = region_ids.unsqueeze(0)
    if query_region_count is None:
        num_query_regions = int(region_ids.max().item()) + 1
    else:
        num_query_regions = int(query_region_count)
    mass = candidate_mass.to(device=q_projected.device, dtype=torch.float32)
    if candidates <= 0:
        return q_projected.new_empty((batch, num_query_regions, 0), dtype=torch.float32)
    candidate_total_mass = mass.sum(dim=1)
    q = q_projected.float()
    keys = candidate_k_projected.float()
    head_dim = channels // heads
    scale = 1.0 / (float(heads) * math.sqrt(float(head_dim)))
    denom_elements = max(1, batch * queries * pooled_tokens)
    chunk_candidates = max(1, min(candidates, candmod._MAX_AFFINITY_WORKSPACE_ELEMENTS // denom_elements))
    out = torch.empty((batch, num_query_regions, candidates), device=q.device, dtype=torch.float32)
    for start in range(0, candidates, chunk_candidates):
        end = min(candidates, start + chunk_candidates)
        k_chunk = keys[start:end]
        chunk_count = int(end - start)
        flat_keys = k_chunk.reshape(chunk_count * pooled_tokens, channels)
        affinity = torch.matmul(q, flat_keys.transpose(0, 1)).mul_(scale)
        affinity = affinity.view(batch, queries, chunk_count, pooled_tokens)
        chunk_mass = mass[start:end].view(1, chunk_count, pooled_tokens)
        region_best = torch.full((batch, num_query_regions, chunk_count, pooled_tokens), float("-inf"),
                                 device=q.device, dtype=affinity.dtype)
        scatter_index = region_ids[:, :, None, None].expand(batch, queries, chunk_count, pooled_tokens)
        region_best.scatter_reduce_(1, scatter_index, affinity, reduce="amax", include_self=True)
        valid_descriptor = chunk_mass > 0
        region_best = region_best.masked_fill(~valid_descriptor[:, None, :, :], 0.0)
        per_region_scores = (region_best * chunk_mass[:, None, :, :]).sum(dim=3)
        per_region_scores.div_(candidate_total_mass[start:end].view(1, 1, -1))
        out[:, :, start:end].copy_(per_region_scores)
    return out


# ----------------------------------------------------------------------------------
# Object begin / config capture / per-frame state
# ----------------------------------------------------------------------------------
def _begin_object(kw, state, meta):
    from src.graph_memory.evaluation.data.datasets import _list_frame_names

    vi = kw["video_info"]
    if R.video is not None and str(vi["video_id"]) != str(R.video):
        return
    if R.obj_id is not None and int(kw["obj_id"]) != int(R.obj_id):
        return
    names = _list_frame_names(Path(vi["frames_dir"]))
    R.meta.update({
        "video": str(vi["video_id"]), "object": int(kw["obj_id"]), "dataset": str(kw["dataset"]),
        "start_frame": int(meta["resolved_frame_idx"]), "prompt_type": str(meta.get("prompt_type")),
        "frame_names": [str(n) for n in names], "num_frames": len(names),
        "video_hw": [int(state.get("video_height", 0)), int(state.get("video_width", 0))],
        "frames_dir": str(vi["frames_dir"]),
    })
    R.active = True
    print(f"[trace] begin {vi['video_id']}/obj{kw['obj_id']} start={meta['resolved_frame_idx']} "
          f"frames={len(names)}", flush=True)


def _capture_config(config, runtime):
    def clean(x, depth=0):
        if depth > 6:
            return str(x)
        if isinstance(x, dict):
            return {str(k): clean(v, depth + 1) for k, v in x.items()}
        if isinstance(x, (list, tuple)):
            return [clean(v, depth + 1) for v in x]
        if isinstance(x, float):
            return _r(x, 8)
        if isinstance(x, (int, str, bool)) or x is None:
            return x
        return str(x)

    try:
        R.meta["config"] = {k: clean(config.get(k)) for k in ("data", "retrieval", "eval", "sam3", "resolved_contract")
                            if k in config}
        cap = config["retrieval"]["shared_capacity"]
        R.meta["capacities_used"] = {
            "target_nodes": int(cap["target_nodes"]), "trigger_nodes": int(cap["trigger_nodes"]),
            "latest_protection_frames": int(cap["latest_protection_frames"]),
            "upper_tokens": int(cap["token_downsample"]["upper_tokens"]),
            "lower_tokens": int(cap["token_downsample"]["lower_tokens"]),
            "token_window": int(cap["token_downsample"]["window_size"]),
        }
    except Exception as exc:
        R.error("capture_config", exc)


def _after_before_frame(runtime, res):
    rec = R.frame()
    rec["provider_active"] = res is not None
    st = runtime.last_frame_state
    if st is not None:
        rec["graph_nodes_at_start"] = int(st.graph_nodes)
        rec["graph_frames_at_start"] = int(st.graph_frames)
    try:
        rec["short_fifo"] = [int(e.frame_idx) for e in runtime.manager.short_term_entries]
        rec["graph_frames_processed"] = len(runtime.manager.builder._processed_frames)
    except Exception as exc:
        R.error("short_fifo", exc)


# ----------------------------------------------------------------------------------
# Config generation (capacities are changed through the YAML, never in code)
# ----------------------------------------------------------------------------------
def write_config(out_dir, caps):
    import yaml

    cfg_dir = Path(out_dir) / "config"
    cfg_dir.mkdir(parents=True, exist_ok=True)
    src_dir = MEMOIR_ROOT / "src/graph_memory/configs"
    method = yaml.safe_load((src_dir / "method.yaml").read_text())
    prof = method["method"]["tracker_profiles"]["sam3"]
    prof["shared_capacity"]["target_nodes"] = int(caps["target_nodes"])
    prof["shared_capacity"]["trigger_nodes"] = int(caps["trigger_nodes"])
    prof["token_downsample"]["upper_tokens"] = int(caps["upper_tokens"])
    prof["token_downsample"]["lower_tokens"] = int(caps["lower_tokens"])
    (cfg_dir / "method.yaml").write_text(
        "# Generated by MEMOIR-page/tools/trace/trace_run.py: release method.yaml with\n"
        "# reduced sam3 node/token capacities (demonstration of management events).\n"
        + yaml.safe_dump(method, sort_keys=False))
    ev_cfg = yaml.safe_load((src_dir / "eval.yaml").read_text())
    ev_cfg["_base_"] = "method.yaml"
    (cfg_dir / "eval.yaml").write_text(yaml.safe_dump(ev_cfg, sort_keys=False))
    return cfg_dir / "eval.yaml"


def _git_info():
    def run(*a):
        try:
            return subprocess.run(["git", "-C", str(MEMOIR_ROOT), *a], capture_output=True, text=True,
                                  timeout=20).stdout.strip()
        except Exception:
            return None
    return {"commit": run("rev-parse", "HEAD"), "dirty": bool(run("status", "--porcelain", "--", "src")),
            "describe": run("log", "-1", "--format=%h %s")}


# ----------------------------------------------------------------------------------
# run
# ----------------------------------------------------------------------------------
def cmd_run(args):
    global R
    if not os.environ.get("SLURM_JOB_ID"):
        raise SystemExit("refusing to run outside a SLURM job (the login-node GPU must not be used)")
    _bootstrap(cpu_only=False)
    import src.graph_memory.evaluation.sam3_video as ev  # installs determinism env before torch
    import torch

    out = Path(args.out).resolve()
    out.mkdir(parents=True, exist_ok=True)
    R = Recorder(video=args.video, obj_id=args.obj_id, topk_iter=args.topk_iter)
    caps = None
    config_path = MEMOIR_ROOT / "src/graph_memory/configs/eval.yaml"
    if args.capacity == "demo" or any(getattr(args, k) is not None for k in DEMO_CAPACITY):
        caps = dict(DEMO_CAPACITY) if args.capacity == "demo" else {}
        if args.capacity != "demo":
            import yaml
            prof = yaml.safe_load((MEMOIR_ROOT / "src/graph_memory/configs/method.yaml").read_text())
            prof = prof["method"]["tracker_profiles"]["sam3"]
            caps = {"target_nodes": prof["shared_capacity"]["target_nodes"],
                    "trigger_nodes": prof["shared_capacity"]["trigger_nodes"],
                    "upper_tokens": prof["token_downsample"]["upper_tokens"],
                    "lower_tokens": prof["token_downsample"]["lower_tokens"]}
        for k in DEMO_CAPACITY:
            if getattr(args, k) is not None:
                caps[k] = int(getattr(args, k))
        config_path = write_config(out, caps)
    R.meta.update({
        "trace_version": TRACE_VERSION, "capacity_mode": "paper" if caps is None else
        ("demo" if args.capacity == "demo" else "custom"),
        "capacity_override": caps, "config_path": str(config_path),
        "memoir": _git_info(), "grid": 72, "fps": 24, "annotation_fps": 6,
        "edge_code": "cell*2 + (1 if vertical(down) edge else 0); cell = row*72 + col; right edge joins cell and cell+1, down edge joins cell and cell+72",
        "mask_codec": "row-major RLE over video_hw, u32 runs alternating 0/1 starting with a 0-run",
        "host": os.uname().nodename, "slurm_job": os.environ.get("SLURM_JOB_ID"),
        "torch": torch.__version__, "device": args.device,
        "args": vars(args),
    })
    origs = install_patches()
    R.meta["patched"] = list(INSTALLED)
    print(f"[trace] installed {len(INSTALLED)} patches; cuda={torch.cuda.is_available()} "
          f"capacity={R.meta['capacity_mode']} caps={caps}", flush=True)
    if args.device != "cpu" and not torch.cuda.is_available():
        raise SystemExit(3)

    def _on_term(signum, _frame):
        print(f"[trace] signal {signum}: writing partial trace", flush=True)
        try:
            R.write(out, partial=True)
        finally:
            os._exit(143)

    signal.signal(signal.SIGTERM, _on_term)
    argv = [
        "--config", str(config_path), "--dataset", "sav", "--split", args.split,
        "--video_ids", args.video, "--obj_id", str(args.obj_id), "--workers", "1",
        "--output_dir", str(out / "eval"), "--tqdm_disable",
        "--sam3_checkpoint", args.sam3_checkpoint, "--dataset_root", args.dataset_root,
        "--device", args.device,
    ]
    if args.max_frames is not None:
        argv += ["--max_frame_num_to_track", str(args.max_frames)]
    t0 = time.time()
    partial = True
    try:
        ev.main(argv)
        partial = False
    finally:
        R.meta["eval_wall_s"] = round(time.time() - t0, 1)
        _attach_region_counts()
        R.write(out, partial=partial)
    del origs


def _attach_region_counts():
    """Node-size consistency check needs per-region counts; computed post hoc."""
    import numpy as np

    blob = b"".join(R.bin.parts)
    for part in R.partitions.values():
        ref = part["labels"]
        lab = np.frombuffer(blob, dtype=BinWriter.CODES[ref["d"]], count=ref["n"], offset=ref["o"])
        part["_counts"] = np.bincount(lab.astype(np.int64))
    for ev_ in R.events:
        if ev_["kind"] == "insert":
            _check_sizes_post(ev_)
    for part in R.partitions.values():
        part.pop("_counts", None)


def _check_sizes_post(ev_):
    part = R.partitions.get(int(ev_.get("gframe", -10**9)))
    if part is None:
        return
    counts = part["_counts"]
    for row in ev_.get("na", []):
        frame, region, ntok0, carrier = row[1], row[2], row[3], row[11]
        if frame != ev_["gframe"] or region < 0 or carrier:
            continue
        R.checks["node_region_checked"] += 1
        if region >= len(counts) or int(counts[region]) != int(ntok0):
            R.checks["node_region_size_mismatch"] += 1


# ----------------------------------------------------------------------------------
# selftest (CPU only)
# ----------------------------------------------------------------------------------
def cmd_selftest(args):
    global R
    _bootstrap(cpu_only=True)
    import src.graph_memory.evaluation.sam3_video as ev  # noqa: F401
    import inspect

    import numpy as np
    import torch

    assert not torch.cuda.is_available(), "selftest must not see a GPU"
    import src.graph_memory.memory.edges.grouping.mst_agglomerative as mstmod
    import src.graph_memory.retrieval.selection.ppr as pprmod
    import src.graph_memory.retrieval.similarity.candidate as candmod
    from src.graph_memory.memory.spatial.edge import SpatialLinkage

    import trace_kernels as tk

    R = Recorder()
    origs = install_patches()
    print(f"[selftest] {len(INSTALLED)} patch targets resolved and wrapped:")
    for name in INSTALLED:
        print("   ", name)

    # Signatures the wrappers rely on (keyword names passed through by name).
    sig_checks = {
        "SpatialLinkage.build_partition_map": (SpatialLinkage.build_partition_map, ["_cache_key"]),
        "PPRGraphSelector.prepare_joint_similarity_action": (
            pprmod.PPRGraphSelector.prepare_joint_similarity_action, ["state", "seed_node_ids", "budget_multiplier"]),
    }
    from src.graph_memory.memory.lifecycle import deletion_manager as dmmod
    from src.graph_memory.memory.observation import temporal_linker as tlmod
    import src.graph_memory.retrieval.readout.fifo as fifomod
    from src.wrapper.memory_provider import SimilarityLayerMemoryProvider as P
    from src.wrapper.region_stability_routing import RegionPartitionStabilityTracker
    from src.graph_memory.memory.observation.incremental_builder import IncrementalMemoryBuilder
    from src.graph_memory.memory.lifecycle.anchor_manager import AnchorManager
    from src.graph_memory.memory.node_store.core import NodeLevelMemoryStore
    unwrapped = {
        "_fgal_njit": (origs["fgal"].py_func, ["joint_flat", "src", "dst", "threshold", "size_k", "min_size", "min_num_regions"]),
        "_iterate_ppr_columns": (origs["iterate"], ["transition", "teleport", "alpha", "iterations"]),
        "_native_qk_avg_maxsim_scores": (origs["avgmax"], ["q_projected", "candidate_k_projected", "candidate_mass",
                                                             "num_heads", "query_region_ids", "query_region_count"]),
    }
    sig_checks.update(unwrapped)
    for name, (fn, params) in sig_checks.items():
        fn = inspect.unwrap(fn)
        have = set(inspect.signature(fn).parameters) if not name.startswith("SpatialLinkage") else None
        if have is not None:
            missing = [p for p in params if p not in have]
            assert not missing, f"{name}: missing params {missing}"
    # Source-level checks of keyword names used inside wrappers (originals are wrapped, read source).
    src_checks = [
        (dmmod.SharedCapacityDeletionManager._apply_shared_capacity, ["plan_temporal_orphan_deletion(",
          "apply_shared_capacity_management(", "plan_bg_token_downsample_prefixes(", "get_ppr_node_utility_view(",
          "pre_delete_nodes(", "downsample_bg_tokens_rounds("]),
        (tlmod.plan_shared_capacity_deletion, ["_storage_unit_utility("]),
        (fifomod.build_graph_fifo_raw_token_slot_from_step, ["select_temporal_path_coverage_node_indices("]),
        (mstmod.MSTAgglomerativeGrouping.group.__wrapped__ if hasattr(mstmod.MSTAgglomerativeGrouping.group, "__wrapped__") else None, []),
    ]
    for fn, needles in src_checks:
        if fn is None:
            continue
        src_txt = inspect.getsource(fn)
        for nd in needles:
            assert nd in src_txt, f"{fn.__qualname__} no longer calls {nd}"
    import src.graph_memory.retrieval.fifo.inventory as invmod
    assert "build_graph_fifo_raw_token_slot_from_step(" in inspect.getsource(invmod)
    assert "_fgal_njit(" in inspect.getsource(mstmod.MSTAgglomerativeGrouping)
    assert "_coarsen_regions_dynamic_njit(" in inspect.getsource(mstmod.MSTAgglomerativeGrouping)
    assert "_iterate_ppr_columns(" in inspect.getsource(pprmod.PPRGraphSelector.compute_ppr)
    assert "_native_qk_avg_maxsim_scores(" in inspect.getsource(candmod.FrozenSAMCandidateRanker)
    for cls, names in ((P, ["_select_nodes_for_layer", "_score_candidates", "_compose_fifo_layer_bundle",
                            "_plan_fifo_pointer_phase", "_encode_obj_ptrs", "_native_noncond_obj_ptr_candidates",
                            "_select_long_term_obj_ptr_entries_by_storage_unit_ppr", "_selected_cond_outputs",
                            "_graph_fifo_long_term_action_cap"]),
                       (RegionPartitionStabilityTracker, ["classify"]),
                       (IncrementalMemoryBuilder, ["add_frame"]), (AnchorManager, ["pre_delete_nodes"]),
                       (NodeLevelMemoryStore, ["downsample_bg_tokens_rounds", "token_downsample_state",
                                               "total_token_count", "get_slot"])):
        for n in names:
            assert callable(getattr(cls, n, None)), f"{cls.__name__}.{n} missing"
    print("[selftest] signatures / call sites OK")

    # ---------------------------------------------------------------- FGAL
    R.active = True
    n_cases = 0
    if args.quick:
        args.seeds = 1
    c_list, s_list = ((3, 16), (0, 2)) if args.quick else ((3, 16, 64, 256), (0, 2, 6))
    for seed in range(args.seeds):
        for C in c_list:
            for smooth in s_list:
                for max_regions in (100, 6):
                    rng = np.random.default_rng(1000 * seed + C + smooth)
                    x = rng.standard_normal((C, 72, 72)).astype(np.float32)
                    if smooth:
                        k = 2 * smooth + 1
                        xt = torch.from_numpy(x)[None]
                        x = torch.nn.functional.avg_pool2d(xt, k, 1, smooth, count_include_pad=False)[0].numpy()
                        # piecewise structure so regions form
                        blocks = rng.standard_normal((C, 6, 6)).astype(np.float32) * 3
                        x = x + np.kron(blocks, np.ones((1, 12, 12), np.float32))
                    feats = torch.from_numpy(x)[None]
                    link = SpatialLinkage(mst_distance_threshold=1.25, mst_edge_window=1, mst_size_k=0.3,
                                          mst_min_size=30, mst_min_num_regions=1, mst_max_num_regions=max_regions,
                                          edge_metric_max_pooled_tokens=64, device="cpu")
                    key = 10_000 + n_cases
                    region_map = link.build_partition_map(feats, final_hw=(72, 72), _cache={}, _cache_key=key)
                    part = R.partitions[key]
                    lab = region_map.reshape(-1).numpy()
                    assert part["labels_match_original"], f"FGAL log labels differ (seed={seed} C={C})"
                    assert part["replay_ok"], f"merge replay differs (seed={seed} C={C} smooth={smooth})"
                    # independent replay from the stored bytes
                    blob = b"".join(R.bin.parts)
                    def arr(ref):
                        return np.frombuffer(blob, dtype=BinWriter.CODES[ref["d"]], count=ref["n"], offset=ref["o"])
                    codes = arr(part["merge_codes"]).astype(np.int64)
                    u, v = tk.decode_edge_code(codes, 72)
                    pairs = list(zip(u, v))
                    if "coarsen_pairs" in part:
                        cp = arr(part["coarsen_pairs"]).astype(np.int64).reshape(-1, 2)
                        pairs += [tuple(p) for p in cp]
                    rep = tk.replay_merges(72 * 72, pairs)
                    assert tk.same_partition(rep, lab)
                    stored = arr(part["labels"])
                    assert np.array_equal(stored.astype(np.int64), lab.astype(np.int64))
                    # unique merges <= N - 1 and region count consistent
                    n_merge = len(codes) + part.get("coarsen_count", 0)
                    assert n_merge == 72 * 72 - part["n_regions"], (n_merge, part["n_regions"])
                    n_cases += 1
                    if args.verbose:
                        print(f"   seed={seed} C={C} smooth={smooth} cap={max_regions}: regions={part['n_regions']} "
                              f"raw={part['raw_regions']} phases={part['phase_counts']} "
                              f"coarsen={part.get('coarsen_count', 0)}")
    c = R.checks
    assert c["fgal_label_mismatch"] == 0 and c["fgal_status_mismatch"] == 0 and c["partition_replay_fail"] == 0
    assert c["coarsen_mismatch"] == 0
    print(f"[selftest] FGAL: {n_cases} partitions via SpatialLinkage.build_partition_map -> group -> "
          f"patched kernel: labels identical, merge replay == final labels "
          f"(raw-root identical in {c['fgal_calls'] - c['fgal_raw_root_mismatch']}/{c['fgal_calls']}, "
          f"coarsen calls={c['coarsen_calls']})")

    # ---------------------------------------------------------------- PPR
    sel = pprmod.PPRGraphSelector(token_budget_per_step=5184, node_budget_per_step=50, ppr_alpha=0.5,
                                  ppr_n_iter=10, ppr_min_score=1e-8, device="cpu")
    for seed in range(args.seeds):
        g = torch.Generator().manual_seed(seed)
        n = 40 + 13 * seed
        a = torch.rand((n, n), generator=g)
        a = a * (torch.rand((n, n), generator=g) < 0.15)
        a = (a + a.T) / 2
        seeds = sorted(set(torch.randint(0, n, (5,), generator=g).tolist()))
        teleport = torch.zeros((n, 1))
        teleport[seeds, 0] = 1.0 / len(seeds)
        trans = pprmod._normalized_ppr_transition(a)
        ref = origs["iterate"](trans, teleport, alpha=0.5, iterations=10)
        R.cur = {}
        R.ppr_pending = None
        got = pprmod._iterate_ppr_columns(trans, teleport, alpha=0.5, iterations=10)  # patched
        assert torch.equal(got, ref)
        p = R.ppr_pending
        assert p is not None and p["match"] and p["last_equal"], p and {k: p[k] for k in ("match", "last_equal")}
        assert len(p["vecs"]) == 11
        assert np.array_equal(p["vecs"][-1], ref[:, 0].numpy())
        # full compute_ppr path through the patched module global
        R.ppr_pending = None
        out = sel.compute_ppr(a, seeds, torch.zeros(len(seeds)))
        assert R.ppr_pending is not None and torch.equal(out, origs["iterate"](trans, teleport, alpha=0.5, iterations=10)[:, 0])
        R.cur = None
    print(f"[selftest] PPR: logging _iterate_ppr_columns == original (torch.equal) and last logged "
          f"iterate == returned vector on {args.seeds} random graphs; 11 iterates (restart + 10)")

    # ---------------------------------------------------------------- candidate per-region copy
    for seed in range(args.seeds):
        g = torch.Generator().manual_seed(seed)
        q = torch.randn((1, 5184, 256), generator=g)
        k = torch.randn((37, 64, 256), generator=g)
        mass = torch.rand((37, 64), generator=g)
        mass[:, 50:] = 0
        rid = torch.randint(0, 9, (5184,), generator=g)
        rid[:9] = torch.arange(9)
        ref = origs["avgmax"](q, k, mass, num_heads=1, query_region_ids=rid, query_region_count=9)
        pr = per_region_avg_maxsim(candmod, q, k, mass, num_heads=1, query_region_ids=rid, query_region_count=9)
        assert torch.equal(pr.amax(dim=1), ref), "per-region Avg-MaxSim copy differs"
    print("[selftest] Avg-MaxSim per-region copy: amax over regions == original scores (torch.equal)")

    # ---------------------------------------------------------------- graph snapshot / diff / replay
    import random
    from types import SimpleNamespace as NS

    import read_trace

    rng = random.Random(7)
    mem = NS(nodes={}, edges=[], storage_units={}, temporal_unit_edges={}, attached_node_metadata={},
             middle_term_frame_indices=[])
    store = NS(token_downsample_state=lambda: {nid: (n.region.n_tokens - n._pooled, bool(n.is_fg))
                                               for nid, n in mem.nodes.items()})
    R2 = Recorder()
    prev = snapshot(mem, store)
    next_id = 0
    for step in range(40):
        for _ in range(rng.randint(0, 6)):  # add nodes
            mem.nodes[next_id] = NS(region=NS(region_idx=rng.randint(0, 9), n_tokens=rng.randint(30, 900)),
                                    frame_idx=step, is_fg=rng.random() < 0.3, fg_ratio=rng.random(),
                                    storage_unit_id=step, temporal_parent_node_id=-1,
                                    temporal_match_score=float("nan"), ever_temporal_linked=False,
                                    is_structural_anchor=False, anchor_id=-1, is_anchor_memory=False,
                                    fg_fallback_promoted=False, original_fg_token_count=0,
                                    token_bbox=(0.0, 1.0, 2.0, 3.0), _pooled=0)
            next_id += 1
        ids = list(mem.nodes)
        if len(ids) > 3:
            for _ in range(rng.randint(0, 3)):
                a, b = rng.sample(ids, 2)
                mem.edges.append(NS(src_node_id=a, dst_node_id=b, edge_type=rng.randint(0, 2), weight=rng.random()))
            for _ in range(rng.randint(0, 2)):  # delete nodes and their edges
                gone = rng.choice(list(mem.nodes))
                mem.nodes.pop(gone)
                mem.edges = [e for e in mem.edges if gone not in (e.src_node_id, e.dst_node_id)]
            for n in list(mem.nodes.values())[:2]:  # downsample tokens
                n._pooled += 1
        mem.storage_units[step] = NS(frame_idx=step, member_node_ids=[k for k, n in mem.nodes.items() if n.frame_idx == step],
                                     is_fg=None if step % 3 else True, prev_unit_id=step - 1, next_unit_id=-1,
                                     redundancy_processed=False)
        if step > 0 and step - 1 in mem.storage_units:
            mem.storage_units[step - 1].next_unit_id = step
            mem.temporal_unit_edges[(step - 1, step)] = NS(weight=rng.random())
        if step > 5 and rng.random() < 0.3:
            old = min(mem.storage_units)
            mem.storage_units.pop(old)
            mem.temporal_unit_edges = {k: v for k, v in mem.temporal_unit_edges.items() if old not in k}
        mem.attached_node_metadata = {k: 1 for k in rng.sample(list(mem.nodes), min(2, len(mem.nodes)))}
        mem.middle_term_frame_indices = list(range(max(0, step - 4), step + 1))
        cur = snapshot(mem, store)
        R2.emit_diff("insert", prev, cur)
        prev = cur
    g = read_trace.GraphReplay()
    for e in json.loads(json.dumps(R2.events)):
        g.apply(e)
    assert g.matches(json.loads(json.dumps(snapshot_json(prev)))), "graph event replay != final snapshot"
    print(f"[selftest] graph snapshot/diff/replay: {len(R2.events)} synthetic events replay to the final graph "
          f"({len(prev['nodes'])} nodes, {len(prev['edges'])} edges, {len(prev['units'])} units)")

    # ---------------------------------------------------------------- writer / reader round trip
    tmp = Path(args.tmp)
    R.active = False
    R.frames = {0: {"t": 0, "mask": R.bin.add(mask_rle(np.eye(8, dtype=bool)), "u32")}}
    R.meta.update({"video": "selftest", "video_hw": [8, 8], "num_frames": 1})
    R.write(tmp)
    import read_trace
    tr = read_trace.load(tmp)
    m = read_trace.decode_mask(tr, tr["frames"][0])
    assert np.array_equal(m, np.eye(8, dtype=bool))
    print(f"[selftest] writer/reader round trip OK ({tmp})")
    print("[selftest] ALL PASSED")


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    sub = ap.add_subparsers(dest="cmd", required=True)
    r = sub.add_parser("run", help="run the evaluator once with tracing (inside a SLURM GPU job)")
    r.add_argument("--out", required=True)
    r.add_argument("--video", default="sav_029254")
    r.add_argument("--obj_id", type=int, default=0)
    r.add_argument("--split", default="val")
    r.add_argument("--dataset_root", default="/work/u2045749/memoir_frames",
                   help="root holding sav_val/{JPEGImages_24fps,Annotations_6fps}/<video>")
    r.add_argument("--sam3_checkpoint",
                   default="/work/u2045749/Memory-Framework-for-Video-Object-Segmentation/sam3_repo/checkpoints/sam3.pt")
    r.add_argument("--capacity", choices=["paper", "demo"], default="paper",
                   help="paper: release config unchanged; demo: reduced node/token capacities "
                        f"{DEMO_CAPACITY} so management events fire on a short clip")
    for k in DEMO_CAPACITY:
        r.add_argument(f"--{k}", type=int, default=None, help="override one capacity (writes a config copy)")
    r.add_argument("--topk_iter", type=int, default=64, help="PPR entries stored per iteration")
    r.add_argument("--max_frames", type=int, default=None, help="debug: limit tracked frames")
    r.add_argument("--device", default="cuda")
    s = sub.add_parser("selftest", help="CPU-only verification of patches and logging copies")
    s.add_argument("--seeds", type=int, default=3)
    s.add_argument("--quick", action="store_true",
                   help="login-node mode: 1 seed, 8 FGAL grids (the SLURM preflight runs the full set)")
    s.add_argument("--tmp", default=str(Path(os.environ.get("TMPDIR", "/tmp")) / "memoir_trace_selftest"))
    s.add_argument("--verbose", action="store_true")
    args = ap.parse_args()
    if args.cmd == "run":
        cmd_run(args)
    else:
        cmd_selftest(args)


if __name__ == "__main__":
    main()
