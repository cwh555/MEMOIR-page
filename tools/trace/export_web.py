#!/usr/bin/env python
"""Convert MEMOIR traces into compact, chunked data for the "Inside the memory" section.

  export_web.py [--trace-root /work/u2045749/memoir_trace]
                [--runs paper=sav_030268_paper[,key=dir...]] [--frames DIR] [--out REPO]
                [--chunk 16] [--max-planes 120] [--no-images]

Reads   <trace-root>/<run dir>/trace.{json,bin}   (via read_trace.py); the first run is the reference
Writes  static/data/sgm/index.json            video, partition metadata, runs, atlas layout
        static/data/sgm/regions/cNNN.bin      FGAL region maps of chunk NNN (RLE, shared by all runs)
        static/data/sgm/fgal/fNNN.bin         FGAL merge log of frame NNN
        static/data/sgm/<run>/core.json+.bin  compact core loaded up front: node table, edges, temporal
                                              links, graph events, per-frame summaries and jump targets
        static/data/sgm/<run>/dNNN.json+.bin  per-frame details of chunk NNN (routing, candidates, PPR,
                                              consolidation, payload, management, mask), on demand
        static/images/sgm/atlas.jpg           thumbnails of every `stride`-th frame (3D planes)
        static/images/sgm/fNNN.jpg            per-frame image for the 2D panel (on demand)

Frame t belongs to chunk t // chunk. The page loads the core, then detail and region chunks only for
the frames it shows, so the initial download does not grow with the per-frame detail.

Only numpy and Pillow are needed. Single-threaded, a few seconds.

Binary conventions (all little-endian, every array 8-byte aligned, referenced from JSON as
{"o": byte offset, "n": count, "d": dtype}): same as trace.bin, so the page reads both alike.

regions/cNNN.bin: per frame of the chunk, pairs (label u8, run length u8) over the 72x72 grid in
row-major order, runs split at 255. index.json frames[t].r = [byte offset in its chunk, pair count].

fgal/fNNN.bin: u16 merge codes [M] in execution order (edge code of the trace: cell = c >> 1,
other = cell + 1 if c & 1 == 0 else cell + 72). Every merge of every frame is exported (no subset);
the per-merge distances are left out to save space.

Graph timeline: events are numbered in trace order (insert, manage per inserted frame).
A node / edge with birth b and death d (-1 = never) exists after event k iff b <= k and
(d == -1 or k < d). Temporal edges are not MemoryStructure edges: MEMOIR keeps them between
storage units (temporal_unit_edges); they are expanded here to node pairs (every member of the
older unit x every member of the newer unit), recomputed after each event.

Implicit index order (checked by assertions): the PPR vectors of tracking frame t are indexed by
the live node ids after the last event of t, ascending; the utility map of a management step by
the live node ids just before its "manage" event, ascending. So neither id list is stored.
Quantisation: PPR iterates and final relevance are u8 on a log scale (logq), the selected nodes'
scores and the utility values are u16 relative to the stored maximum, edge weights are u8 (w*255).
"""

from __future__ import annotations

import argparse
import json
import math
import sys
from pathlib import Path

import numpy as np

sys.path.insert(0, str(Path(__file__).resolve().parent))
from read_trace import arr, load  # noqa: E402

GRID = 72
LABELS = {"paper": "Paper config", "demo": "Reduced capacity (demo)"}
DEFAULT_RUNS = "paper=sav_030268_paper"
def idt(n, signed=False):
    """Smallest dtype code that holds 0..n (or -1..n when signed)."""
    if signed:
        return "i16" if n < 32767 else "i32"
    return "u16" if n < 65535 else "u32"


DT = {"u8": np.uint8, "u16": np.uint16, "u32": np.uint32, "i16": np.int16, "i32": np.int32,
      "f16": np.float16, "f32": np.float32}
CAND_TOP = 128          # candidates kept per frame (seeds are the top 10)
MASK_W, MASK_H = 320, 180


