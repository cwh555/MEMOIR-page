// "Inside the memory": replays a recorded MEMOIR trace (SA-V val sav_029254) in a 3D graph view and a 2D frame panel.
// Data: static/data/sgm (written by tools/trace/export_web.py). Loaded lazily by the bootstrap in index.html.
const BASE = "static/data/sgm/";
const IMG = "static/images/sgm/";
const root = document.getElementById("sgm-viz");
const $ = (s, r = root) => r.querySelector(s);
const $$ = (s, r = root) => Array.from(r.querySelectorAll(s));
const reduce = window.matchMedia && matchMedia("(prefers-reduced-motion: reduce)").matches;

const HEX = {
  orange: 0xe07b39, orangeD: 0xb5581c, orangeL: 0xf8b384, peach: 0xfdf1e6, green: 0x4f8a3c, greenD: 0x2f5a22,
  indigo: 0x5a3fc8, blue: 0x1f4ea8, blueL: 0x9db3e0, ink: 0x23272d, slate: 0x8d97a5, dim: 0xd3ccc1, dim2: 0xe2ddd4,
  red: 0xb3261e, plane: 0xb9b0a3, grayB: 0xb4b9c2,
};
const css = (h) => "#" + h.toString(16).padStart(6, "0");
const toLin = (c) => (c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4));
const lin = (h) => [toLin(((h >> 16) & 255) / 255), toLin(((h >> 8) & 255) / 255), toLin((h & 255) / 255)];
const LIN = Object.fromEntries(Object.entries(HEX).map(([k, v]) => [k, lin(v)]));
const RAMP = [0xfbe3cc, 0xf8b384, 0xe07b39, 0xb5581c, 0x6e2c07];     // low -> high relevance / utility
function rampHex(v) {
  v = Math.min(1, Math.max(0, v)) * (RAMP.length - 1);
  const i = Math.min(RAMP.length - 2, Math.floor(v)), f = v - i;
  const a = RAMP[i], b = RAMP[i + 1];
  const ch = (s) => Math.round(((a >> s) & 255) * (1 - f) + ((b >> s) & 255) * f);
  return (ch(16) << 16) | (ch(8) << 8) | ch(0);
}
const rampLin = (v) => lin(rampHex(v));
const fmt = (n) => (n == null ? "–" : Number(n).toLocaleString("en-US"));
const fmtS = (f, fps) => (f / fps).toFixed(2) + " s";
const sig = (x, d = 3) => (x == null ? "–" : Math.abs(x) >= 100 ? x.toFixed(0) : Number(x).toPrecision(d));

// ------------------------------------------------------------------------------------------- data
async function getJSON(u) { const r = await fetch(u); if (!r.ok) throw new Error(u + " " + r.status); return r.json(); }
async function getBuf(u) { const r = await fetch(u); if (!r.ok) throw new Error(u + " " + r.status); return r.arrayBuffer(); }
const TA = { u8: Uint8Array, u16: Uint16Array, u32: Uint32Array, i16: Int16Array, i32: Int32Array, f32: Float32Array };
const tv = (buf, ref) => (ref ? new TA[ref.d](buf, ref.o, ref.n) : null);
const deLog = (q, vmax) => (q === 0 ? 0 : vmax * Math.pow(10, ((q - 1) / 254) * 6 - 6));

let IDX = null, REG = null;
const labCache = new Map();
function labels(f) {             // Uint8Array(72*72) region id per cell
  if (labCache.has(f)) return labCache.get(f);
  const [o, n] = IDX.frames[f].r;
  const src = new Uint8Array(REG, o, n * 2), out = new Uint8Array(IDX.grid * IDX.grid);
  let p = 0;
  for (let i = 0; i < n; i++) { out.fill(src[2 * i], p, p + src[2 * i + 1]); p += src[2 * i + 1]; }
  labCache.set(f, out);
  return out;
}

const RUNS = {};
async function loadRun(key) {
  if (RUNS[key]) return RUNS[key];
  const [J, buf] = await Promise.all([getJSON(BASE + `run_${key}.json`), getBuf(BASE + `run_${key}.bin`)]);
  const n = J.nodes;
  const R = {
    key, J, buf, label: J.label, caps: J.caps, final: J.final, events: J.events, frames: J.frames,
    N: n.n, nFrame: tv(buf, n.frame), nRegion: tv(buf, n.region), fg0: tv(buf, n.fg), ntok0: tv(buf, n.ntok0),
    size: tv(buf, n.size), cx: tv(buf, n.cx), cy: tv(buf, n.cy), birth: tv(buf, n.birth), death: tv(buf, n.death),
    chg: { node: tv(buf, J.nchg.node), ev: tv(buf, J.nchg.ev), ntok: tv(buf, J.nchg.ntok), fg: tv(buf, J.nchg.fg) },
  };
  const E = J.edges, T = J.temporal;
  const ea = tv(buf, E.a), eb = tv(buf, E.b), et = tv(buf, E.type), ebi = tv(buf, E.birth), ede = tv(buf, E.death);
  const pick = (want) => {
    const ids = [];
    for (let j = 0; j < ea.length; j++) if (et[j] === want) ids.push(j);
    const sel = (arr) => Int32Array.from(ids, (j) => arr[j]);
    return { a: sel(ea), b: sel(eb), birth: sel(ebi), death: sel(ede) };
  };
  R.edgeSets = {
    spatial: { ...pick(0), style: "solid" },
    similarity: { ...pick(2), style: "dot" },
    temporal: { a: Int32Array.from(tv(buf, T.a)), b: Int32Array.from(tv(buf, T.b)), birth: Int32Array.from(tv(buf, T.birth)),
                death: Int32Array.from(tv(buf, T.death)), style: "dash" },
  };
  const extra = pick(1);           // MemoryStructure temporal edges (none in this trace: temporal links live on units)
  if (extra.a.length) {
    const T2 = R.edgeSets.temporal;
    for (const k of ["a", "b", "birth", "death"]) T2[k] = Int32Array.from([...T2[k], ...extra[k]]);
  }
  // event cursors
  const nf = R.frames.length;
  R.kEnd = new Int32Array(nf).fill(-1);
  R.insEv = new Int32Array(IDX.num_frames).fill(1 << 30);
  R.insT = new Int32Array(IDX.num_frames).fill(-1);
  R.events.forEach(([t, kind, g], k) => {
    for (let u = t; u < nf; u++) R.kEnd[u] = Math.max(R.kEnd[u], k);
    if (kind === 0 && g >= 0) { R.insEv[g] = Math.min(R.insEv[g], k); R.insT[g] = t; }
  });
  R.byFrameNodes = Array.from({ length: IDX.num_frames }, () => []);
  for (let i = 0; i < R.N; i++) R.byFrameNodes[R.nFrame[i]].push(i);
  R.stateCache = new Map();
  RUNS[key] = R;
  return R;
}
const alive = (R, i, k) => R.birth[i] <= k && (R.death[i] < 0 || k < R.death[i]);
const eAlive = (E, j, k) => E.birth[j] <= k && (E.death[j] < 0 || k < E.death[j]);
function stateAt(R, k) {          // live ids (ascending), ntok, fg at event cursor k
  if (R.stateCache.has(k)) return R.stateCache.get(k);
  const live = [];
  for (let i = 0; i < R.N; i++) if (alive(R, i, k)) live.push(i);
  const ntok = Uint16Array.from(R.ntok0), fg = Uint8Array.from(R.fg0);
  const C = R.chg;
  for (let j = 0; j < C.node.length && C.ev[j] <= k; j++) { ntok[C.node[j]] = C.ntok[j]; fg[C.node[j]] = C.fg[j]; }
  let tok = 0, nfg = 0;
  for (const i of live) { tok += ntok[i]; nfg += fg[i]; }
  const pos = new Int32Array(R.N).fill(-1);
  live.forEach((i, p) => { pos[i] = p; });
  const s = { k, live, pos, ntok, fg, tok, nfg };
  if (R.stateCache.size > 40) R.stateCache.delete(R.stateCache.keys().next().value);
  R.stateCache.set(k, s);
  return s;
}
const nodeR = (R, i, ntok) => {
  const base = 0.022 + 0.0019 * Math.sqrt(R.size[i] || 30);
  const f = ntok != null && R.ntok0[i] ? 0.6 + 0.4 * Math.min(1, ntok / R.ntok0[i]) : 1;
  return base * f;
};

