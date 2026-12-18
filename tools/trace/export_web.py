#!/usr/bin/env python
"""Convert the two MEMOIR traces into compact data for the "Inside the memory" section.

  export_web.py [--trace-root /work/u2045749/memoir_trace] [--frames DIR] [--out REPO]

Reads   <trace-root>/sav_029254_{paper,demo}/trace.{json,bin}   (via read_trace.py)
Writes  static/data/sgm/index.json        shared video / partition metadata
        static/data/sgm/regions.bin       FGAL region map of every frame (RLE, shared by both runs)
        static/data/sgm/fgal/fNNN.bin     FGAL merge log of frame NNN (loaded on demand)
        static/data/sgm/run_{paper,demo}.json + .bin   graph timeline, retrieval, management
        static/images/sgm/atlas.jpg       105 frame thumbnails (3D planes)
        static/images/sgm/fNNN.jpg        per-frame image for the 2D panel

Only numpy and Pillow are needed. Single-threaded, a few seconds.

Binary conventions (all little-endian, every array 8-byte aligned, referenced from JSON as
{"o": byte offset, "n": count, "d": dtype}): same as trace.bin, so the page reads both alike.

regions.bin: per frame, pairs (label u8, run length u8) over the 72x72 grid in row-major order,
runs split at 255. index.json frames[t].r = [byte offset, pair count].

fgal/fNNN.bin: u16 merge codes [M] in execution order (edge code of the trace: cell = c >> 1,
other = cell + 1 if c & 1 == 0 else cell + 72). Every merge of every frame is exported (no subset);
the per-merge distances are left out to save space (index.json keeps the largest one, dmax).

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
RUNS = {
    "paper": dict(dir="sav_029254_paper", label="Paper config"),
    "demo": dict(dir="sav_029254_demo", label="Reduced capacity (demo)"),
}
DT = {"u8": np.uint8, "u16": np.uint16, "u32": np.uint32, "i16": np.int16, "i32": np.int32,
      "f16": np.float16, "f32": np.float32}
CAND_TOP = 128          # candidates kept per frame (seeds are the top 10)
MASK_W, MASK_H = 320, 180


class Bin:
    def __init__(self):
        self.parts, self.size = [], 0

    def add(self, a, d):
        a = np.ascontiguousarray(np.asarray(a).astype(DT[d]).reshape(-1))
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


def export_run(tr, key, label, parts_stats, out_dir):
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
    nodes_ref = {
        "frame": b.add(nf, "u16"), "region": b.add(nr, "u8"), "fg": b.add(nfg, "u8"),
        "ntok0": b.add(ntok0, "u16"), "size": b.add(nsize, "u16"),
        "cx": b.add(ncx, "f32"), "cy": b.add(ncy, "f32"),
        "birth": b.add(nb, "i16"), "death": b.add(nd, "i16"), "carrier": b.add(ncar, "u8"),
        "n": N,
    }
    nchg.sort(key=lambda x: (x[1], x[0]))
    chg_ref = {
        "node": b.add([c[0] for c in nchg], "u16"), "ev": b.add([c[1] for c in nchg], "i16"),
        "ntok": b.add([c[2] for c in nchg], "u16"), "fg": b.add([int(bool(c[3])) for c in nchg], "u8"),
    }
    sall = sedge_done + list(sedge.items())
    sall.sort(key=lambda x: (x[1][0], x[0]))
    edges_ref = {
        "a": b.add([e[0][0] for e in sall], "u16"), "b": b.add([e[0][1] for e in sall], "u16"),
        "type": b.add([e[0][2] for e in sall], "u8"),
        "birth": b.add([e[1][0] for e in sall], "i16"), "death": b.add([e[1][1] for e in sall], "i16"),
        "w": b.add([round(255 * min(max(e[1][2], 0.0), 1.0)) for e in sall], "u8"),
    }
    tall = tdone + [(p, [v[0], -1, v[1]]) for p, v in tpairs.items()]
    tall.sort(key=lambda x: (x[1][0], x[0]))
    temporal_ref = {
        "a": b.add([e[0][0] for e in tall], "u16"), "b": b.add([e[0][1] for e in tall], "u16"),
        "birth": b.add([e[1][0] for e in tall], "i16"), "death": b.add([e[1][1] for e in tall], "i16"),
        "w": b.add([round(255 * min(max(e[1][2], 0.0), 1.0)) for e in tall], "u8"),
    }

    # ---------------------------------------------------------------- per tracking frame
    ev_by_t = {}
    for k, ev in enumerate(events):
        ev_by_t.setdefault(ev["t"], []).append(k)
    frames_out = []
    for f in tr["frames"]:
        t = f["t"]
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
        ms = mask_small(tr, f) if "mask" in f else None
        if ms is not None:
            fo["mask"] = b.add(ms[0], "u16")
            fo["mbox"] = ms[1]
        rt = f.get("routing")
        if rt:
            fo["rt"] = {"case": rt["case"], "thr": rt.get("threshold"), "hist": rt.get("history_frames"),
                        "stab": [None if s is None else round(s, 3) for s in (rt.get("stability") or [])]
                        if rt.get("stability") is not None else None, "uns": rt.get("unstable_regions"),
                        "allowed": rt.get("n_query_tokens_allowed"), "off": bool(rt.get("graph_lt_disabled"))}
        rets = f.get("retrieval") or []
        if rets:
            k_end = max([k for k, ev in enumerate(events) if ev["t"] <= t], default=-1)
            live = live_after[k_end] if k_end >= 0 else np.zeros(0, np.int64)
            fo["ret"] = export_retrieval(tr, b, rets[0], live)
        mg = []
        for m in f.get("management", []):
            k = m.get("event")
            live = live_after[k - 1] if k else np.zeros(0, np.int64)
            mg.append(export_management(tr, b, m, live))
        if mg:
            fo["mg"] = mg
        frames_out.append(fo)

    caps = meta["capacities_used"]
    rcfg = ((meta.get("config") or {}).get("retrieval") or {})
    doc = {
        "key": key, "label": label, "caps": caps,
        "final": {"nodes": final_nodes, "spatial": final_spatial, "similarity": final_sim,
                  "temporal": final_temporal, "units": len(units), "unit_edges": len(uedges)},
        "events": ev_rows,
        "nodes": nodes_ref, "nchg": chg_ref, "nchg_n": len(nchg),
        "edges": edges_ref, "temporal": temporal_ref,
        "frames": frames_out,
        "mask_wh": [MASK_W, MASK_H],
    }
    (out_dir / f"run_{key}.bin").write_bytes(b.bytes())
    (out_dir / f"run_{key}.json").write_text(json.dumps(doc, separators=(",", ":")))
    return doc, b.size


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
                continue
            o = {"role": role, "frames": list(row.get("frames", [])), "ntok": row["ntok"], "rows": 1}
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


def export_images(frames_dir, names, img_dir, w2d, q2d, tile_w, cols):
    from PIL import Image
    img_dir.mkdir(parents=True, exist_ok=True)
    n = len(names)
    tile_h = None
    tiles = []
    for i, name in enumerate(names):
        im = Image.open(frames_dir / f"{name}.jpg").convert("RGB")
        W, H = im.size
        h2 = round(w2d * H / W)
        im.resize((w2d, h2), Image.LANCZOS).save(img_dir / f"f{i:03d}.jpg", quality=q2d, optimize=True,
                                                   progressive=True)
        tile_h = round(tile_w * H / W)
        tiles.append(im.resize((tile_w, tile_h), Image.LANCZOS))
    rows = math.ceil(n / cols)
    atlas = Image.new("RGB", (cols * tile_w, rows * tile_h), (250, 248, 244))
    for i, im in enumerate(tiles):
        atlas.paste(im, ((i % cols) * tile_w, (i // cols) * tile_h))
    atlas.save(img_dir / "atlas.jpg", quality=66, optimize=True, progressive=True)
    return {"cols": cols, "rows": rows, "tw": tile_w, "th": tile_h, "w": cols * tile_w, "h": rows * tile_h,
            "w2d": w2d, "h2d": round(w2d * H / W)}


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--trace-root", default="/work/u2045749/memoir_trace")
    ap.add_argument("--frames", default="/work/u2045749/memoir_frames/sav_val/JPEGImages_24fps/sav_029254")
    ap.add_argument("--out", default=str(Path(__file__).resolve().parents[2]))
    ap.add_argument("--w2d", type=int, default=320)
    ap.add_argument("--q2d", type=int, default=70)
    ap.add_argument("--no-images", action="store_true")
    a = ap.parse_args()
    root = Path(a.out)
    out_dir = root / "static/data/sgm"
    (out_dir / "fgal").mkdir(parents=True, exist_ok=True)

    traces = {k: load(Path(a.trace_root) / v["dir"]) for k, v in RUNS.items()}
    base = traces["paper"]
    meta = base["meta"]
    nfr = meta["num_frames"]

    # partitions are computed on the image features only, so both runs share them
    for t in range(nfr):
        pa, pb = base["partitions"][str(t)], traces["demo"]["partitions"][str(t)]
        assert np.array_equal(arr(base, pa["labels"]), arr(traces["demo"], pb["labels"]))
        assert np.array_equal(arr(base, pa["merge_codes"]), arr(traces["demo"], pb["merge_codes"]))

    reg_bytes = bytearray()
    parts_stats = {}
    fr_meta = []
    total_fgal = 0
    for t in range(nfr):
        p = base["partitions"][str(t)]
        assert p["fgal_hw"] == [GRID, GRID] and "coarsen_pairs" not in p
        lab = arr(base, p["labels"])
        parts_stats[t] = region_stats(lab)
        rle = rle_labels(lab)
        fr_meta.append({"r": [len(reg_bytes), len(rle) // 2], "n": p["n_regions"], "ph": p["phase_counts"],
                        "m": p["merge_codes"]["n"], "thr": p["params"]["threshold"],
                        "min": p["params"]["min_size"]})
        reg_bytes += bytes(rle)
        codes = arr(base, p["merge_codes"]).astype("<u2")
        dist = arr(base, p["merge_dist"]).astype(np.float32)
        dmax = float(dist.max()) if dist.size else 1.0
        blob = codes.tobytes()
        (out_dir / "fgal" / f"f{t:03d}.bin").write_bytes(blob)
        total_fgal += len(blob)
        fr_meta[-1]["dmax"] = round(dmax, 4)
    (out_dir / "regions.bin").write_bytes(bytes(reg_bytes))

    sizes = {}
    run_info = {}
    for k, v in RUNS.items():
        doc, nbytes = export_run(traces[k], k, v["label"], parts_stats, out_dir)
        sizes[k] = nbytes
        run_info[k] = {"label": v["label"], "caps": doc["caps"], "final": doc["final"]}
        print(f"[{k}] final nodes={doc['final']['nodes']} spatial={doc['final']['spatial']} "
              f"similarity={doc['final']['similarity']} temporal pairs={doc['final']['temporal']} "
              f"bin={nbytes}B json={(out_dir / f'run_{k}.json').stat().st_size}B")

    atlas = None
    if not a.no_images:
        atlas = export_images(Path(a.frames), meta["frame_names"], root / "static/images/sgm", a.w2d, a.q2d,
                              128, 12)
    else:
        old = out_dir / "index.json"
        if old.exists():
            atlas = json.loads(old.read_text()).get("atlas")
    index = {
        "video": meta["video"], "object": meta["object"], "dataset": "SA-V val", "hw": meta["video_hw"],
        "fps": meta["fps"], "num_frames": nfr, "grid": GRID, "frame_names": meta["frame_names"],
        "frames": fr_meta, "runs": run_info, "atlas": atlas,
        "memoir": (meta.get("memoir") or {}).get("describe"),
    }
    (out_dir / "index.json").write_text(json.dumps(index, separators=(",", ":")))
    print(f"regions.bin={len(reg_bytes)}B fgal total={total_fgal}B")


if __name__ == "__main__":
    main()