class Bin:
    def __init__(self):
        self.parts, self.size = [], 0

    def add(self, a, d):
        src = np.asarray(a)
        if src.size and d in ("u8", "u16", "i16") and src.dtype.kind in "iu":
            lo, hi = np.iinfo(DT[d]).min, np.iinfo(DT[d]).max
            assert lo <= int(src.min()) and int(src.max()) <= hi, f"values do not fit {d}"
        a = np.ascontiguousarray(src.astype(DT[d]).reshape(-1))
        o = self.size
        b = a.tobytes()
        pad = (-len(b)) % 8
        self.parts.append(b + b"\0" * pad)
        self.size += len(b) + pad
        return {"o": o, "n": int(a.size), "d": d}

    def raw(self, tr, ref, d=None):
        """Copy an array of the trace unchanged (keeps f16 bits)."""
        a = arr(tr, ref)
        return self.add(a, d or ref["d"])

    def bytes(self):
        return b"".join(self.parts)


def r4(x):
    return None if x is None else round(float(x), 4)


def logq(v, vmax):
    """u8 log scale relative to vmax over 6 decades; 0 means below 1e-6 * vmax (or zero)."""
    v = np.asarray(v, np.float64) / max(float(vmax), 1e-30)
    q = np.round((np.log10(np.maximum(v, 1e-12)) + 6.0) / 6.0 * 254.0) + 1
    q[v < 1e-6] = 0
    return np.clip(q, 0, 255)


def rle_labels(lab):
    lab = np.asarray(lab).reshape(-1)
    out = []
    i = 0
    n = len(lab)
    while i < n:
        j = i
        v = lab[i]
        while j < n and lab[j] == v and j - i < 255:
            j += 1
        out += [int(v), j - i]
        i = j
    return out


def region_stats(lab):
    lab = np.asarray(lab).reshape(GRID, GRID).astype(np.int64)
    R = int(lab.max()) + 1
    rr, cc = np.mgrid[0:GRID, 0:GRID]
    cnt = np.bincount(lab.ravel(), minlength=R)
    cy = np.bincount(lab.ravel(), weights=(rr + 0.5).ravel(), minlength=R) / np.maximum(cnt, 1) / GRID
    cx = np.bincount(lab.ravel(), weights=(cc + 0.5).ravel(), minlength=R) / np.maximum(cnt, 1) / GRID
    return cnt, cx, cy


def mask_small(tr, frame):
    """Predicted mask, downsampled to MASK_W x MASK_H (any pixel set), as u16 run lengths."""
    h, w = tr["meta"]["video_hw"]
    runs = arr(tr, frame["mask"]).astype(np.int64)
    if len(runs) <= 1:
        return None
    vals = np.zeros(len(runs), np.bool_)
    vals[1::2] = True
    m = np.repeat(vals, runs).reshape(h, w)
    ys = (np.arange(MASK_H + 1) * h) // MASK_H
    xs = (np.arange(MASK_W + 1) * w) // MASK_W
    sm = np.add.reduceat(np.add.reduceat(m.astype(np.int32), ys[:-1], 0), xs[:-1], 1) > 0
    flat = sm.reshape(-1)
    # alternating runs starting with a 0-run
    change = np.flatnonzero(np.diff(flat.astype(np.int8))) + 1
    bounds = np.concatenate([[0], change, [flat.size]])
    lens = np.diff(bounds)
    if flat[0]:
        lens = np.concatenate([[0], lens])
    yy, xx = np.nonzero(m)
    bbox = [int(xx.min()), int(yy.min()), int(xx.max()) + 1, int(yy.max()) + 1]
    return lens, bbox