// ------------------------------------------------------------------------------------------- UI state
const LEVELS = {
  growth: { name: "Graph growth",
    cap: "Every tracked frame is split into regions, and each region becomes a node once the frame leaves the recency window (the Short FIFO). Scrub or play to watch nodes, spatial edges and temporal links accumulate; frame planes sit on the time axis." },
  partition: { name: "Frame partition",
    cap: "FGAL groups the 72×72 grid of SAM 3 memory tokens into spatially coherent regions. It merges neighbouring cells in order of feature distance, so many regions grow at once; each final region becomes one graph node." },
  retrieval: { name: "Region retrieval",
    cap: "QCGR answers one query frame in a single pass: Route sends only unstable regions to the graph, Retrieve seeds Personalized PageRank with direct matches, and Readout consolidates trajectories and assembles the payload." },
  management: { name: "Management",
    cap: "After each insertion, BAM validates new nodes temporally, compacts redundant trajectory segments, evicts low-utility units into their Anchor and downsamples background tokens, keeping the graph within its node and token budgets." },
};
const RSTEPS = [
  ["route", "Route", "Temporal stability of each query region: the median, over the last 10 frames, of its best IoU with any region there. Regions below τ<sub>route</sub> = 0.8 are unstable and routed to the graph; stable ones read only the native memory."],
  ["seeds", "Seeds", "Direct relevance (Avg-MaxSim) of graph nodes to the routed regions, matched with the frozen memory-attention projections. The 10 best nodes become PPR seeds (indigo)."],
  ["ppr", "PPR", "Personalized PageRank spreads relevance from the seeds along spatial and temporal edges: p ← αr + (1−α)Pᵀp with α = 0.5, 10 iterations. Step through the iterates; colour and size follow relevance (log scale)."],
  ["extract", "Extract", "Nodes are taken in order of PPR relevance until the retrieval node or token budget is exhausted. Nodes whose frame is already in the native memory (Middle or Short) are excluded."],
  ["consolidate", "Consolidate", "Trajectory-level consolidation keeps one representative per redundant trajectory segment: a node covers the retrieved nodes of its trajectory with temporal path affinity C(i, j) ≥ τ<sub>con</sub>. Lines join covered nodes to their representative."],
  ["payload", "Payload", "The payload the frozen memory attention reads: conditioning frame, Middle and Short frames (native, green), the consolidated Graph-LT regions (blue) and the Anchor summaries, plus object pointers."],
];
const MSTEPS = [
  ["before", "Before", "The graph right after the new frame was inserted, coloured by retrieval utility when management scored it (darker = more useful)."],
  ["orphan", "Temporal validation", "Nodes that leave the protected interval of the latest 7 observations without any temporal link are removed, whatever the budget."],
  ["redundancy", "Redundancy compaction", "Consecutive units of a trajectory with path affinity above τ<sub>cmp</sub> form a redundant segment; only its highest-utility unit is kept."],
  ["capacity", "Utility eviction", "If live nodes exceed the trigger, low-utility storage units are removed from the oldest end of each trajectory until the target is met. Each evicted prefix is summarised into its trajectory's Anchor (blue diamonds)."],
  ["downsample", "BG downsampling", "If tokens still exceed the token budget, lower-utility background regions lose tokens (they shrink) but keep their graph identity."],
  ["after", "After", "The rebuilt graph. Removed nodes are gone; edges added while repairing the graph are highlighted."],
];
const S = { run: "paper", level: "growth", t: 104, playing: false, rstep: "ppr", it: 10, mstep: "capacity", pin: null };
let R = null, view = null, viewOK = true;

// ------------------------------------------------------------------------------------------- boot
async function boot() {
  root.classList.add("sgm-loading");
  [IDX, REG] = await Promise.all([getJSON(BASE + "index.json"), getBuf(BASE + "regions.bin")]);
  R = await loadRun(S.run);
  S.t = IDX.num_frames - 1;
  buildUI();
  try {
    const { createView } = await import("./view3d.js");
    view = createView($(".sgm-3d-host"), {
      index: IDX, atlasUrl: IMG + "atlas.jpg", reducedMotion: reduce,
      onHover: (h, x, y) => hover3d(h, x, y), onPick: (h) => pick3d(h), margins: overlayMargins,
    });
    view.setRun(R);
  } catch (e) {
    viewOK = false;
    console.warn("[sgm] 3D view unavailable:", e);
    $(".sgm-3d").classList.add("no-gl");
    $(".sgm-3d-msg").textContent = "The 3D view needs WebGL, which is not available here. The frame panel still works.";
  }
  root.classList.remove("sgm-loading");
  root.classList.add("sgm-ready");
  if ("IntersectionObserver" in window && viewOK) {
    new IntersectionObserver((es) => es.forEach((e) => {
      view.setActive(e.isIntersecting);
      if (!e.isIntersecting && S.playing) setPlaying(false);
    }), { threshold: 0.01 }).observe($(".sgm-3d"));
  } else if (viewOK) view.setActive(true);
  update(true);
  if (viewOK) view.resetView(fitFrame());
}
// the 3D camera frames the Anchor bank up to this frame (until the user moves the camera)
function fitFrame() { return S.level === "retrieval" || S.level === "management" ? Math.max(S.t + 2, 26) : IDX.num_frames - 1; }

function overlayMargins() {      // room taken by the counts (top) and legend (bottom) over the 3D canvas
  const host = $(".sgm-3d-host").getBoundingClientRect();
  const c = $(".sgm-counts").getBoundingClientRect(), l = $(".sgm-legend").getBoundingClientRect();
  const over = (r) => r.height > 0 && r.top < host.bottom && r.bottom > host.top;
  return { top: over(c) ? c.bottom - host.top + 10 : 14, bottom: over(l) ? host.bottom - l.top + 8 : 26, side: 14 };
}

// ------------------------------------------------------------------------------------------- UI build
function buildUI() {
  const segLevel = $(".sgm-levels");
  segLevel.innerHTML = Object.entries(LEVELS).map(([k, v]) =>
    `<button type="button" data-k="${k}" aria-pressed="${k === S.level}" class="${k === S.level ? "on" : ""}">${v.name}</button>`).join("");
  segLevel.addEventListener("click", (e) => {
    const b = e.target.closest("button"); if (!b) return;
    setLevel(b.dataset.k);
  });
  arrowNav(segLevel);
  const segRun = $(".sgm-runs");
  segRun.innerHTML = Object.entries(IDX.runs).map(([k, v]) =>
    `<button type="button" data-k="${k}" aria-pressed="${k === S.run}" class="${k === S.run ? "on" : ""}">${v.label}</button>`).join("");
  segRun.addEventListener("click", async (e) => {
    const b = e.target.closest("button"); if (!b || b.dataset.k === S.run) return;
    S.run = b.dataset.k;
    markSeg(segRun, S.run);
    root.classList.add("sgm-busy");
    R = await loadRun(S.run);
    root.classList.remove("sgm-busy");
    if (viewOK) view.setRun(R);
    update(true);
  });
  arrowNav(segRun);
  const sc = $(".sgm-scrub");
  sc.max = IDX.num_frames - 1;
  sc.value = S.t;
  sc.addEventListener("input", () => { setPlaying(false); setT(+sc.value); });
  $(".sgm-play").addEventListener("click", () => setPlaying(!S.playing));
  $(".sgm-reset").addEventListener("click", () => view && view.resetView(fitFrame()));
  $(".sgm-unpin").addEventListener("click", () => { S.pin = null; update(); });
  $(".sgm-legend").addEventListener("click", (e) => {
    const b = e.target.closest("button[data-layer]"); if (!b || !viewOK) return;
    const on = b.getAttribute("aria-pressed") !== "true";
    b.setAttribute("aria-pressed", on);
    view.setLayerVisible(b.dataset.layer, on);
  });
  // 2D canvas hover
  const cv = $(".sgm-canvas");
  cv.addEventListener("pointermove", (e) => hover2d(e));
  cv.addEventListener("pointerleave", () => hideTip());
  new ResizeObserver(() => draw2d()).observe($(".sgm-frame"));
}
function markSeg(seg, k) {
  $$("button", seg).forEach((b) => { const on = b.dataset.k === k; b.classList.toggle("on", on); b.setAttribute("aria-pressed", on); });
}
function arrowNav(seg) {
  seg.addEventListener("keydown", (e) => {
    if (e.key !== "ArrowRight" && e.key !== "ArrowLeft") return;
    const bs = $$("button", seg), i = bs.indexOf(document.activeElement);
    if (i < 0) return;
    const j = (i + (e.key === "ArrowRight" ? 1 : bs.length - 1)) % bs.length;
    bs[j].focus(); bs[j].click(); e.preventDefault();
  });
}
function setLevel(k) {
  if (k === S.level) return;
  S.level = k;
  S.pin = null;
  markSeg($(".sgm-levels"), k);
  stopFgal();
  update(true);
}
function setT(t) {
  S.t = Math.max(0, Math.min(IDX.num_frames - 1, t));
  $(".sgm-scrub").value = S.t;
  update();
}

// play ------------------------------------------------------------------------------------------
let playTimer = 0;
function setPlaying(on) {
  S.playing = on;
  const b = $(".sgm-play");
  b.classList.toggle("playing", on);
  b.setAttribute("aria-label", on ? "Pause" : "Play");
  clearTimeout(playTimer);
  if (on) {
    if (S.t >= IDX.num_frames - 1) setT(S.level === "retrieval" ? 7 : 0);
    schedule();
  }
}
function schedule() {
  clearTimeout(playTimer);
  if (!S.playing) return;
  if (S.level === "partition" && fgal.running) return;      // the FGAL replay calls schedule() when it ends
  const dt = { growth: 150, partition: 500, retrieval: 1100, management: 1100 }[S.level];
  playTimer = setTimeout(() => {
    if (S.t >= IDX.num_frames - 1) { setPlaying(false); return; }
    setT(S.t + 1);
    schedule();
  }, dt);
}

// ------------------------------------------------------------------------------------------- focus frame
function focusFrame() {
  if (S.pin != null) return S.pin;
  const t = S.t;
  if (S.level === "partition") {
    for (let u = t; u >= 0; u--) { const ins = R.frames[u].ins; if (ins.length) return ins[ins.length - 1]; }
    return t;
  }
  if (S.level === "management") {
    const m = mgAt(t);
    if (m) {
      const cat = mgCats(m);
      const cur = curMStep(m);
      const pool = cur && cat[cur] && cat[cur].length ? cat[cur] : [...cat.orphan, ...cat.redundancy, ...cat.capacity];
      if (pool.length) {
        const cnt = new Map();
        for (const n of pool) cnt.set(R.nFrame[n], (cnt.get(R.nFrame[n]) || 0) + 1);
        return [...cnt.entries()].sort((a, b) => b[1] - a[1] || a[0] - b[0])[0][0];
      }
      return m.g;
    }
  }
  return t;
}
const mgAt = (t) => (R.frames[t].mg || [])[0] || null;
function mgCats(m) {
  if (m._cats) return m._cats;
  const anchorOf = new Map();
  for (const [a, ns] of Object.entries(m.anchor || {})) for (const n of ns) anchorOf.set(n, +a);
  const cats = {
    orphan: m.orphan || [], redundancy: (m.red && m.red.removed) || [], capacity: (m.cap && m.cap.removed) || [],
    downsample: ((m.ds && m.ds.rounds) || []).map((r) => r[0]), other: m.other || [], anchorOf,
  };
  m._cats = cats;
  return cats;
}
function curMStep(m) { return S.mstep; }

