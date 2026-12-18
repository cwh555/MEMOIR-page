#!/usr/bin/env python
"""Load a MEMOIR trace (trace.json + trace.bin), print a per-frame summary, validate it.

  read_trace.py DIR            per-frame summary
  read_trace.py DIR --check    also replay every FGAL merge log and every graph event
                               and compare with the stored label maps / final graph

Only numpy is required (no MEMOIR import), so this mirrors what the web page does.
"""

from __future__ import annotations

import argparse
import json
from pathlib import Path

import numpy as np

CODES = {"u8": "<u1", "u16": "<u2", "u32": "<u4", "i32": "<i4", "f16": "<f2", "f32": "<f4"}


def load(path):
    path = Path(path)
    doc = json.loads((path / "trace.json").read_text())
    doc["_blob"] = (path / "trace.bin").read_bytes()
    return doc


def arr(tr, ref):
    if ref is None:
        return None
    a = np.frombuffer(tr["_blob"], dtype=CODES[ref["d"]], count=ref["n"], offset=ref["o"])
    if "s" in ref:
        a = a.reshape(ref["s"])
    return a


def decode_mask(tr, frame):
    h, w = tr["meta"]["video_hw"]
    runs = arr(tr, frame["mask"]).astype(np.int64)
    vals = np.zeros(len(runs), np.bool_)
    vals[1::2] = True
    return np.repeat(vals, runs).reshape(h, w)


def decode_edge_code(code, width):
    code = np.asarray(code, dtype=np.int64)
    u = code // 2
    v = np.where(code % 2 == 1, u + int(width), u + 1)
    return u, v


def replay_partition(tr, part):
    """Union-find replay of the stored merge sequence; returns labels of each cell."""
    h, w = part["fgal_hw"]
    parent = np.arange(h * w)

    def find(x):
        while parent[x] != x:
            parent[x] = parent[parent[x]]
            x = parent[x]
        return x

    u, v = decode_edge_code(arr(tr, part["merge_codes"]), w)
    pairs = list(zip(u.tolist(), v.tolist()))
    if "coarsen_pairs" in part:
        pairs += [tuple(p) for p in arr(tr, part["coarsen_pairs"]).reshape(-1, 2).tolist()]
    for a, b in pairs:
        ra, rb = find(a), find(b)
        if ra != rb:
            parent[max(ra, rb)] = min(ra, rb)
    roots = np.array([find(i) for i in range(h * w)])
    return np.unique(roots, return_inverse=True)[1]


def same_partition(a, b):
    a = np.asarray(a).reshape(-1)
    b = np.asarray(b).reshape(-1)
    _, ia = np.unique(a, return_inverse=True)
    _, ib = np.unique(b, return_inverse=True)
    return len(np.unique(np.stack([ia, ib], 1), axis=0)) == ia.max() + 1 == ib.max() + 1


class GraphReplay:
    """Apply graph_events in order (what the page does to animate the graph)."""

    def __init__(self):
        self.nodes, self.edges, self.units, self.uedges = {}, {}, {}, {}
        self.attached, self.middle = set(), []

    def apply(self, ev):
        for row in ev.get("na", []) + ev.get("nc", []):
            self.nodes[row[0]] = row[1:]
        for k in ev.get("nr", []):
            self.nodes.pop(k, None)
        for row in ev.get("ea", []) + ev.get("ec", []):
            self.edges[tuple(row[:3])] = row[3]
        for row in ev.get("er", []):
            self.edges.pop(tuple(row), None)
        for row in ev.get("ua", []) + ev.get("uc", []):
            self.units[row[0]] = row[1:]
        for k in ev.get("ur", []):
            self.units.pop(k, None)
        for row in ev.get("xa", []) + ev.get("xc", []):
            self.uedges[tuple(row[:2])] = row[2]
        for row in ev.get("xr", []):
            self.uedges.pop(tuple(row), None)
        self.attached |= set(ev.get("att_a", []))
        self.attached -= set(ev.get("att_r", []))
        if "middle" in ev:
            self.middle = list(ev["middle"])

    def matches(self, final):
        return (
            {r[0]: r[1:] for r in final["nodes"]} == self.nodes
            and {tuple(r[:3]): r[3] for r in final["edges"]} == self.edges
            and {r[0]: r[1:] for r in final["units"]} == self.units
            and {tuple(r[:2]): r[2] for r in final["uedges"]} == self.uedges
            and set(final["attached"]) == self.attached
        )