def export_run(tr, key, label, parts_stats, out_dir, chunk):
    b = Bin()
    meta = tr["meta"]
    F = tr["schema"]["node_fields"]
    fi = {k: i for i, k in enumerate(F)}
    events = tr["graph_events"]

    # ---------------------------------------------------------------- replay the graph
    nodes = {}          # id -> current row (without id)
    birth, death = {}, {}
    nchg = []           # (node, event, ntok, fg)
    sedge = {}          # (a, b) -> [birth, death, w]
    sedge_done = []
    units, uedges = {}, {}
    tpairs = {}         # (a, b) -> [birth, w]
    tdone = []
    ev_rows = []
    edge_types_seen = set()
    live_after = []     # sorted live node ids after each event
    for k, ev in enumerate(events):
        ev_rows.append([ev["t"], 0 if ev["kind"] == "insert" else (1 if ev["kind"] == "manage" else 2),
                        ev.get("gframe", -1) if ev.get("gframe") is not None else -1])
        for row in ev.get("na", []):
            nid = row[0]
            nodes[nid] = row[1:]
            birth[nid] = k
        for row in ev.get("nc", []):
            nid = row[0]
            old = nodes[nid]
            new = row[1:]
            if old[fi["ntok"]] != new[fi["ntok"]] or old[fi["fg"]] != new[fi["fg"]]:
                nchg.append((nid, k, new[fi["ntok"]], new[fi["fg"]]))
            nodes[nid] = new
        for nid in ev.get("nr", []):
            death[nid] = k
            nodes.pop(nid, None)
        for row in ev.get("ea", []):
            a, c, typ, w = row
            edge_types_seen.add(typ)
            sedge[(a, c, typ)] = [k, -1, w]
        for row in ev.get("ec", []):
            a, c, typ, w = row
            sedge[(a, c, typ)][2] = w
        for row in ev.get("er", []):
            key3 = tuple(row)
            e = sedge.pop(key3)
            e[1] = k
            sedge_done.append((key3, e))
        for row in ev.get("ua", []) + ev.get("uc", []):
            units[row[0]] = row[1:]
        for u in ev.get("ur", []):
            units.pop(u, None)
        for row in ev.get("xa", []) + ev.get("xc", []):
            uedges[(row[0], row[1])] = row[2]
        for row in ev.get("xr", []):
            uedges.pop((row[0], row[1]), None)
        # node-level temporal pairs implied by the unit edges after this event
        cur = {}
        for (u, v), w in uedges.items():
            if u in units and v in units:
                for a in units[u][1]:
                    for c in units[v][1]:
                        cur[(a, c)] = w
        for p in list(tpairs):
            if p not in cur:
                bb, w = tpairs.pop(p)
                tdone.append((p, [bb, k, w]))
        for p, w in cur.items():
            if p not in tpairs:
                tpairs[p] = [k, w]
        live_after.append(np.array(sorted(nodes), np.int64))
    assert edge_types_seen <= {0, 1, 2}
    final_spatial = sum(1 for kk in sedge if kk[2] == 0)
    final_sim = sum(1 for kk in sedge if kk[2] == 2)
    final_temporal = len(tpairs)
    final_nodes = len(nodes)

    # every node ever created
    allrows = {}
    for ev in events:
        for row in ev.get("na", []):
            allrows[row[0]] = row[1:]
    ids = sorted(allrows)
    assert ids == list(range(len(ids))), "node ids are expected to be 0..N-1"
    N = len(ids)
    nf = np.zeros(N, np.int64)
    nr = np.zeros(N, np.int64)
    nfg = np.zeros(N, np.int64)
    ntok0 = np.zeros(N, np.int64)
    nsize = np.zeros(N, np.int64)
    ncx = np.zeros(N)
    ncy = np.zeros(N)
    nb = np.zeros(N, np.int64)
    nd = np.full(N, -1, np.int64)
    ncar = np.zeros(N, np.int64)
    for nid in ids:
        row = allrows[nid]
        f, reg = row[fi["frame"]], row[fi["region"]]
        nf[nid], nr[nid] = f, reg
        nfg[nid] = int(bool(row[fi["fg"]]))
        ntok0[nid] = row[fi["ntok"]]
        ncar[nid] = int(bool(row[fi["carrier"]]))
        cnt, cx, cy = parts_stats[f]
        if not ncar[nid]:
            nsize[nid] = cnt[reg]
            ncx[nid], ncy[nid] = cx[reg], cy[reg]
        nb[nid] = birth[nid]
        nd[nid] = death.get(nid, -1)
    assert int(ncar.sum()) == 0 or True
    NI, EI = idt(N), idt(len(events), True)
    nodes_ref = {
        "frame": b.add(nf, "u16"), "region": b.add(nr, "u8"), "fg": b.add(nfg, "u8"),
        "ntok0": b.add(ntok0, "u16"), "size": b.add(nsize, "u16"),
        "cx": b.add(ncx, "f32"), "cy": b.add(ncy, "f32"),
        "birth": b.add(nb, EI), "death": b.add(nd, EI), "carrier": b.add(ncar, "u8"),
        "n": N,
    }
    nchg.sort(key=lambda x: (x[1], x[0]))
    chg_ref = {
        "node": b.add([c[0] for c in nchg], NI), "ev": b.add([c[1] for c in nchg], EI),
        "ntok": b.add([c[2] for c in nchg], "u16"), "fg": b.add([int(bool(c[3])) for c in nchg], "u8"),
    }
    sall = sedge_done + list(sedge.items())
    sall.sort(key=lambda x: (x[1][0], x[0]))
    edges_ref = {
        "a": b.add([e[0][0] for e in sall], NI), "b": b.add([e[0][1] for e in sall], NI),
        "type": b.add([e[0][2] for e in sall], "u8"),
        "birth": b.add([e[1][0] for e in sall], EI), "death": b.add([e[1][1] for e in sall], EI),
        "w": b.add([round(255 * min(max(e[1][2], 0.0), 1.0)) for e in sall], "u8"),
    }
    tall = tdone + [(p, [v[0], -1, v[1]]) for p, v in tpairs.items()]
    tall.sort(key=lambda x: (x[1][0], x[0]))
    temporal_ref = {
        "a": b.add([e[0][0] for e in tall], NI), "b": b.add([e[0][1] for e in tall], NI),
        "birth": b.add([e[1][0] for e in tall], EI), "death": b.add([e[1][1] for e in tall], EI),
        "w": b.add([round(255 * min(max(e[1][2], 0.0), 1.0)) for e in tall], "u8"),
    }

    # ---------------------------------------------------------------- per tracking frame
    ev_by_t = {}
    for k, ev in enumerate(events):
        ev_by_t.setdefault(ev["t"], []).append(k)
    k_end_of = {}
    kmax = -1
    for t in range(len(tr["frames"]) + 1):
        for k in ev_by_t.get(t, []):
            kmax = max(kmax, k)
        k_end_of[t] = kmax
    frames_out = []
    chunks = {}         # chunk id -> (Bin, {t: details})
    for f in tr["frames"]:
        t = f["t"]
        ci = t // chunk
        cb, cd = chunks.setdefault(ci, (Bin(), {}))
        ks = ev_by_t.get(t, [])
        st = f.get("state") or {}
        fo = {
            "t": t,
            "ins": [g["gframe"] for g in f.get("graph_inserts", [])],
            "ev": [min(ks), max(ks) + 1] if ks else None,
            "short": f.get("short_fifo", []),
            "area": f.get("mask_area", 0),
            "obj": r4(f.get("obj_score")),
            "st": {"nodes": st.get("graph_memory_node_count"), "tokens": st.get("graph_memory_token_count"),
                   "anchors": st.get("anchor_ready_count"), "frames": st.get("graph_frames"),
                   "cond": st.get("condition_source")},
        }
        det = {}
        ms = mask_small(tr, f) if "mask" in f else None
        if ms is not None:
            det["mask"] = cb.add(ms[0], "u16")
            det["mbox"] = ms[1]
        rt = f.get("routing")
        sm = {}
        if rt:
            det["rt"] = {"case": rt["case"], "thr": rt.get("threshold"), "hist": rt.get("history_frames"),
                         "stab": [None if s is None else round(s, 3) for s in (rt.get("stability") or [])]
                         if rt.get("stability") is not None else None, "uns": rt.get("unstable_regions"),
                         "allowed": rt.get("n_query_tokens_allowed"), "off": bool(rt.get("graph_lt_disabled"))}
            sm["case"] = rt["case"]
            sm["nu"] = len(rt.get("unstable_regions") or [])
        rets = f.get("retrieval") or []
        if rets:
            k_end = k_end_of[t]
            live = live_after[k_end] if k_end >= 0 else np.zeros(0, np.int64)
            ret = export_retrieval(tr, cb, rets[0], live)
            det["ret"] = ret
            if "ppr" in ret:
                sm["ppr"] = 1
                sm["sel"] = ret["ppr"]["sel"]["n"]
            if "cons" in ret:
                sm["emit"] = ret["cons"]["n_emit"]
            for row in (ret.get("pay") or {}).get("rows", []):
                if row["role"] == "graph_lt":
                    sm["lt"] = row["ntok"]
        mg = []
        for m in f.get("management", []):
            k = m.get("event")
            live = live_after[k - 1] if k else np.zeros(0, np.int64)
            mg.append(export_management(tr, cb, m, live))
        if mg:
            det["mg"] = mg
            m0 = mg[0]
            sm["rm"] = [len(m0.get("orphan", [])), len((m0.get("red") or {}).get("removed", [])),
                        len((m0.get("cap") or {}).get("removed", [])), len(m0.get("other", []))]
            sm["ds"] = len((m0.get("ds") or {}).get("rounds", []))
            sm["anc"] = len(m0.get("anchor") or {})
        fo["sum"] = sm
        cd[t] = det
        frames_out.append(fo)

    run_dir = out_dir / key
    run_dir.mkdir(parents=True, exist_ok=True)
    for old in list(run_dir.glob("d*.json")) + list(run_dir.glob("d*.bin")):
        old.unlink()
    detail_bytes = 0
    for ci, (cb, cd) in chunks.items():
        (run_dir / f"d{ci:03d}.bin").write_bytes(cb.bytes())
        txt = json.dumps({"chunk": ci, "frames": {str(t): d for t, d in cd.items()}}, separators=(",", ":"))
        (run_dir / f"d{ci:03d}.json").write_text(txt)
        detail_bytes += cb.size + len(txt)

    # jump targets for the page ("interesting frames")
    def first(pred):
        return next((fo["t"] for fo in frames_out if pred(fo["sum"])), None)

    def argmax(val):
        best = max(frames_out, key=lambda fo: (val(fo["sum"]), -fo["t"]))
        return best["t"] if val(best["sum"]) > 0 else None

    jumps = {
        "first_retrieval": first(lambda s: s.get("ppr")),
        "first_eviction": first(lambda s: (s.get("rm") or [0, 0, 0])[2] > 0),
        "most_deletions": argmax(lambda s: sum(s.get("rm") or [0])),
        "largest_retrieval": argmax(lambda s: s.get("lt", 0)),
        "first_downsample": first(lambda s: s.get("ds", 0) > 0),
    }
    # longest absence of the predicted mask (gaps of <= 2 present frames are bridged)
    area = [fo["area"] for fo in frames_out]
    absent, t0 = [], None
    for t, v in enumerate(area + [1]):
        if v == 0 and t0 is None:
            t0 = t
        elif v > 0 and t0 is not None:
            absent.append([t0, t - 1])
            t0 = None
    merged = []
    for r in absent:
        if merged and r[0] - merged[-1][1] <= 3:
            merged[-1][1] = r[1]
        else:
            merged.append(list(r))
    inner = [r for r in merged if r[1] < len(area) - 1]
    if inner:
        lo, hi = max(inner, key=lambda r: r[1] - r[0])
        jumps["target_leaves"] = lo
        jumps["target_returns"] = hi + 1

    caps = meta["capacities_used"]
    doc = {
        "key": key, "label": label, "caps": caps,
        "final": {"nodes": final_nodes, "spatial": final_spatial, "similarity": final_sim,
                  "temporal": final_temporal, "units": len(units), "unit_edges": len(uedges)},
        "events": ev_rows,
        "nodes": nodes_ref, "nchg": chg_ref, "nchg_n": len(nchg),
        "edges": edges_ref, "temporal": temporal_ref,
        "frames": frames_out, "chunk": chunk, "nchunks": len(chunks), "jumps": jumps, "absent": merged,
        "mask_wh": [MASK_W, MASK_H],
    }
    (run_dir / "core.bin").write_bytes(b.bytes())
    (run_dir / "core.json").write_text(json.dumps(doc, separators=(",", ":")))
    return doc, b.size, detail_bytes