// ------------------------------------------------------------------------------------------- main update
function update(instant, keepInfo) {
  if (!R) return;
  const t = S.t;
  const fps = IDX.fps;
  $(".sgm-tlabel").innerHTML = `frame <b>${t}</b> / ${IDX.num_frames - 1} <span>· ${fmtS(t, fps)}</span>`;
  $(".sgm-scrub").setAttribute("aria-valuetext", `frame ${t}, ${fmtS(t, fps)}`);
  $(".sgm-caption").textContent = LEVELS[S.level].cap;
  root.dataset.level = S.level;
  const vis = (lastVis = computeVisual());
  if (viewOK) {
    view.autoFit(fitFrame());
    view.setState(vis, instant);
    view.setNowLabel(vis.nowLabel || "");
  }
  renderCounts(vis);
  renderLegend();
  if (keepInfo) refreshIter(); else renderInfo(vis);
  draw2d();
}

function baseVisual(k, t) {
  const st = stateAt(R, k);
  const N = R.N;
  const nodeScale = new Float32Array(N), nodeColor = new Float32Array(N * 3);
  for (const i of st.live) {
    nodeScale[i] = nodeR(R, i, st.ntok[i]);
    nodeColor.set(st.fg[i] ? LIN.orange : LIN.slate, i * 3);
  }
  const edges = {};
  const EA = { spatial: 0.2, similarity: 0.7, temporal: 0.5 };
  const EC = { spatial: LIN.ink, similarity: LIN.indigo, temporal: LIN.orangeD };
  for (const [key, E] of Object.entries(R.edgeSets)) {
    const M = E.a.length, alpha = new Float32Array(M), rgb = new Float32Array(M * 3);
    for (let j = 0; j < M; j++) {
      if (eAlive(E, j, k)) alpha[j] = EA[key];
      rgb.set(EC[key], j * 3);
    }
    edges[key] = { alpha, rgb };
  }
  const nf = IDX.num_frames, planeAlpha = new Float32Array(nf), outlines = [];
  for (let f = 0; f < nf; f++) {
    if (R.insEv[f] <= k) { planeAlpha[f] = 0.13; outlines.push([f, HEX.plane, 0.22]); }
  }
  const fr = R.frames[t];
  for (const f of fr.short || []) if (!(R.insEv[f] <= k)) { planeAlpha[f] = 0.4; outlines.push([f, HEX.green, 0.85]); }
  planeAlpha[t] = 0.85;
  outlines.push([t, HEX.orangeD, 1]);
  outlines.push(["anchor", HEX.blue, 0]);
  return { st, k, nodeScale, nodeColor, edges, planeAlpha, outlines, links: [], anchors: [], nowFrame: t, nowLabel: "now" };
}

function dimAll(v, keep) {      // grey out every live node not in `keep`
  for (const i of v.st.live) {
    if (keep && keep.has(i)) continue;
    v.nodeColor.set(LIN.dim2, i * 3);
    v.nodeScale[i] *= 0.5;
  }
  for (const e of Object.values(v.edges)) for (let j = 0; j < e.alpha.length; j++) e.alpha[j] *= 0.25;
  for (let f = 0; f < v.planeAlpha.length; f++) if (f !== S.t) v.planeAlpha[f] *= 0.5;
}

function computeVisual() {
  const t = S.t;
  const k = R.kEnd[t];
  if (S.level === "growth") return baseVisual(k, t);
  if (S.level === "partition") {
    const v = baseVisual(k, t);
    const f = focusFrame();
    const keep = new Set(R.byFrameNodes[f]);
    dimAll(v, keep);
    for (const i of keep) v.nodeScale[i] *= 1.35;
    for (const [key, E] of Object.entries(R.edgeSets)) {
      const e = v.edges[key];
      for (let j = 0; j < E.a.length; j++) if (keep.has(E.a[j]) && keep.has(E.b[j]) && eAlive(E, j, k)) e.alpha[j] = 0.8;
    }
    if (f !== t) { v.planeAlpha[f] = 0.8; v.outlines.push([f, HEX.orange, 1]); }
    v.focus = f;
    return v;
  }
  if (S.level === "retrieval") return retrievalVisual(k, t);
  return managementVisual(t);
}

// ------------------------------------------------------------------------------------------- retrieval
function retData(t) {
  const ret = R.frames[t].ret;
  if (!ret) return null;
  if (ret._d) return ret._d;
  const b = R.buf, d = { ret };
  if (ret.cand) d.cand = { ids: tv(b, ret.cand.ids), sc: tv(b, ret.cand.sc), br: tv(b, ret.cand.br) };
  if (ret.ppr) {
    const p = ret.ppr;
    d.ppr = { final: tv(b, p.final), itIdx: tv(b, p.it_idx), itVal: tv(b, p.it_val), sel: tv(b, p.sel), selsc: tv(b, p.selsc) };
    d.seedSet = new Set(p.seeds);
  }
  if (ret.cons) d.owner = tv(b, ret.cons.owner);
  ret._d = d;
  return d;
}
function pprValues(t, it) {      // Map node -> relevance at iteration `it` (top-k for intermediate iterates, all for the last)
  const d = retData(t), p = d.ret.ppr, st = stateAt(R, R.kEnd[t]);
  const m = new Map();
  if (it >= p.count - 1) {
    for (let j = 0; j < d.ppr.final.length; j++) { const v = deLog(d.ppr.final[j], p.fmax); if (v > 0) m.set(st.live[j], v); }
    return { m, vmax: p.fmax, full: true };
  }
  const k = p.k, vmax = p.it_max[it];
  for (let j = 0; j < k; j++) {
    const v = deLog(d.ppr.itVal[it * k + j], vmax);
    if (v > 0) m.set(st.live[d.ppr.itIdx[it * k + j]], v);
  }
  return { m, vmax, full: false };
}
const logNorm = (v, vmax, dec = 3) => Math.max(0, Math.min(1, (Math.log10(v / vmax) + dec) / dec));

function retrievalVisual(k, t) {
  const v = baseVisual(k, t);
  const d = retData(t);
  v.focus = S.pin ?? t;
  if (!d || !d.ppr) { dimAll(v); return v; }
  const p = d.ret.ppr;
  const step = S.rstep;
  const R2 = (i) => nodeR(R, i, v.st.ntok[i]);
  if (step === "route") { dimAll(v); return v; }
  if (step === "seeds") {
    const keep = new Set(d.cand.ids);
    dimAll(v, keep);
    const n = d.cand.ids.length, hi = d.cand.sc[0], lo = d.cand.sc[n - 1];
    for (let j = 0; j < n; j++) {
      const i = d.cand.ids[j], x = (d.cand.sc[j] - lo) / Math.max(1e-6, hi - lo);
      v.nodeColor.set(rampLin(0.15 + 0.8 * x), i * 3);
      v.nodeScale[i] = R2(i) * (0.9 + 0.7 * x);
    }
    for (const i of p.seeds) { v.nodeColor.set(LIN.indigo, i * 3); v.nodeScale[i] = R2(i) * 2.6; }
    return v;
  }
  if (step === "ppr") {
    const { m, vmax } = pprValues(t, S.it);
    // highlight nodes within ~2 decades of the maximum; the long tail of tiny relevance stays grey
    const keep = new Set();
    for (const [i, val] of m) if (logNorm(val, vmax) > 0.3) keep.add(i);
    dimAll(v, keep);
    for (const i of keep) {
      const x = logNorm(m.get(i), vmax);
      v.nodeColor.set(rampLin(x), i * 3);
      v.nodeScale[i] = R2(i) * (0.8 + 1.9 * x);
    }
    if (S.it === 0) for (const i of p.seeds) v.nodeColor.set(LIN.indigo, i * 3);
    lightEdges(v, keep, k, 0.35);
    return v;
  }
  const sel = Array.from(d.ppr.sel);
  const selSet = new Set(sel);
  if (step === "extract") {
    dimAll(v, selSet);
    sel.forEach((i, j) => {
      const x = logNorm((d.ppr.selsc[j] / 65535) * p.fmax, p.fmax);
      const ex = d.owner && d.owner[j] === -1;
      v.nodeColor.set(ex ? LIN.grayB : LIN.blue, i * 3);
      v.nodeScale[i] = R2(i) * (ex ? 0.9 : 1.3 + 1.0 * x);
    });
    lightEdges(v, selSet, k, 0.4);
    return v;
  }
  if (step === "consolidate" || step === "payload") {
    const own = d.owner;
    const emitted = new Set();
    sel.forEach((i, j) => { if (own && own[j] === i) emitted.add(i); });
    dimAll(v, step === "consolidate" ? selSet : emitted);
    sel.forEach((i, j) => {
      const o = own ? own[j] : i;
      if (o === i) { v.nodeColor.set(LIN.blue, i * 3); v.nodeScale[i] = R2(i) * 2.0; }
      else if (step === "consolidate") {
        if (o >= 0) {
          v.nodeColor.set(LIN.blueL, i * 3);
          v.nodeScale[i] = R2(i) * 1.2;
          if (view) v.links.push([[...view.nodeWorld(i), ...view.nodeWorld(o)], HEX.blue, 0.55]);
        } else { v.nodeColor.set(LIN.grayB, i * 3); v.nodeScale[i] = R2(i) * 0.8; }
      }
    });
    if (step === "payload") {
      const pay = d.ret.pay;
      for (const row of pay.rows) {
        if (row.role === "cond" || row.role === "middle" || row.role === "short") {
          for (const f of row.frames) {
            v.planeAlpha[f] = Math.max(v.planeAlpha[f], row.role === "short" ? 0.6 : 0.45);
            v.outlines.push([f, HEX.green, 1]);
          }
        }
      }
      v.outlines.push(["anchor", HEX.blue, 0.9]);
    }
    return v;
  }
  return v;
}
function lightEdges(v, set, k, a) {
  for (const [key, E] of Object.entries(R.edgeSets)) {
    const e = v.edges[key];
    for (let j = 0; j < E.a.length; j++) if (set.has(E.a[j]) && set.has(E.b[j]) && eAlive(E, j, k)) e.alpha[j] = a;
  }
}