def summary(tr):
    m = tr["meta"]
    print(f"video={m.get('video')} obj={m.get('object')} frames={m.get('num_frames')} hw={m.get('video_hw')} "
          f"capacity={m.get('capacity_mode')} caps={m.get('capacities_used')} partial={m.get('partial')}")
    print(f"memoir={m.get('memoir')} host={m.get('host')} wall={m.get('wall_s')}s")
    print(f"checks={m.get('checks')}")
    if m.get("hook_errors"):
        print("hook errors:", *m["hook_errors"][:10], sep="\n  ")
    ev_by_t = {}
    for ev in tr["graph_events"]:
        ev_by_t.setdefault(ev["t"], []).append(ev)
    print(" t   mask%   regions route        cand seeds ppr_n sel  lt_rows payload(cond/short/mid/lt/anch/ptr) "
          "graph(+n/-n)  mgmt")
    hw = m.get("video_hw") or [1, 1]
    for f in tr["frames"]:
        t = f["t"]
        part = tr["partitions"].get(str(t))
        rt = f.get("routing") or {}
        ret = (f.get("retrieval") or [{}])[0]
        cand = ret.get("candidates") or {}
        ppr = ret.get("ppr") or {}
        pay = ret.get("payload") or {}
        tok = {}
        for row in pay.get("rows", []):
            tok[row["role"]] = tok.get(row["role"], 0) + row["ntok"]
        ptr = sum(pay.get("ptr_tokens", [])) if pay else 0
        evs = ev_by_t.get(t, [])
        nadd = sum(len(e.get("na", [])) for e in evs)
        nrem = sum(len(e.get("nr", [])) for e in evs)
        mg = []
        for mrec in f.get("management", []):
            kinds = [e["kind"] for e in mrec["events"]]
            if kinds or mrec.get("removed"):
                mg.append(f"g{mrec['gframe']}:{','.join(kinds)} -{len(mrec.get('removed', []))}")
        area = 100.0 * f.get("mask_area", 0) / float(hw[0] * hw[1])
        print(f"{t:3d} {area:6.2f}  {part['n_regions'] if part else '-':>7} {rt.get('case', '-'):12s} "
              f"{cand.get('n_scored', '-'):>4} {len(ppr.get('seeds', [])):>5} {ppr.get('n_nodes', '-'):>5} "
              f"{len(ppr.get('selected', [])):>4} {sum(1 for r in pay.get('rows', []) if r['role'] == 'graph_lt'):>7}  "
              f"{tok.get('cond', 0)}/{tok.get('short', 0)}/{tok.get('middle', 0)}/{tok.get('graph_lt', 0)}/"
              f"{tok.get('anchor', 0)}/{ptr:<6} +{nadd}/-{nrem} [{','.join(str(x['gframe']) for x in f.get('graph_inserts', []))}] "
              f"{' '.join(mg)}")


def check(tr):
    ok = True
    n = 0
    for key, part in tr["partitions"].items():
        lab = arr(tr, part["labels"])
        if part.get("projected"):
            continue
        rep = replay_partition(tr, part)
        if not same_partition(rep, lab):
            print(f"partition {key}: replay != labels")
            ok = False
        n += 1
    print(f"[check] partitions replayed: {n} ({'OK' if ok else 'FAIL'})")
    if tr.get("final_graph") is not None:
        g = GraphReplay()
        for ev in tr["graph_events"]:
            g.apply(ev)
        good = g.matches(tr["final_graph"])
        print(f"[check] graph events replay == final graph: {good} "
              f"(nodes={len(g.nodes)} edges={len(g.edges)} units={len(g.units)})")
        ok = ok and good
    for f in tr["frames"]:
        if "mask" in f:
            mk = decode_mask(tr, f)
            if int(mk.sum()) != int(f.get("mask_area", mk.sum())):
                print(f"frame {f['t']}: mask area mismatch")
                ok = False
    print(f"[check] {'ALL OK' if ok else 'FAILED'}")
    return ok


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("dir")
    ap.add_argument("--check", action="store_true")
    a = ap.parse_args()
    tr = load(a.dir)
    summary(tr)
    if a.check:
        raise SystemExit(0 if check(tr) else 1)


if __name__ == "__main__":
    main()