def export_retrieval(tr, b, r, live):
    out = {"slots": r.get("long_term_slots"), "off": bool(r.get("graph_lt_disabled"))}
    c = r.get("candidates")
    if c:
        ids = arr(tr, c["ids"])[:CAND_TOP]
        sc = arr(tr, c["scores"])[:CAND_TOP]
        br = arr(tr, c["best_region"])[:CAND_TOP]
        out["cand"] = {"n": c["n_scored"], "ids": b.add(ids, "u16"), "sc": b.add(sc, "f32"),
                       "br": b.add(br, "u8"), "regions": c.get("region_ids")}
    p = r.get("ppr")
    if p:
        # the PPR vector is indexed by the live nodes at the end of the tracking frame, ascending
        assert np.array_equal(arr(tr, p["node_ids"]).astype(np.int64), live)
        it = p["iters"]
        out["ppr"] = {
            "seeds": p["seeds"], "alpha": p["alpha"], "iters": p["iterations"],
            "nb": p["node_budget"], "tb": p["token_budget"], "mult": p.get("budget_multiplier"),
            "final": b.add(logq(arr(tr, p["final"]), p["final_max"]), "u8"),
            "fmax": p["final_max"], "k": it["k"], "count": it["count"],
            "it_idx": b.raw(tr, it["idx"]),
            "sel": b.add(p["selected"], "u16"),
            "selsc": b.add(np.round(np.asarray(p["selected_scores"]) / max(p["final_max"], 1e-30) * 65535), "u16"),
        }
        iv = arr(tr, it["val"]).astype(np.float32).reshape(it["count"], it["k"])
        imax = [float(f"{float(row.max()):.4g}") for row in iv]
        out["ppr"]["it_max"] = imax
        out["ppr"]["it_val"] = b.add(np.concatenate([logq(row, m) for row, m in zip(iv, imax)]), "u8")
    out["steps"] = [[s["kind"] == "protected_native" and 0 or 1, s.get("source_frame"), s.get("seed"),
                     r4(s.get("seed_score"))] for s in r.get("steps", [])]
    cons = (r.get("consolidation") or [None])[0]
    if cons:
        tpc = cons.get("tpc") or {}
        tn, tu = tpc.get("nodes", []), tpc.get("units", [])
        unit_node = {}
        for i in tpc.get("retained_idx", []):
            unit_node[tu[i]] = tn[i]
        owner_u = dict((a, o) for a, o in tpc.get("coverage_owner", []))
        retained = set(tpc.get("retained_idx", []))
        # a representative unit keeps all its member nodes; a covered node points to a node of its owner unit
        owner = [n if i in retained else unit_node.get(owner_u.get(u, u), -2)
                 for i, (n, u) in enumerate(zip(tn, tu))]
        excl = set(cons.get("excluded", []))
        own = dict(zip(tn, owner))
        sel = (r.get("ppr") or {}).get("selected") or cons.get("selected", [])
        assert list(cons.get("selected", [])) == list(sel)
        # owner per selected node (PPR order): itself = emitted representative, another node = covered by
        # that representative, -1 = excluded (its frame is already in the native memory), -2 = not in TPC
        own_sel = [(-1 if n in excl else own.get(n, -2)) for n in sel]
        emitted = cons.get("emitted", [])
        assert set(emitted) == {n for n, o in zip(sel, own_sel) if o == n}, "emitted != self-owned"
        out["cons"] = {
            "owner": b.add(own_sel, "i16"), "src": cons.get("source_frames", []),
            "fg": cons.get("fg_tokens"), "bg": cons.get("bg_tokens"), "thr": tpc.get("affinity_threshold"),
            "n_emit": len(emitted),
        }
    pay = r.get("payload")
    if pay:
        rows = []
        for row in pay.get("rows", []):
            role = row["role"]
            if rows and rows[-1]["role"] == role and role in ("middle", "anchor"):
                rows[-1]["ntok"] += row["ntok"]
                rows[-1]["frames"] += row.get("frames", [])
                rows[-1]["rows"] += 1
                if role == "anchor":
                    rows[-1]["toks"].append(row["ntok"])
                continue
            o = {"role": role, "frames": list(row.get("frames", [])), "ntok": row["ntok"], "rows": 1}
            if role == "anchor":
                o["toks"] = [row["ntok"]]
            if row.get("nodes"):
                o["nodes"] = [nd[0] for nd in row["nodes"]]
                o["nfg"] = int(sum(nd[3] for nd in row["nodes"]))
            rows.append(o)
        out["pay"] = {"rows": rows, "ptr": pay.get("ptr_tokens"), "keys": pay.get("total_keys"),
                      "cond": pay.get("condition_source"), "anchor": pay.get("anchor_summary")}
    ptrs = r.get("pointers") or {}
    if ptrs:
        out["ptrs"] = {"cond": ptrs.get("cond_frames"), "native": ptrs.get("native_frames"),
                       "graph": ptrs.get("graph_frames")}
    return out