// ------------------------------------------------------------------------------------------- management
function utilMap(m) {
  if (m._util !== undefined) return m._util;
  if (!m.util) return (m._util = null);
  const vals = tv(R.buf, m.util.val), st = stateAt(R, m.e - 1), mp = new Map();
  st.live.forEach((i, j) => mp.set(i, (vals[j] / 65535) * m.util.max));
  return (m._util = mp);
}
function managementVisual(t) {
  const m = mgAt(t);
  if (!m) { const v = baseVisual(R.kEnd[t], t); v.focus = S.pin ?? t; return v; }
  const order = MSTEPS.map((s) => s[0]);
  const si = order.indexOf(S.mstep);
  const kb = m.e - 1, ka = m.e;
  const after = S.mstep === "after";
  const v = baseVisual(after ? ka : kb, t);
  const cat = mgCats(m);
  const util = utilMap(m);
  if (util && !after) {
    let umax = 0;
    for (const x of util.values()) umax = Math.max(umax, x);
    for (const i of v.st.live) {
      const u = util.get(i);
      if (u == null) continue;
      v.nodeColor.set(rampLin(0.08 + 0.92 * Math.sqrt(u / (umax || 1))), i * 3);
    }
  }
  const stepOf = new Map();
  for (const n of cat.orphan) stepOf.set(n, 1);
  for (const n of cat.redundancy) stepOf.set(n, 2);
  for (const n of cat.capacity) stepOf.set(n, 3);
  for (const n of cat.other) if (!stepOf.has(n)) stepOf.set(n, 3);
  const removedSet = new Set();
  if (!after) {
    for (const [n, s] of stepOf) {
      if (s < si) { v.nodeScale[n] = 0; removedSet.add(n); }
      else if (s === si) {
        v.nodeColor.set(LIN.red, n * 3);
        v.nodeScale[n] *= 1.3;
      }
    }
    // edges: removed with earlier steps -> hidden; touching this step's nodes -> red
    const cur = new Set([...stepOf].filter(([, s]) => s === si).map(([n]) => n));
    for (const [key, E] of Object.entries(R.edgeSets)) {
      const e = v.edges[key];
      for (let j = 0; j < E.a.length; j++) {
        if (!e.alpha[j]) continue;
        if (removedSet.has(E.a[j]) || removedSet.has(E.b[j])) e.alpha[j] = 0;
        else if (cur.has(E.a[j]) || cur.has(E.b[j])) { e.alpha[j] = 0.85; e.rgb.set(LIN.red, j * 3); }
      }
    }
    if (S.mstep === "capacity" && m.anchor) {
      const acc = new Map();
      for (const [a, ns] of Object.entries(m.anchor)) {
        let sx = 0, sy = 0;
        for (const n of ns) { sx += R.cx[n]; sy += R.cy[n]; }
        acc.set(+a, [sx / ns.length, sy / ns.length, 0.05 + 0.012 * Math.sqrt(ns.length)]);
      }
      const list = [...acc.entries()];
      v.anchors = list.map(([, p]) => p);
      v.anchorIds = list.map(([a]) => a);
      v.outlines.push(["anchor", HEX.blue, 0.9]);
      if (view) {
        const pos = new Map(list.map(([a], idx) => [a, idx]));
        for (const [n, a] of cat.anchorOf) {
          const ai = pos.get(a);
          if (ai == null) continue;
          v.links.push([[...view.nodeWorld(n), ...view.anchorWorldOf(v.anchors[ai])], HEX.blue, 0.35]);
        }
      }
    }
    if (S.mstep === "downsample" && m.ds) {
      const sa = stateAt(R, ka);
      for (const [n] of m.ds.rounds) {
        v.nodeColor.set(LIN.indigo, n * 3);
        v.nodeScale[n] = nodeR(R, n, sa.ntok[n]);
      }
    }
  } else {
    // edges born in the manage event (graph repair) are highlighted
    for (const [key, E] of Object.entries(R.edgeSets)) {
      const e = v.edges[key];
      for (let j = 0; j < E.a.length; j++) if (E.birth[j] === ka) { e.alpha[j] = 0.95; e.rgb.set(LIN.indigo, j * 3); }
    }
  }
  v.focus = focusFrame();
  v.mg = m;
  return v;
}

// ------------------------------------------------------------------------------------------- counts / legend / info
function renderCounts(v) {
  const st = v.st, k = v.k;
  let sp = 0, tp = 0, si = 0;
  const cnt = (E) => { let c = 0; for (let j = 0; j < E.a.length; j++) if (eAlive(E, j, k)) c++; return c; };
  sp = cnt(R.edgeSets.spatial); tp = cnt(R.edgeSets.temporal); si = cnt(R.edgeSets.similarity);
  let frames = 0;
  for (let f = 0; f < IDX.num_frames; f++) if (R.insEv[f] <= k) frames++;
  const anchors = R.frames[S.t].st.anchors;
  $(".sgm-counts").innerHTML =
    `<span><b>${fmt(st.live.length)}</b> nodes <small>${fmt(st.nfg)} fg · ${fmt(st.live.length - st.nfg)} bg</small></span>` +
    `<span><b>${fmt(sp)}</b> spatial edges</span>` +
    `<span><b>${fmt(tp)}</b> temporal links</span>` +
    (si ? `<span><b>${fmt(si)}</b> similarity edges</span>` : "") +
    `<span title="native tokens held by the live graph nodes"><b>${fmt(st.tok)}</b> node tokens</span>` +
    `<span><b>${fmt(frames)}</b> frames in graph</span>` +
    (anchors != null ? `<span><b>${fmt(anchors)}</b> Anchors</span>` : "");
}

function legendItems() {
  const base = [
    ["dot", HEX.orange, "foreground node"], ["dot", HEX.slate, "background node"],
  ];
  const lv = S.level;
  if (lv === "retrieval") {
    const s = S.rstep;
    if (s === "seeds") return [["ramp", 0, "direct relevance"], ["dot", HEX.indigo, "seed"], ["dot", HEX.dim, "other node"]];
    if (s === "ppr") return [["ramp", 0, "PPR relevance (log)"], ["dot", HEX.indigo, "seed (iteration 0)"], ["dot", HEX.dim, "low or not shown"]];
    if (s === "extract") return [["dot", HEX.blue, "extracted"], ["dot", HEX.grayB, "excluded: frame in native memory"]];
    if (s === "consolidate") return [["dot", HEX.blue, "representative"], ["dot", HEX.blueL, "covered"], ["line", HEX.blue, "coverage"]];
    if (s === "payload") return [["dot", HEX.blue, "Graph-LT region"], ["box", HEX.green, "native frame (Cond / Middle / Short)"]];
    return [["dot", HEX.dim, "graph node"], ["box", HEX.orangeD, "query frame"]];
  }
  if (lv === "management") {
    const s = S.mstep;
    const out = s === "after" ? base.slice() : [["ramp", 0, "utility"]];
    if (["orphan", "redundancy", "capacity"].includes(s)) out.push(["dot", HEX.red, "removed at this step"]);
    if (s === "capacity") out.push(["diamond", HEX.blue, "Anchor"]);
    if (s === "downsample") out.push(["dot", HEX.indigo, "downsampled"]);
    if (s === "after") out.push(["line", HEX.indigo, "edge added by repair"]);
    return out;
  }
  if (lv === "partition") return [...base, ["box", HEX.orange, "partitioned frame"]];
  return [...base, ["box", HEX.orangeD, "current frame"], ["box", HEX.green, "Short FIFO (not yet in graph)"]];
}
function renderLegend() {
  const it = legendItems().map(([kind, hex, txt]) => {
    const sw = kind === "ramp"
      ? `<i class="ramp" style="background:linear-gradient(90deg,${RAMP.map(css).join(",")})"></i>`
      : `<i class="${kind}" style="--c:${css(hex)}"></i>`;
    return `<span>${sw}${txt}</span>`;
  }).join("");
  const e = R.final;
  const layer = (key, cls, txt, n) =>
    `<button type="button" data-layer="${key}" aria-pressed="${$(`.sgm-legend [data-layer="${key}"]`)?.getAttribute("aria-pressed") ?? "true"}"><i class="${cls}"></i>${txt}${n === 0 ? " <small>(none in this video)</small>" : ""}</button>`;
  $(".sgm-legend").innerHTML = `<div class="items">${it}</div><div class="layers" role="group" aria-label="Edge types">` +
    layer("spatial", "l-solid", "spatial", 1) + layer("temporal", "l-dash", "temporal", 1) +
    layer("similarity", "l-dot", "similarity", R.edgeSets.similarity.a.length) + "</div>";
}

function stepSeg(steps, cur, cls, disabled) {
  return `<div class="seg sgm-steps ${cls}" role="group" aria-label="Step">` + steps.map(([k, name], i) =>
    `<button type="button" data-k="${k}" class="${k === cur ? "on" : ""}" aria-pressed="${k === cur}" ${disabled && disabled(k) ? "disabled" : ""}><span class="n">${i + 1}</span>${name}</button>`).join("") + "</div>";
}

function renderInfo(v) {
  const box = $(".sgm-info");
  const t = S.t, fr = R.frames[t], fps = IDX.fps;
  const lv = S.level;
  let h = "";
  if (lv === "growth") {
    const ins = fr.ins;
    const ev = fr.ev;
    let add = 0, rem = 0;
    if (ev) for (let i = 0; i < R.N; i++) { if (R.birth[i] >= ev[0] && R.birth[i] < ev[1]) add++; if (R.death[i] >= ev[0] && R.death[i] < ev[1]) rem++; }
    h += `<p class="sgm-now">${ins.length
      ? `Frame <b>${ins.join(", ")}</b> leaves the Short FIFO and enters the graph: <b>+${add}</b> nodes${rem ? `, <b>−${rem}</b> removed by management` : ""}.`
      : t === 0 ? "Frame 0 is the conditioning frame. It enters the graph once the first prediction arrives." : "No frame enters the graph at this step."}</p>`;
    h += `<p class="note">Frame <b>${t}</b> is being tracked. A frame enters the graph only when it leaves the Short FIFO, so graph frames lag the tracked frame. Hover a node for its region; click a plane or node to show that frame on the right.</p>`;
    if (S.run === "demo") h += capNote();
  } else if (lv === "partition") {
    const f = v.focus, P = IDX.frames[f];
    h += `<div class="sgm-fgal"><button type="button" class="btn small ghost sgm-replay">Replay merges</button>
      <div class="sgm-prog" aria-hidden="true"><i></i></div><span class="sgm-phase"></span></div>`;
    const nodesF = R.byFrameNodes[f];
    const nfg = nodesF.filter((i) => R.fg0[i]).length;
    h += `<p class="note">Frame <b>${f}</b>: ${fmt(P.m)} merges turn 5,184 cells into <b>${P.n}</b> regions (FGAL threshold ${P.thr}, minimum region ${P.min} cells). ` +
      (R.insT[f] >= 0 ? `They became <b>${nodesF.length}</b> nodes (${nfg} foreground) when the frame entered the graph at tracking frame ${R.insT[f]}.` : "This frame never entered the graph.") + "</p>";
  } else if (lv === "retrieval") {
    const d = retData(t);
    const rt = fr.rt;
    const off = !d || !d.ppr;
    h += stepSeg(RSTEPS, S.rstep, "r", (k) => off && k !== "route" && k !== "payload");
    const stepTxt = RSTEPS.find((s) => s[0] === S.rstep)[2];
    h += `<p class="note sgm-steptext">${stepTxt}</p>`;
    if (rt) {
      const cs = { warmup: "warm-up", mixed: "mixed", all_unstable: "all unstable", all_stable: "all stable" }[rt.case] || rt.case;
      const nu = (rt.uns || []).length, nr = rt.stab ? rt.stab.length : IDX.frames[t].n;
      h += `<p class="sgm-kv"><span>routing <b>${cs}</b></span><span><b>${nu}</b> of ${nr} regions unstable</span></p>`;
      if (rt.case === "warmup") h += `<p class="note">Warm-up: fewer than ${rt.hist} history frames, so no stability check yet; every region is routed.</p>`;
    }
    if (off) h += `<p class="note">${fr.ret ? "Graph-LT retrieval is not active at this frame (the graph is still empty or too young)." : "No retrieval at this frame."}</p>`;
    else h += retrievalDetail(d, t);
  } else {
    const m = mgAt(t);
    if (!m) h += `<p class="note">No frame enters the graph at tracking frame ${t}, so there is no management step.</p>`;
    else {
      const cat = mgCats(m);
      const has = { before: 1, after: 1, orphan: cat.orphan.length, redundancy: cat.redundancy.length,
        capacity: cat.capacity.length || (m.cap && m.cap.trig), downsample: m.ds ? 1 : 0 };
      h += stepSeg(MSTEPS, S.mstep, "m", null);
      h += `<p class="note sgm-steptext">${MSTEPS.find((s) => s[0] === S.mstep)[2]}</p>`;
      h += mgDetail(m, cat, has);
    }
    if (S.run === "paper") h += `<p class="note">With the paper budgets the graph of this short clip stays mostly below the trigger; switch to <i>Reduced capacity (demo)</i> to see management at almost every frame.</p>`;
  }
  box.innerHTML = h;
  // wire step buttons
  const rs = $(".sgm-steps.r", box);
  if (rs) rs.addEventListener("click", (e) => {
    const b = e.target.closest("button"); if (!b || b.disabled) return;
    S.rstep = b.dataset.k;
    if (S.rstep === "ppr") startPpr();
    update();
  });
  const ms = $(".sgm-steps.m", box);
  if (ms) ms.addEventListener("click", (e) => {
    const b = e.target.closest("button"); if (!b) return;
    S.mstep = b.dataset.k;
    update();
  });
  for (const s of $$(".sgm-steps", box)) arrowNav(s);
  const it = $(".sgm-iter", box);
  if (it) it.addEventListener("input", () => { stopPpr(); S.it = +it.value; update(false, true); });
  const ip = $(".sgm-iplay", box);
  if (ip) ip.addEventListener("click", () => startPpr(true));
  const rp = $(".sgm-replay", box);
  if (rp) rp.addEventListener("click", () => startFgal(v.focus, true));
  if (lv === "partition") ensureFgal(v.focus);
  if (lv === "management") drawUtil(v);
  refreshIter();
}
function capNote() {
  const c = R.caps;
  return `<p class="note sgm-capnote"><b>Reduced capacity:</b> node target ${c.target_nodes} / trigger ${c.trigger_nodes}, token limits ${fmt(c.upper_tokens)} / ${fmt(c.lower_tokens)} (paper: 750 / 1,000 and 259,200 / 155,520), so that management acts on almost every frame of this 105-frame clip.</p>`;
}

function retrievalDetail(d, t) {
  const p = d.ret.ppr, st = stateAt(R, R.kEnd[t]);
  const s = S.rstep;
  let h = "";
  if (s === "seeds") {
    const rows = p.seeds.map((n, j) => {
      const ci = Array.from(d.cand.ids).indexOf(n);
      return `<tr><td>${j + 1}</td><td>${n}</td><td>${R.nFrame[n]}</td><td>${ci >= 0 ? d.cand.sc[ci].toFixed(3) : "–"}</td><td>${ci >= 0 ? d.cand.br[ci] : "–"}</td></tr>`;
    }).join("");
    h += `<p class="sgm-kv"><span><b>${fmt(d.ret.cand.n)}</b> nodes scored</span><span>top <b>10</b> are seeds</span></p>`;
    h += `<div class="sgm-tablewrap"><table class="sgm-table"><thead><tr><th>#</th><th>node</th><th>frame</th><th>Avg-MaxSim</th><th>best query region</th></tr></thead><tbody>${rows}</tbody></table></div>`;
  } else if (s === "ppr") {
    h += `<div class="sgm-iterbar"><button type="button" class="icon sgm-iplay" aria-label="Play the iterations"><svg viewBox="0 0 24 24"><path d="M8 5.5v13l10.5-6.5z" fill="currentColor"/></svg></button>
      <label><span class="sgm-itlab"></span><input type="range" class="sgm-iter" min="0" max="${p.count - 1}" step="1" value="${S.it}" aria-label="PPR iteration"></label></div>`;
    h += `<p class="sgm-kv sgm-itkv"></p>`;
  } else if (s === "extract") {
    const sel = Array.from(d.ppr.sel);
    let tok = 0, ex = 0;
    sel.forEach((i, j) => { if (d.owner && d.owner[j] === -1) ex++; else tok += st.ntok[i]; });
    h += `<p class="sgm-kv"><span><b>${sel.length}</b> nodes extracted</span><span>budget <b>${p.nb}</b> nodes / <b>${fmt(p.tb)}</b> tokens</span><span><b>${ex}</b> excluded (native frames)</span></p>`;
  } else if (s === "consolidate") {
    const c = d.ret.cons;
    h += `<p class="sgm-kv"><span>τ<sub>con</sub> = <b>${c.thr}</b></span><span><b>${c.n_emit}</b> representatives kept</span><span>from <b>${c.src.length}</b> source frames</span><span><b>${fmt(c.fg)}</b> fg + <b>${fmt(c.bg)}</b> bg tokens</span></p>`;
  } else if (s === "payload") {
    h += payloadBar(d.ret.pay, d.ret.ptrs);
  } else if (s === "route") {
    h += `<p class="note">Left: query frame ${t}. Unstable regions (orange) are routed to the graph; stable regions (green) are not. Hover a region for its stability.</p>`;
  }
  return h;
}
function payloadBar(pay, ptrs) {
  const name = { cond: "Cond", middle: "Middle", short: "Short", graph_lt: "Graph-LT", anchor: "Anchor" };
  const col = { cond: HEX.greenD, middle: HEX.green, short: 0x7fae6a, graph_lt: HEX.blue, anchor: 0x6f8fd0 };
  const rows = pay.rows.slice();
  const ptr = (pay.ptr || []).reduce((a, b) => a + b, 0);
  const total = rows.reduce((a, r) => a + r.ntok, 0) + ptr;
  const seg = rows.map((r) => `<i style="flex:${r.ntok};background:${css(col[r.role])}" title="${name[r.role]}: ${fmt(r.ntok)} tokens"></i>`).join("") +
    (ptr ? `<i style="flex:${Math.max(ptr, total * 0.004)};background:#4a4f57" title="object pointers: ${ptr}"></i>` : "");
  const list = rows.map((r) => {
    const fr = r.role === "graph_lt" ? `${r.nodes ? r.nodes.length : 0} regions from ${r.frames.length} frames (${r.frames.slice(0, 8).join(", ")}${r.frames.length > 8 ? ", …" : ""})`
      : r.role === "anchor" ? `${r.rows} Anchor summaries` : `frame${r.frames.length > 1 ? "s" : ""} ${r.frames.join(", ")}`;
    return `<li><i style="background:${css(col[r.role])}"></i><b>${name[r.role]}</b><span>${fr}</span><em>${fmt(r.ntok)}</em></li>`;
  }).join("") + (ptr ? `<li><i style="background:#4a4f57"></i><b>Pointers</b><span>object pointers (cond / native / graph)</span><em>${ptr}</em></li>` : "");
  return `<div class="sgm-paybar" role="img" aria-label="Memory payload, ${fmt(total)} keys">${seg}</div><ul class="sgm-paylist">${list}</ul>
    <p class="note">${fmt(pay.keys)} memory keys in total, in the tracker's order [Cond][Middle][Short][Graph-LT][Anchor][pointers].</p>`;
}