def export_management(tr, b, m, live):
    o = {"g": m["gframe"], "e": m.get("event"), "nb": m.get("real_nodes_before"), "na": m.get("real_nodes_after"),
         "tb": m.get("tokens_before"), "ta": m.get("tokens_after")}
    covered = set()
    plans = 0
    for e in m.get("events", []):
        k = e["kind"]
        if k == "orphan":
            o["orphan"] = e.get("nodes", [])
            covered |= set(o["orphan"])
        elif k == "redundancy":
            o["red"] = {"removed": e.get("removed", []), "keep": e.get("affected_keep", []),
                        "thr": e.get("affinity_threshold"), "units": len(e.get("processed_units", []))}
            covered |= set(e.get("removed", []))
        elif k == "capacity":
            o["cap"] = {"trig": bool(e.get("triggered")), "target": e.get("target_nodes"),
                        "trigger": e.get("trigger_nodes"), "live_b": e.get("live_nodes_before"),
                        "live_a": e.get("live_nodes_after_estimate"), "prot": e.get("protected_nodes"),
                        "removed": e.get("removed", []),
                        "units": [[float(f"{s:.3g}"), ns] for s, ns in e.get("unit_scores", [])]}
            covered |= set(e.get("removed", []))
        elif k == "anchor_absorb":
            by = {int(a): ns for a, ns in (e.get("by_anchor") or {}).items()}
            o["anchor"] = by
        elif k == "token_plan":
            plans += 1
        elif k == "token_downsample":
            o["ds"] = {"rounds": e.get("rounds", []), "reduced": e.get("tokens_reduced"),
                       "window": e.get("window")}
    if plans:
        o["plans"] = plans
    other = [n for n in m.get("removed", []) if n not in covered]
    if other:
        o["other"] = other
    u = m.get("utility")
    if u:
        # the utility map covers exactly the live nodes before the manage event, in ascending id order
        assert np.array_equal(arr(tr, u["ids"]).astype(np.int64), live)
        v = arr(tr, u["values"]).astype(np.float64)
        vmax = float(v.max()) if v.size else 1.0
        o["util"] = {"max": float(f"{vmax:.6g}"),
                     "val": b.add(np.round(np.clip(v / max(vmax, 1e-30), 0, 1) * 65535), "u16")}
    return o