function mgDetail(m, cat, has) {
  let h = "";
  const c = m.cap || {};
  const s = S.mstep;
  const kv = (a) => `<p class="sgm-kv">${a.map((x) => `<span>${x}</span>`).join("")}</p>`;
  if (s === "before" || s === "after") {
    h += kv([`nodes <b>${fmt(m.nb)}</b> → <b>${fmt(m.na)}</b>`, `node tokens <b>${fmt(stateAt(R, m.e - 1).tok)}</b> → <b>${fmt(stateAt(R, m.e).tok)}</b>`,
      c.trigger ? `trigger <b>${c.trigger}</b> / target <b>${c.target}</b> live nodes` : ""]);
    h += `<ul class="sgm-ledger">
      <li><b>${cat.orphan.length}</b> temporal validation</li><li><b>${cat.redundancy.length}</b> redundancy compaction</li>
      <li><b>${cat.capacity.length}</b> utility eviction${cat.anchorOf.size ? ` (${cat.anchorOf.size} into ${Object.keys(m.anchor).length} Anchors)` : ""}</li>
      <li><b>${cat.downsample.length}</b> BG downsampled${m.ds ? ` (−${fmt(m.ds.reduced)} tokens)` : ""}</li></ul>`;
  } else if (s === "orphan") {
    h += kv([`<b>${cat.orphan.length}</b> nodes removed`]);
  } else if (s === "redundancy") {
    const r = m.red;
    h += r ? kv([`τ<sub>cmp</sub> = <b>${r.thr}</b>`, `<b>${r.units}</b> units examined`, `<b>${r.removed.length}</b> nodes removed`]) : kv(["not triggered (no node or token pressure)"]);
  } else if (s === "capacity") {
    h += c.trig ? kv([`live <b>${c.live_b}</b> &gt; trigger <b>${c.trigger}</b>`, `target <b>${c.target}</b>`, `<b>${c.prot}</b> protected`, `<b>${c.removed.length}</b> removed`])
      : kv([`not triggered${c.live_b != null ? `: live nodes ${c.live_b} ≤ trigger ${c.trigger}` : ""}`]);
    if (c.units && c.units.length) h += `<p class="note">Units in scoring order, bar height = mean node utility (square-root scale); red = evicted.</p><canvas class="sgm-util" height="70" aria-label="Utility of scored units"></canvas>`;
  } else if (s === "downsample") {
    h += m.ds ? kv([`<b>${m.ds.rounds.length}</b> background nodes downsampled`, `<b>−${fmt(m.ds.reduced)}</b> tokens`, `${m.plans || 0} planning rounds`])
      : kv(["not triggered (tokens within budget)"]);
  }
  return h;
}
function drawUtil(v) {
  const cv = $(".sgm-util");
  if (!cv) return;
  const m = v.mg, units = m.cap.units, rem = new Set(m.cap.removed);
  const w = cv.clientWidth || 300, hgt = 70, dpr = Math.min(2, devicePixelRatio || 1);
  cv.width = w * dpr; cv.height = hgt * dpr;
  const g = cv.getContext("2d");
  g.scale(dpr, dpr);
  const mx = Math.max(...units.map((u) => u[0]), 1e-9);
  const bw = w / units.length;
  units.forEach(([sc, ns], i) => {
    const del = ns.some((n) => rem.has(n));
    const hh = Math.max(1.5, Math.sqrt(sc / mx) * (hgt - 4));
    g.fillStyle = del ? css(HEX.red) : css(HEX.orangeL);
    g.fillRect(i * bw, hgt - hh, Math.max(1, bw - (bw > 3 ? 1 : 0)), hh);
  });
}

function refreshIter() {
  const lab = $(".sgm-itlab");
  if (!lab) return;
  const d = retData(S.t);
  if (!d || !d.ppr) return;
  const p = d.ret.ppr, st = stateAt(R, R.kEnd[S.t]);
  lab.innerHTML = `iteration <b>${S.it}</b> / ${p.count - 1}`;
  const sl = $(".sgm-iter");
  if (sl && +sl.value !== S.it) sl.value = S.it;
  sl && sl.setAttribute("aria-valuetext", `iteration ${S.it} of ${p.count - 1}`);
  const { m } = pprValues(S.t, S.it);
  $(".sgm-itkv").innerHTML = `<span>α = <b>${p.alpha}</b></span><span><b>${fmt(st.live.length)}</b> nodes in the graph</span>` +
    `<span><b>${fmt(m.size)}</b> ${S.it === p.count - 1 ? "with relevance &gt; 0" : "shown (top 64 of this iterate)"}</span>`;
}

// ------------------------------------------------------------------------------------------- PPR iteration player
let pprTimer = 0;
function startPpr(force) {
  stopPpr();
  const d = retData(S.t);
  if (!d || !d.ppr) return;
  if (reduce && !force) { S.it = d.ret.ppr.count - 1; return; }
  S.it = 0;
  const tick = () => {
    update(false, true);
    if (S.it >= d.ret.ppr.count - 1) return;
    pprTimer = setTimeout(() => { S.it++; tick(); }, 420);
  };
  tick();
}
function stopPpr() { clearTimeout(pprTimer); }

// ------------------------------------------------------------------------------------------- 2D panel
const imgCache = new Map();
let atlasImg = null;
function frameImg(f) {
  if (imgCache.has(f)) return imgCache.get(f);
  const im = new Image();
  im.decoding = "async";
  im.onload = () => { if (focusNow === f) draw2d(); };
  im.src = IMG + `f${String(f).padStart(3, "0")}.jpg`;
  imgCache.set(f, im);
  if (imgCache.size > 40) imgCache.delete(imgCache.keys().next().value);
  return im;
}
function prefetch(f) { if (f >= 0 && f < IDX.num_frames) frameImg(f); }
let focusNow = -1;
const PAL = [0xe0a46c, 0x8fb3d9, 0xa8c98f, 0xd49fb8, 0xc9b27a, 0x93c4bd, 0xb6a3d9, 0xe7c08a, 0x9fb0a0, 0xd9a28f, 0x84a9c9, 0xc4c780];

function cvSetup() {
  const cv = $(".sgm-canvas"), box = $(".sgm-frame");
  const w = box.clientWidth, h = Math.round((w * IDX.hw[0]) / IDX.hw[1]);
  const dpr = Math.min(2, devicePixelRatio || 1);
  if (cv.width !== Math.round(w * dpr) || cv.height !== Math.round(h * dpr)) {
    cv.width = Math.round(w * dpr); cv.height = Math.round(h * dpr);
    cv.style.height = h + "px";
  }
  const g = cv.getContext("2d");
  g.setTransform(dpr, 0, 0, dpr, 0, 0);
  return { g, w, h };
}
function drawBase(g, w, h, f, fade) {
  const im = frameImg(f);
  if (im.complete && im.naturalWidth) g.drawImage(im, 0, 0, w, h);
  else {
    if (!atlasImg) { atlasImg = new Image(); atlasImg.src = IMG + "atlas.jpg"; atlasImg.onload = () => draw2d(); }
    const A = IDX.atlas;
    if (atlasImg.complete && atlasImg.naturalWidth) g.drawImage(atlasImg, (f % A.cols) * A.tw, Math.floor(f / A.cols) * A.th, A.tw, A.th, 0, 0, w, h);
    else { g.fillStyle = "#e9e4dc"; g.fillRect(0, 0, w, h); }
  }
  if (fade) { g.fillStyle = `rgba(250,248,244,${fade})`; g.fillRect(0, 0, w, h); }
}
const off72 = document.createElement("canvas");
off72.width = off72.height = 72;
function drawCells(g, w, h, colorOf) {   // colorOf(cell) -> [r,g,b,a] or null
  const x = off72.getContext("2d"), id = x.createImageData(72, 72);
  for (let c = 0; c < 5184; c++) {
    const col = colorOf(c);
    if (!col) continue;
    id.data.set(col, c * 4);
  }
  x.putImageData(id, 0, 0);
  g.imageSmoothingEnabled = false;
  g.drawImage(off72, 0, 0, w, h);
  g.imageSmoothingEnabled = true;
}
function drawBounds(g, w, h, labOf, style, width) {
  const cw = w / 72, ch = h / 72;
  g.beginPath();
  for (let r = 0; r < 72; r++) for (let c = 0; c < 72; c++) {
    const a = labOf(r * 72 + c);
    if (c < 71 && labOf(r * 72 + c + 1) !== a) { g.moveTo((c + 1) * cw, r * ch); g.lineTo((c + 1) * cw, (r + 1) * ch); }
    if (r < 71 && labOf((r + 1) * 72 + c) !== a) { g.moveTo(c * cw, (r + 1) * ch); g.lineTo((c + 1) * cw, (r + 1) * ch); }
  }
  g.strokeStyle = style; g.lineWidth = width || 1; g.stroke();
}
const rgbA = (hex, a) => [(hex >> 16) & 255, (hex >> 8) & 255, hex & 255, Math.round(a * 255)];
function regionNodes(f, k) {     // region id -> node id alive at cursor k (frame f)
  const m = new Map();
  for (const i of R.byFrameNodes[f]) if (alive(R, i, k)) m.set(R.nRegion[i], i);
  return m;
}
function drawMask(g, w, h, t) {
  const fr = R.frames[t];
  if (!fr.mask) return;
  const runs = tv(R.buf, fr.mask), [mw, mh] = R.J.mask_wh;
  const x = drawMask.c || (drawMask.c = document.createElement("canvas"));
  x.width = mw; x.height = mh;
  const cx = x.getContext("2d"), id = cx.createImageData(mw, mh);
  let p = 0;
  for (let j = 0; j < runs.length; j++) {
    if (j % 2 === 1) for (let q = p; q < p + runs[j]; q++) id.data.set([224, 123, 57, 235], q * 4);
    p += runs[j];
  }
  cx.putImageData(id, 0, 0);
  g.drawImage(x, 0, 0, w, h);
  const [x0, y0, x1, y1] = fr.mbox, sx = w / IDX.hw[1], sy = h / IDX.hw[0];
  const r = Math.max(10, Math.hypot((x1 - x0) * sx, (y1 - y0) * sy) / 2 + 6);
  g.beginPath(); g.arc(((x0 + x1) / 2) * sx, ((y0 + y1) / 2) * sy, r, 0, Math.PI * 2);
  g.strokeStyle = "#fff"; g.lineWidth = 3; g.stroke();
  g.strokeStyle = css(HEX.orangeD); g.lineWidth = 1.6; g.stroke();
}
function nodeDots(g, w, h, ids, colorOf, rad) {
  for (const i of ids) {
    const c = colorOf(i);
    if (c == null) continue;
    g.beginPath();
    g.arc(R.cx[i] * w, R.cy[i] * h, rad ? rad(i) : 3.2, 0, Math.PI * 2);
    g.fillStyle = css(c); g.fill();
    g.lineWidth = 1.2; g.strokeStyle = "#fff"; g.stroke();
  }
}
function header(f, extra) {
  const t = S.t, fps = IDX.fps;
  const role = f === t ? "tracked frame" : R.insEv[f] <= R.kEnd[t] ? "graph frame" : "frame";
  $(".sgm-fhead .ttl").innerHTML = `Frame <b>${f}</b> <span>· ${fmtS(f, fps)} · ${role}</span>${extra ? ` <em>${extra}</em>` : ""}`;
  $(".sgm-unpin").hidden = S.pin == null;
}

function draw2d() {
  if (!R || !IDX) return;
  const t = S.t, lv = S.level;
  const { g, w, h } = cvSetup();
  const k = R.kEnd[t];
  let f;
  if (lv === "partition") {
    f = focusFrame();
    focusNow = f;
    header(f, "FGAL region partition");
    if (fgal.f === f && fgal.parent) drawFgal(g, w, h);
    else { drawBase(g, w, h, f, 0); }
    prefetch(f + 1);
    return;
  }
  if (lv === "retrieval" && S.pin == null) {
    f = t; focusNow = f;
    drawBase(g, w, h, f, 0.15);
    const fr = R.frames[t], rt = fr.rt, lab = labels(t);
    const unstable = new Set(rt ? rt.uns : []);
    const d = retData(t);
    let seedRegions = new Map();
    if (d && d.cand && (S.rstep === "seeds")) {
      d.ret.ppr.seeds.forEach((n, j) => {
        const ci = Array.from(d.cand.ids).indexOf(n);
        if (ci >= 0) { const r0 = d.cand.br[ci]; if (!seedRegions.has(r0)) seedRegions.set(r0, []); seedRegions.get(r0).push(j + 1); }
      });
    }
    drawCells(g, w, h, (c) => {
      const r0 = lab[c];
      if (S.rstep === "seeds") return seedRegions.has(r0) ? rgbA(HEX.indigo, 0.4) : unstable.has(r0) ? rgbA(HEX.orange, 0.12) : rgbA(HEX.green, 0.1);
      return unstable.has(r0) ? rgbA(HEX.orange, 0.38) : rgbA(HEX.green, 0.42);
    });
    drawBounds(g, w, h, (c) => lab[c], "rgba(255,255,255,.85)", 1);
    if (S.rstep === "seeds") {
      const info = regionInfo(t);
      g.font = "600 11px 'Source Sans 3', sans-serif"; g.textAlign = "center"; g.textBaseline = "middle";
      for (const [r0, js] of seedRegions) {
        const x = info.cx[r0] * w, y = info.cy[r0] * h, txt = js.join(",");
        const tw = g.measureText(txt).width + 10;
        g.fillStyle = css(HEX.indigo); roundRect(g, x - tw / 2, y - 9, tw, 18, 9); g.fill();
        g.fillStyle = "#fff"; g.fillText(txt, x, y + 0.5);
      }
    }
    drawMask(g, w, h, t);
    header(f, rt ? "query frame · routing" : "query frame");
    prefetch(t + 1);
    return;
  }
  f = curFocus();
  focusNow = f;
  const v = lastVis;
  const kk = v ? v.k : k;
  const rn = regionNodes(f, kk);
  const lab = labels(f);
  const inGraph = R.insEv[f] <= kk;
  drawBase(g, w, h, f, 0.1);
  if (lv === "growth" && !inGraph) {
    drawBounds(g, w, h, (c) => lab[c], "rgba(255,255,255,.55)", 1);
    if (f === t) drawMask(g, w, h, t);
    header(f, f === t ? "being tracked · not yet in the graph" : "not in the graph");
  } else {
    const colOfNode = (i) => {
      if (!v) return null;
      const lc = v.nodeColor ? linToHex(v.nodeColor, i) : HEX.slate;
      return lc;
    };
    drawCells(g, w, h, (c) => {
      const i = rn.get(lab[c]);
      if (i == null) return inGraph ? [120, 112, 100, 70] : null;
      const hx = colOfNode(i);
      return hx == null ? null : rgbA(hx, 0.42);
    });
    // hatch regions that are no longer in the graph
    if (inGraph) hatchMissing(g, w, h, lab, rn);
    drawBounds(g, w, h, (c) => lab[c], "rgba(255,255,255,.8)", 1);
    nodeDots(g, w, h, [...rn.values()], (i) => (v && v.nodeScale[i] > 0 ? colOfNode(i) : null));
    if (f === t) drawMask(g, w, h, t);
    const lost = IDX.frames[f].n - rn.size;
    header(f, inGraph ? `${rn.size} of ${IDX.frames[f].n} regions in memory${lost ? ` · ${lost} removed` : ""}` : "");
  }
  prefetch(t + 1);
}
function roundRect(g, x, y, w, h, r) { g.beginPath(); g.moveTo(x + r, y); g.arcTo(x + w, y, x + w, y + h, r); g.arcTo(x + w, y + h, x, y + h, r); g.arcTo(x, y + h, x, y, r); g.arcTo(x, y, x + w, y, r); g.closePath(); }
function linToHex(arr, i) {
  const s = (c) => Math.round(255 * (c <= 0.0031308 ? 12.92 * c : 1.055 * Math.pow(c, 1 / 2.4) - 0.055));
  return (s(arr[i * 3]) << 16) | (s(arr[i * 3 + 1]) << 8) | s(arr[i * 3 + 2]);
}
function hatchMissing(g, w, h, lab, rn) {
  const cw = w / 72, ch = h / 72;
  g.save();
  g.beginPath();
  for (let c = 0; c < 5184; c++) if (!rn.has(lab[c])) g.rect((c % 72) * cw, Math.floor(c / 72) * ch, cw + 0.3, ch + 0.3);
  g.clip();
  g.fillStyle = "rgba(60,55,50,.35)"; g.fillRect(0, 0, w, h);
  g.strokeStyle = "rgba(255,255,255,.5)"; g.lineWidth = 1;
  g.beginPath();
  for (let x = -h; x < w; x += 7) { g.moveTo(x, h); g.lineTo(x + h, 0); }
  g.stroke();
  g.restore();
}
const regCache = new Map();
function regionInfo(f) {
  if (regCache.has(f)) return regCache.get(f);
  const lab = labels(f), n = IDX.frames[f].n;
  const cnt = new Float64Array(n), sx = new Float64Array(n), sy = new Float64Array(n);
  for (let c = 0; c < 5184; c++) { const r0 = lab[c]; cnt[r0]++; sx[r0] += (c % 72) + 0.5; sy[r0] += Math.floor(c / 72) + 0.5; }
  const o = { cnt, cx: sx.map((x, i) => x / cnt[i] / 72), cy: sy.map((y, i) => y / cnt[i] / 72) };
  regCache.set(f, o);
  return o;
}
let lastVis = null;
function curFocus() { return lastVis && lastVis.focus != null ? lastVis.focus : S.pin ?? S.t; }