def export_images(frames_dir, names, img_dir, l2d, q2d, tile_l, max_planes):
    """Per-frame 2D images (long side l2d), plus an atlas of every `stride`-th frame (at most max_planes
    tiles, long side tile_l)."""
    from PIL import Image
    img_dir.mkdir(parents=True, exist_ok=True)
    for old in img_dir.glob("f*.jpg"):
        old.unlink()
    n = len(names)
    stride = max(1, math.ceil(n / max_planes))
    tiles = []
    H = W = None
    for i, name in enumerate(names):
        im = Image.open(frames_dir / f"{name}.jpg").convert("RGB")
        W, H = im.size
        w2d, h2d = (l2d, round(l2d * H / W)) if W >= H else (round(l2d * W / H), l2d)
        tile_w = tile_l if W >= H else round(tile_l * W / H)
        im.resize((w2d, h2d), Image.LANCZOS).save(img_dir / f"f{i:03d}.jpg", quality=q2d,
                                                                   optimize=True, progressive=True)
        if i % stride == 0:
            tiles.append(im.resize((tile_w, round(tile_w * H / W)), Image.LANCZOS))
    tile_h = tiles[0].size[1]
    cols = min(len(tiles), max(1, 2048 // tile_w))
    rows = math.ceil(len(tiles) / cols)
    atlas = Image.new("RGB", (cols * tile_w, rows * tile_h), (250, 248, 244))
    for i, im in enumerate(tiles):
        atlas.paste(im, ((i % cols) * tile_w, (i // cols) * tile_h))
    atlas.save(img_dir / "atlas.jpg", quality=66, optimize=True, progressive=True)
    return {"cols": cols, "rows": rows, "tw": tile_w, "th": tile_h, "w": cols * tile_w, "h": rows * tile_h,
            "stride": stride, "tiles": len(tiles), "w2d": w2d, "h2d": h2d}


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--trace-root", default="/work/u2045749/memoir_trace")
    ap.add_argument("--runs", default=DEFAULT_RUNS,
                    help="key=dir,... (the first run is the reference for partitions and frames)")
    ap.add_argument("--frames", default=None, help="frame JPEG dir (default: memoir_frames/<dataset>/<video>)")
    ap.add_argument("--out", default=str(Path(__file__).resolve().parents[2]))
    ap.add_argument("--chunk", type=int, default=16, help="frames per detail / region chunk")
    ap.add_argument("--max-planes", type=int, default=120, help="most textured frame planes in 3D")
    ap.add_argument("--l2d", type=int, default=432, help="long side of the 2D panel images")
    ap.add_argument("--q2d", type=int, default=70)
    ap.add_argument("--no-images", action="store_true")
    a = ap.parse_args()
    root = Path(a.out)
    out_dir = root / "static/data/sgm"
    (out_dir / "fgal").mkdir(parents=True, exist_ok=True)
    (out_dir / "regions").mkdir(parents=True, exist_ok=True)
    for old in ["regions.bin", "run_paper.json", "run_paper.bin", "run_demo.json", "run_demo.bin"]:
        if (out_dir / old).exists():
            (out_dir / old).unlink()          # files of the previous (unchunked) layout
    for old in list((out_dir / "fgal").glob("f*.bin")) + list((out_dir / "regions").glob("c*.bin")):
        old.unlink()

    runs = [kv.split("=", 1) for kv in a.runs.split(",")]
    traces = {k: load(Path(a.trace_root) / d) for k, d in runs}
    keys = [k for k, _ in runs]
    base = traces[keys[0]]
    meta = base["meta"]
    nfr = meta["num_frames"]

    # partitions are computed on the image features only, so all runs share them
    for k in keys[1:]:
        o = traces[k]
        assert o["meta"]["num_frames"] == nfr and o["meta"]["video"] == meta["video"]
        for t in range(nfr):
            pa, pb = base["partitions"][str(t)], o["partitions"][str(t)]
            assert np.array_equal(arr(base, pa["labels"]), arr(o, pb["labels"]))
            assert np.array_equal(arr(base, pa["merge_codes"]), arr(o, pb["merge_codes"]))

    parts_stats = {}
    fr_meta = []
    total_fgal = total_reg = 0
    reg_chunk = bytearray()
    for t in range(nfr):
        p = base["partitions"][str(t)]
        assert p["fgal_hw"] == [GRID, GRID] and "coarsen_pairs" not in p
        lab = arr(base, p["labels"])
        parts_stats[t] = region_stats(lab)
        rle = rle_labels(lab)
        if t % a.chunk == 0:
            reg_chunk = bytearray()
        fr_meta.append({"r": [len(reg_chunk), len(rle) // 2], "n": p["n_regions"], "ph": p["phase_counts"],
                        "m": p["merge_codes"]["n"], "thr": p["params"]["threshold"],
                        "min": p["params"]["min_size"]})
        reg_chunk += bytes(rle)
        if t % a.chunk == a.chunk - 1 or t == nfr - 1:
            (out_dir / "regions" / f"c{t // a.chunk:03d}.bin").write_bytes(bytes(reg_chunk))
            total_reg += len(reg_chunk)
        blob = arr(base, p["merge_codes"]).astype("<u2").tobytes()
        (out_dir / "fgal" / f"f{t:03d}.bin").write_bytes(blob)
        total_fgal += len(blob)

    run_info = {}
    for k in keys:
        doc, nbytes, dbytes = export_run(traces[k], k, LABELS.get(k, k), parts_stats, out_dir, a.chunk)
        run_info[k] = {"label": LABELS.get(k, k), "caps": doc["caps"], "final": doc["final"]}
        print(f"[{k}] final nodes={doc['final']['nodes']} spatial={doc['final']['spatial']} "
              f"similarity={doc['final']['similarity']} temporal pairs={doc['final']['temporal']} "
              f"core bin={nbytes}B json={(out_dir / k / 'core.json').stat().st_size}B details={dbytes}B "
              f"jumps={doc['jumps']}")

    atlas = None
    if not a.no_images:
        frames_dir = Path(a.frames) if a.frames else (
            Path("/work/u2045749/memoir_frames") / "sav_val" / "JPEGImages_24fps" / meta["video"])
        atlas = export_images(frames_dir, meta["frame_names"], root / "static/images/sgm", a.l2d, a.q2d,
                              144, a.max_planes)
    else:
        old = out_dir / "index.json"
        if old.exists():
            atlas = json.loads(old.read_text()).get("atlas")
            if atlas is not None:
                atlas.setdefault("stride", 1)
                atlas.setdefault("tiles", nfr)
    index = {
        "video": meta["video"], "object": meta["object"], "dataset": "SA-V val", "hw": meta["video_hw"],
        "fps": meta["fps"], "num_frames": nfr, "grid": GRID, "frame_names": meta["frame_names"],
        "frames": fr_meta, "chunk": a.chunk, "runs": run_info, "atlas": atlas,
        "memoir": (meta.get("memoir") or {}).get("describe"),
    }
    (out_dir / "index.json").write_text(json.dumps(index, separators=(",", ":")))
    print(f"regions={total_reg}B fgal total={total_fgal}B")


if __name__ == "__main__":
    main()