// ------------------------------------------------------------------------------------------- FGAL replay
const fgal = { f: -1, codes: null, parent: null, k: 0, running: false, raf: 0, cache: new Map() };
async function fgalCodes(f) {
  if (fgal.cache.has(f)) return fgal.cache.get(f);
  const buf = await getBuf(BASE + `fgal/f${String(f).padStart(3, "0")}.bin`);
  const a = new Uint16Array(buf);
  fgal.cache.set(f, a);
  if (fgal.cache.size > 12) fgal.cache.delete(fgal.cache.keys().next().value);
  return a;
}
function ensureFgal(f) {
  if (fgal.f === f && (fgal.parent || fgal.loading)) { paintFgalUI(); return; }
  startFgal(f, false);
}
async function startFgal(f, force) {
  stopFgal();
  fgal.f = f; fgal.loading = true; fgal.parent = null;
  const codes = await fgalCodes(f);
  if (fgal.f !== f) return;
  fgal.loading = false;
  fgal.codes = codes;
  fgal.parent = new Int32Array(5184).map((_, i) => i);
  fgal.k = 0;
  if (reduce && !force) { applyMerges(codes.length); fgal.running = false; draw2d(); paintFgalUI(); schedule(); return; }
  fgal.running = true;
  const dur = S.playing ? 1400 : 2600;
  const t0 = performance.now();
  const stepF = (now) => {
    if (fgal.f !== f || !fgal.running) return;
    const target = Math.min(codes.length, Math.ceil(codes.length * easeIO(Math.min(1, (now - t0) / dur))));
    applyMerges(target);
    draw2d();
    paintFgalUI();
    if (fgal.k < codes.length) fgal.raf = requestAnimationFrame(stepF);
    else { fgal.running = false; paintFgalUI(); draw2d(); if (S.playing) schedule(); }
  };
  fgal.raf = requestAnimationFrame(stepF);
}
const easeIO = (x) => (x < 0.5 ? 2 * x * x : 1 - Math.pow(-2 * x + 2, 2) / 2);
function stopFgal() { cancelAnimationFrame(fgal.raf); fgal.running = false; }
function find(p, x) { while (p[x] !== x) { p[x] = p[p[x]]; x = p[x]; } return x; }
function applyMerges(n) {
  const p = fgal.parent, c = fgal.codes;
  for (; fgal.k < n; fgal.k++) {
    const code = c[fgal.k], u = code >> 1, v = code & 1 ? u + 72 : u + 1;
    const a = find(p, u), b = find(p, v);
    if (a !== b) { if (a < b) p[b] = a; else p[a] = b; }
  }
}
function drawFgal(g, w, h) {
  const f = fgal.f, p = fgal.parent;
  const done = !fgal.running && fgal.k >= fgal.codes.length;
  drawBase(g, w, h, f, 0);
  const rootOf = new Int32Array(5184);
  for (let c = 0; c < 5184; c++) rootOf[c] = find(p, c);
  const k = R.kEnd[S.t];
  const lab = labels(f);
  drawCells(g, w, h, (c) => {
    const r0 = rootOf[c];
    const hx = PAL[(r0 * 2654435761 >>> 0) % PAL.length];
    return rgbA(hx, done ? 0.38 : 0.55);
  });
  drawBounds(g, w, h, (c) => rootOf[c], done ? "rgba(255,255,255,.95)" : "rgba(255,255,255,.6)", done ? 1.3 : 0.8);
  if (done) {
    const ids = R.byFrameNodes[f];
    nodeDots(g, w, h, ids, (i) => (R.fg0[i] ? HEX.orange : HEX.slate), (i) => 2.6 + Math.sqrt(R.size[i]) * 0.12);
  }
}
function paintFgalUI() {
  const bar = $(".sgm-prog i"), ph = $(".sgm-phase");
  if (!bar || !fgal.codes || fgal.f !== curFocus()) return;
  const M = fgal.codes.length, k = fgal.k;
  bar.style.width = (100 * k) / Math.max(1, M) + "%";
  const P = IDX.frames[fgal.f].ph;
  let phase = k < P[0] ? "ordinary merging" : k < P[0] + P[1] ? "minimum-size cleanup" : k < M ? "final pass" : "done";
  let regions = 0;
  for (let c = 0; c < 5184; c++) if (fgal.parent[c] === c) regions++;
  ph.textContent = k >= M ? `${regions} regions, one node each` : `${fmt(k)} / ${fmt(M)} merges · ${phase} · ${fmt(regions)} regions`;
}

// ------------------------------------------------------------------------------------------- tooltip / picking
const tip = document.createElement("div");
tip.className = "tip sgm-tip";
tip.hidden = true;
document.body.appendChild(tip);
function showTip(html, x, y) {
  tip.innerHTML = html; tip.hidden = false;
  const pad = 14, w = tip.offsetWidth, h = tip.offsetHeight;
  let X = x + pad, Y = y + pad;
  if (X + w > innerWidth - 8) X = x - w - pad;
  if (Y + h > innerHeight - 8) Y = y - h - pad;
  tip.style.left = Math.max(4, X) + "px"; tip.style.top = Math.max(4, Y) + "px";
}
function hideTip() { tip.hidden = true; }
function nodeTip(i) {
  const v = lastVis, t = S.t;
  const st = v ? v.st : stateAt(R, R.kEnd[t]);
  const fg = st.fg[i];
  let h = `<b>Node ${i}</b> · frame ${R.nFrame[i]} (${fmtS(R.nFrame[i], IDX.fps)})<br>region ${R.nRegion[i]} · <span class="k" style="background:${css(fg ? HEX.orange : HEX.slate)}"></span>${fg ? "foreground" : "background"}<br>${fmt(R.size[i])} cells · ${fmt(st.ntok[i])} tokens${st.ntok[i] !== R.ntok0[i] ? ` (was ${fmt(R.ntok0[i])})` : ""}`;
  if (S.level === "retrieval") {
    const d = retData(t);
    if (d && d.cand) {
      const ci = Array.from(d.cand.ids).indexOf(i);
      if (ci >= 0) h += `<br>Avg-MaxSim <b>${d.cand.sc[ci].toFixed(3)}</b> (rank ${ci + 1}${d.seedSet.has(i) ? ", seed" : ""})`;
    }
    if (d && d.ppr) {
      const sj = Array.from(d.ppr.sel).indexOf(i);
      if (sj >= 0) h += `<br>PPR relevance <b>${sig((d.ppr.selsc[sj] / 65535) * d.ret.ppr.fmax)}</b> · extracted #${sj + 1}`;
      else if (S.rstep === "ppr") {
        const { m } = pprValues(t, S.it);
        if (m.has(i)) h += `<br>PPR relevance <b>${sig(m.get(i), 2)}</b> (iteration ${S.it})`;
      }
      if (d.owner && sj >= 0) {
        const o = d.owner[sj];
        h += o === i ? "<br>trajectory representative" : o === -1 ? "<br>excluded: frame in native memory" : o >= 0 ? `<br>covered by node ${o}` : "";
      }
    }
  }
  if (S.level === "management") {
    const m = mgAt(t);
    if (m) {
      const u = utilMap(m);
      if (u && u.has(i)) h += `<br>utility <b>${sig(u.get(i))}</b>`;
      const cat = mgCats(m);
      if (cat.orphan.includes(i)) h += "<br><b>removed</b>: no temporal link (temporal validation)";
      else if (cat.redundancy.includes(i)) h += "<br><b>removed</b>: redundancy compaction";
      else if (cat.capacity.includes(i)) h += `<br><b>evicted</b> (utility)${cat.anchorOf.has(i) ? ` → Anchor ${cat.anchorOf.get(i)}` : ""}`;
      if (cat.downsample.includes(i)) h += "<br>BG tokens downsampled";
    }
  }
  return h;
}
function hover3d(h, x, y) {
  if (!h) { hideTip(); return; }
  if (h.kind === "node") showTip(nodeTip(h.i), x, y);
  else if (h.kind === "plane") showTip(`<b>Frame ${h.i}</b> · ${fmtS(h.i, IDX.fps)}<br>click to show it on the right`, x, y);
  else if (h.kind === "anchor") {
    const v = lastVis, a = v && v.anchorIds ? v.anchorIds[h.i] : null;
    const m = mgAt(S.t), ns = m && m.anchor && a != null ? m.anchor[a] : [];
    showTip(`<b>Anchor ${a}</b><br>absorbs ${ns.length} evicted node${ns.length === 1 ? "" : "s"} at this step`, x, y);
  }
}
function pick3d(h) {
  if (!h) return;
  const f = h.kind === "node" ? R.nFrame[h.i] : h.kind === "plane" ? h.i : null;
  if (f == null) return;
  S.pin = f;
  if (S.level === "partition") stopFgal();
  update();
}
function hover2d(e) {
  const cv = $(".sgm-canvas"), r = cv.getBoundingClientRect();
  const x = (e.clientX - r.left) / r.width, y = (e.clientY - r.top) / r.height;
  if (x < 0 || y < 0 || x >= 1 || y >= 1) { hideTip(); return; }
  const f = focusNow;
  if (f < 0) return;
  const c = Math.floor(y * 72) * 72 + Math.floor(x * 72);
  const reg = labels(f)[c];
  let h = `<b>Frame ${f}</b> · region ${reg} · ${fmt(regionInfo(f).cnt[reg])} cells`;
  if (S.level === "retrieval" && S.pin == null) {
    const rt = R.frames[S.t].rt;
    if (rt && rt.stab) h += `<br>stability <b>${rt.stab[reg] == null ? "–" : rt.stab[reg].toFixed(2)}</b> (τ<sub>route</sub> = ${rt.thr})`;
    if (rt) h += `<br>${(rt.uns || []).includes(reg) ? "unstable → routed to the graph" : "stable → native memory only"}`;
  } else if (S.level !== "partition") {
    const v = lastVis;
    const rn = regionNodes(f, v ? v.k : R.kEnd[S.t]);
    const i = rn.get(reg);
    if (i != null) h = nodeTip(i);
    else if (R.insEv[f] <= (v ? v.k : R.kEnd[S.t])) h += "<br>no longer in the graph";
  }
  showTip(h, e.clientX, e.clientY);
}


boot().catch((e) => {
  console.error("[sgm]", e);
  root.classList.remove("sgm-loading");
  const msg = $(".sgm-3d-msg");
  if (msg) msg.textContent = "Could not load the recorded trace.";
  root.classList.add("sgm-failed");
});
