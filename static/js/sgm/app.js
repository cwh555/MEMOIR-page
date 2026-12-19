// "Inside the memory": replays a recorded MEMOIR trace (SA-V val sav_030268, paper configuration) in a 3D graph view
// and a 2D frame panel. Data: static/data/sgm, written by tools/trace/export_web.py: a compact core (node table, edges,
// graph events, per-frame summaries) loaded up front; per-frame details (routing, retrieval, management, masks) and FGAL
// region maps in chunks of 16 frames, loaded when a frame needs them. Loaded lazily by the bootstrap in index.html.
const BASE = "static/data/sgm/";
const IMG = "static/images/sgm/";
const root = document.getElementById("sgm-viz");
const $ = (s, r = root) => r.querySelector(s);
const $$ = (s, r = root) => Array.from(r.querySelectorAll(s));
const reduce = window.matchMedia && matchMedia("(prefers-reduced-motion: reduce)").matches;

const HEX = {
  orange: 0xe07b39, orangeD: 0xb5581c, orangeL: 0xf8b384, peach: 0xfdf1e6, green: 0x4f8a3c, greenD: 0x2f5a22,
  greenL: 0x7fae6a, indigo: 0x5a3fc8, blue: 0x1f4ea8, blueL: 0x9db3e0, ink: 0x23272d, slate: 0x8d97a5, dim: 0xd3ccc1,
  dim2: 0xe2ddd4, red: 0xb3261e, plane: 0xb9b0a3, grayB: 0xb4b9c2,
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
const pad3 = (n) => String(n).padStart(3, "0");

// ------------------------------------------------------------------------------------------- data
// DATA_V: bump when static/data/sgm is regenerated, so cached data never meets newer code (Pages caches 10 min)
const DATA_V = "20261219b";
const vurl = (u) => u + (u.includes("?") ? "&" : "?") + "v=" + DATA_V;
async function getJSON(u) { const r = await fetch(vurl(u)); if (!r.ok) throw new Error(u + " " + r.status); return r.json(); }
async function getBuf(u) { const r = await fetch(vurl(u)); if (!r.ok) throw new Error(u + " " + r.status); return r.arrayBuffer(); }
const TA = { u8: Uint8Array, u16: Uint16Array, u32: Uint32Array, i16: Int16Array, i32: Int32Array, f32: Float32Array };
const tv = (buf, ref) => (ref ? new TA[ref.d](buf, ref.o, ref.n) : null);
const deLog = (q, vmax) => (q === 0 ? 0 : vmax * Math.pow(10, ((q - 1) / 254) * 6 - 6));

let IDX = null, RK = null;
const chunkOf = (t) => Math.floor(t / IDX.chunk);

// "SAM 3 reads now": frames where SAM 3 alone (no MEMOIR) found the target, from its output masks
// (tools/trace/export_sam3_masks.py). Its native memory at frame t (Proposition 1 of the paper): frame 0 plus the K most
// recent frames of O_t = {t-1} and every earlier frame whose prediction passed selection, approximated here by "its
// output mask is non-empty".
let S3 = null;
async function loadSam3() {
  try {
    const J = await getJSON(BASE + "sam3.json");
    const ok = new Uint8Array(IDX.num_frames);
    for (const [a, b] of J.found) ok.fill(1, a, b + 1);
    S3 = { ok, K: J.K || 6 };
  } catch (e) { console.warn("[sgm] no SAM 3 masks:", e); }
}
function sam3Window(t) {
  if (!S3 || t < 1) return [];
  const out = [0], o = [];
  if (t - 1 > 0) o.push(t - 1);
  for (let s = t - 2; s > 0 && o.length < S3.K; s--) if (S3.ok[s]) o.push(s);
  return out.concat(o.reverse());
}
const spans = (fs) => {             // [197, 198, 199, 200, 208] -> "197–200, 208"
  const out = [];
  for (const f of fs) { const l = out[out.length - 1]; if (l && f === l[1] + 1) l[1] = f; else out.push([f, f]); }
  return out.map(([a, b]) => (a === b ? `${a}` : `${a}–${b}`)).join(", ");
};

// FGAL region maps, one file per chunk of frames
const regBufs = new Map();
function loadRegions(ci) {
  const c = regBufs.get(ci);
  if (c instanceof ArrayBuffer) return Promise.resolve(c);
  if (c) return c;
  const p = getBuf(BASE + `regions/c${pad3(ci)}.bin`).then((b) => { regBufs.set(ci, b); return b; })
    .catch((e) => { regBufs.delete(ci); throw e; });
  regBufs.set(ci, p);
  return p;
}
const labCache = new Map();
function labels(f) {             // Uint8Array(72*72) region id per cell, or null while its chunk loads
  if (labCache.has(f)) return labCache.get(f);
  const buf = regBufs.get(chunkOf(f));
  if (!(buf instanceof ArrayBuffer)) { loadRegions(chunkOf(f)).then(() => draw2d(), () => {}); return null; }
  const [o, n] = IDX.frames[f].r;
  const src = new Uint8Array(buf, o, n * 2), out = new Uint8Array(IDX.grid * IDX.grid);
  let p = 0;
  for (let i = 0; i < n; i++) { out.fill(src[2 * i], p, p + src[2 * i + 1]); p += src[2 * i + 1]; }
  labCache.set(f, out);
  if (labCache.size > 80) labCache.delete(labCache.keys().next().value);
  return out;
}

// per-frame details, one json + bin per chunk
const detChunks = new Map();
const NODET = {};
function loadDetail(ci) {
  const c = detChunks.get(ci);
  if (c && !(c instanceof Promise)) return Promise.resolve(c);
  if (c) return c;
  const p = Promise.all([getJSON(BASE + `${RK}/d${pad3(ci)}.json`), getBuf(BASE + `${RK}/d${pad3(ci)}.bin`)]).then(([J, buf]) => {
    for (const d of Object.values(J.frames)) d.buf = buf;
    const o = { frames: J.frames };
    detChunks.set(ci, o);
    return o;
  }).catch((e) => { detChunks.delete(ci); throw e; });
  detChunks.set(ci, p);
  return p;
}
function det(t) {                // details of tracking frame t, or null while its chunk loads
  const c = detChunks.get(chunkOf(t));
  return c && !(c instanceof Promise) ? c.frames[t] || NODET : null;
}
const ensureDet = (t) => (det(t) ? Promise.resolve() : loadDetail(chunkOf(t)));

async function loadRun(key) {
  const [J, buf] = await Promise.all([getJSON(BASE + `${key}/core.json`), getBuf(BASE + `${key}/core.bin`)]);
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
  const extra = pick(1);           // MemoryStructure temporal edges (none in these traces: temporal links live on units)
  if (extra.a.length) {
    const T2 = R.edgeSets.temporal;
    for (const k of ["a", "b", "birth", "death"]) T2[k] = Int32Array.from([...T2[k], ...extra[k]]);
  }
  // event cursors: kEnd[t] = last event at or before tracking frame t; insK[t] = last insert event of t
  const nf = R.frames.length;
  R.kEnd = new Int32Array(nf).fill(-1);
  R.insK = new Int32Array(nf).fill(-1);
  R.insEv = new Int32Array(IDX.num_frames).fill(1 << 30);
  R.insT = new Int32Array(IDX.num_frames).fill(-1);
  R.events.forEach(([t, kind, g], k) => {
    R.kEnd[t] = Math.max(R.kEnd[t], k);
    if (kind === 0) {
      R.insK[t] = Math.max(R.insK[t], k);
      if (g >= 0) { R.insEv[g] = Math.min(R.insEv[g], k); R.insT[g] = t; }
    }
  });
  for (let t = 1; t < nf; t++) R.kEnd[t] = Math.max(R.kEnd[t], R.kEnd[t - 1]);
  R.byFrameNodes = Array.from({ length: IDX.num_frames }, () => []);
  for (let i = 0; i < R.N; i++) R.byFrameNodes[R.nFrame[i]].push(i);
  R.stateCache = new Map();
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
  const base = 0.02 + 0.0017 * Math.sqrt(R.size[i] || 30);
  const f = ntok != null && R.ntok0[i] ? 0.6 + 0.4 * Math.min(1, ntok / R.ntok0[i]) : 1;
  return base * f;
};

// ------------------------------------------------------------------------------------------- UI state
const LEVELS = {
  pipeline: { name: "Full pipeline",
    cap: "One tracking step at a time, in MEMOIR's own order. Before frame t is segmented, the frame leaving the Short FIFO is admitted to the graph (Insert), BAM keeps the graph within budget (Manage), FGAL splits frame t into regions (Partition) and QCGR builds the memory frame t reads (Retrieve: Route, Retrieve, Read)." },
  growth: { name: "Graph growth",
    cap: "Every tracked frame is split into regions, and each region becomes a node once the frame leaves the recency window (the Short FIFO). Scrub or play to watch nodes, spatial edges and temporal links accumulate along the time axis." },
  partition: { name: "Frame partition",
    cap: "FGAL groups the 72×72 grid of SAM 3 memory tokens into spatially coherent regions. It merges neighbouring cells in order of feature distance, so many regions grow at once; each final region becomes one graph node." },
  retrieval: { name: "Region retrieval",
    cap: "QCGR answers one query frame in a single pass: Route sends only unstable regions to the graph, Retrieve seeds Personalized PageRank with direct matches, and Read consolidates trajectories and assembles the payload." },
  management: { name: "Management",
    cap: "After each insertion, BAM validates new nodes temporally, compacts redundant trajectory segments, evicts low-utility units into their Anchor and downsamples background tokens, keeping the graph within its node and token budgets." },
};
const RSTEPS = [
  ["route", "Route", "Temporal stability of each query region: the median, over the last 10 frames, of its best IoU with any region there. Regions below τ<sub>route</sub> = 0.8 are unstable and routed to the graph; stable ones read only the native memory."],
  ["seeds", "Seeds", "Direct relevance (Avg-MaxSim) of graph nodes to the routed regions, matched with the frozen memory-attention projections. The 10 best nodes become PPR seeds (indigo rings)."],
  ["ppr", "PPR", "Personalized PageRank spreads relevance from the seeds along spatial and temporal edges: p ← αr + (1−α)Pᵀp with α = 0.5, 10 iterations. Colour and size follow relevance (log scale)."],
  ["extract", "Extract", "Nodes are taken in order of PPR relevance until the retrieval node or token budget is exhausted (orange). Nodes whose frame is already in the native memory (Middle or Short) are excluded (green): that frame reaches the payload without PPR."],
  ["consolidate", "Consolidate", "Trajectory-level consolidation keeps one representative per redundant trajectory segment: a node covers the retrieved nodes of its trajectory with temporal path affinity C(i, j) ≥ τ<sub>con</sub>. Lines join covered nodes (light) to their representative."],
  ["payload", "Payload", "What the frozen memory attention reads: the native recency memory (green: conditioning, Middle and Short frames), the Graph-LT regions retrieved through PPR (orange) and the Anchor summaries (blue diamonds), plus object pointers."],
];
const RORDER = RSTEPS.map((s) => s[0]);
const MSTEPS = [
  ["before", "Before", "The graph right after the new frame was inserted, coloured by retrieval utility when management scored it (darker = more useful)."],
  ["orphan", "Temporal validation", "Nodes that leave the protected interval of the latest 7 observations without any temporal link are removed, whatever the budget."],
  ["redundancy", "Redundancy compaction", "Consecutive units of a trajectory with path affinity above τ<sub>cmp</sub> form a redundant segment; only its highest-utility unit is kept."],
  ["capacity", "Utility eviction", "If live nodes exceed the trigger, low-utility storage units are removed from the oldest end of each trajectory until the target is met. Each evicted prefix is summarised into its trajectory's Anchor (blue diamonds)."],
  ["downsample", "BG downsampling", "If tokens still exceed the token budget, lower-utility background regions lose tokens (they shrink) but keep their graph identity."],
  ["after", "After", "The rebuilt graph. Removed nodes are gone; edges added while repairing the graph are highlighted."],
];
const MORDER = MSTEPS.map((s) => s[0]);
const STAGES = [["insert", "Insert"], ["manage", "Manage"], ["partition", "Partition"], ["retrieve", "Retrieve"]];
const JUMPS = [
  ["target_leaves", "Target leaves", { stage: "retrieve", rstep: "route" }],
  ["target_returns", "Target returns", { stage: "retrieve", rstep: "route" }],
  ["first_eviction", "First eviction", { stage: "manage", mstep: "capacity" }],
  ["most_deletions", "Most deletions", { stage: "manage", mstep: "capacity" }],
  ["largest_retrieval", "Largest retrieval", { stage: "retrieve", rstep: "payload" }],
];
// Speed labels; each plays at RATE times its label (the paced beats read well only faster than "real time"), so the
// default "2×" runs at 4 times the beat durations below
const SPEEDS = [0.5, 1, 2, 4, 8], RATE = 2;
const rate = () => S.speed * RATE;
const S = { level: "pipeline", t: 0, playing: false, speed: 2, detail: "detailed", stage: "retrieve", ins: "after",
            rstep: "route", it: 10, mstep: "before", pin: null, sam3: true };
let R = null, view = null, viewOK = true;

// ------------------------------------------------------------------------------------------- boot
async function boot() {
  root.classList.add("sgm-loading");
  IDX = await getJSON(BASE + "index.json");
  RK = Object.keys(IDX.runs)[0];
  [R] = await Promise.all([loadRun(RK), loadSam3()]);
  S.t = R.J.jumps.target_returns ?? Math.min(IDX.num_frames - 1, 60);
  await Promise.all([ensureDet(S.t), loadRegions(chunkOf(S.t))]);
  buildUI();
  try {
    const { createView } = await import("./view3d.js?v=202612192000");
    view = createView($(".sgm-3d-host"), {
      index: IDX, atlasUrl: vurl(IMG + "atlas.jpg"), reducedMotion: reduce,
      onHover: (h, x, y) => hover3d(h, x, y), onPick: (h, e) => pick3d(h, e), margins: overlayMargins,
    });
    view.setRun(R);
    view.setSpeed(rate());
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
      if (!e.isIntersecting && T.on) tourHold();
    }), { threshold: 0.01 }).observe($(".sgm-3d"));
  } else if (viewOK) view.setActive(true);
  syncBeats();
  update(true);
  if (viewOK) view.resetView(...fitRange());
  if (location.hash === "#sgm-tour") startTour();
}
// the 3D camera frames these planes (and the Anchor bank) until the user moves the camera
function fitRange() {
  const n = IDX.num_frames;
  if (S.level === "growth" || S.level === "partition") return [0, n - 1];
  return [0, Math.min(n - 1, Math.max(60, Math.ceil((S.t + 3) / 60) * 60))];
}
function overlayMargins() {      // room taken by the counts / tour (top) and legend / tour (bottom) over the 3D canvas
  const host = $(".sgm-3d-host").getBoundingClientRect();
  const over = (e) => { const r = e.getBoundingClientRect(); return r.height > 0 && r.top < host.bottom && r.bottom > host.top ? r : null; };
  let top = 46, bottom = 26;       // the buttons in the top corners, the hint at the bottom
  for (const e of [$(".sgm-counts"), $(".sgm-legend"), $(".sgm-tour")]) {
    const r = over(e);
    if (!r) continue;
    if (r.top - host.top < host.bottom - r.bottom) top = Math.max(top, r.bottom - host.top + 10);
    else bottom = Math.max(bottom, host.bottom - r.top + 8);
  }
  return { top, bottom, side: 14 };
}

// ------------------------------------------------------------------------------------------- glossary
// The first occurrence of each glossary term in a block of generated text becomes <span class="gl" data-gl=KEY>,
// which main.js explains on hover / focus / tap. Text inside buttons, links, labels and existing terms is left alone.
const GLOSS = [["SGM", /\bSGM\b/], ["QCGR", /\bQCGR\b/], ["BAM", /\bBAM\b/], ["FGAL", /\bFGAL\b/],
  ["PPR", /Personalized PageRank|\bPPR\b/], ["Anchor", /\bAnchors?\b/], ["Route", /\bRoute\b/], ["Seeds", /\bSeeds\b/],
  ["Payload", /\bPayload\b/], ["FIFO", /\b(?:[Ss]hort )?FIFO\b/]];
function glossify(el) {
  const used = new Set(), skip = "button, a, label, select, .gl, .sgm-kv, .sgm-paylist, table, sub";
  const walk = document.createTreeWalker(el, NodeFilter.SHOW_TEXT, { acceptNode: (n) => (n.parentElement.closest(skip) ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_ACCEPT) });
  const nodes = [];
  for (let n = walk.nextNode(); n; n = walk.nextNode()) nodes.push(n);
  for (let n of nodes) {
    for (const [key, re] of GLOSS) {
      if (used.has(key) || !n) continue;
      const m = re.exec(n.data);
      if (!m) continue;
      used.add(key);
      const mid = n.splitText(m.index), after = mid.splitText(m[0].length);
      const sp = document.createElement("span");
      sp.className = "gl"; sp.dataset.gl = key; sp.tabIndex = 0;
      sp.textContent = m[0];
      mid.replaceWith(sp);
      // the rest of this text may hold other terms: carry on in the part before and the part after
      nodes.push(after);
      n = n.data ? n : null;
    }
  }
}

// ------------------------------------------------------------------------------------------- UI build
function buildUI() {
  const segLevel = $(".sgm-levels");
  segLevel.innerHTML = Object.entries(LEVELS).map(([k, v]) =>
    `<button type="button" data-k="${k}" aria-pressed="${k === S.level}" class="${k === S.level ? "on" : ""}">${v.name}</button>`).join("");
  segLevel.addEventListener("click", (e) => {
    const b = e.target.closest("button"); if (!b) return;
    setLevel(b.dataset.k);
    b.scrollIntoView({ block: "nearest", inline: "nearest" });
  });
  arrowNav(segLevel);
  const sc = $(".sgm-scrub");
  sc.max = IDX.num_frames - 1;
  sc.value = S.t;
  sc.addEventListener("input", () => { setPlaying(false); setT(+sc.value); });
  $(".sgm-play").addEventListener("click", () => setPlaying(!S.playing));
  $(".sgm-back").addEventListener("click", () => { setPlaying(false); stepBy(-1); });
  $(".sgm-fwd").addEventListener("click", () => { setPlaying(false); stepBy(1); });
  const sp = $(".sgm-speed");
  sp.innerHTML = SPEEDS.map((x) => `<option value="${x}" ${x === S.speed ? "selected" : ""}>${x}×</option>`).join("");
  sp.addEventListener("change", () => { S.speed = +sp.value; if (viewOK && view) view.setSpeed(rate()); if (S.playing) schedule(); });
  $(".sgm-reset").addEventListener("click", () => view && view.resetView(...fitRange()));
  $(".sgm-unpin").addEventListener("click", () => { S.pin = null; update(); });
  $(".sgm-legend").addEventListener("click", (e) => {
    const b = e.target.closest("button[data-layer]"); if (!b) return;
    const on = b.getAttribute("aria-pressed") !== "true";
    b.setAttribute("aria-pressed", on);
    if (b.dataset.layer === "sam3") S.sam3 = on;
    if (viewOK) view.setLayerVisible(b.dataset.layer, on);
  });
  // phones: counts and legend sit behind the (i) button
  const kb = $(".sgm-keybtn"), d3 = $(".sgm-3d");
  kb.addEventListener("click", () => { const on = !d3.classList.contains("show-key"); d3.classList.toggle("show-key", on); kb.setAttribute("aria-expanded", on); });
  // phones: the side panel is two tabs, the step (stepper + text) and the frame
  const side = $(".sgm-side"), tabs = $$(".sgm-tabs button");
  const setTab = (k, focus) => {
    side.dataset.tab = k;
    tabs.forEach((b) => { const on = b.dataset.tab === k; b.setAttribute("aria-selected", on); b.tabIndex = on ? 0 : -1; if (on && focus) b.focus(); });
    draw2d();
  };
  tabs.forEach((b) => b.addEventListener("click", () => setTab(b.dataset.tab)));
  $(".sgm-tabs").addEventListener("keydown", (e) => {
    if (e.key !== "ArrowRight" && e.key !== "ArrowLeft") return;
    setTab(side.dataset.tab === "step" ? "frame" : "step", true); e.preventDefault();
  });
  setTab("step");
  // caption: one line on short screens, "more" opens it
  const more = $(".sgm-more"), cap = $(".sgm-caption");
  more.addEventListener("click", () => { const on = !cap.classList.contains("open"); cap.classList.toggle("open", on); more.setAttribute("aria-expanded", on); more.textContent = on ? "less" : "more"; });
  new ResizeObserver(() => fitCaption()).observe(cap);
  // jump targets: chips (tall screens) and a menu in the transport row, + scrubber marks
  const J = R.J.jumps, n1 = IDX.num_frames - 1;
  const jl = JUMPS.filter(([k]) => J[k] != null);
  const jb = (cls) => jl.map(([k, name]) => `<button type="button" class="${cls}" data-k="${k}">${name} <span>${J[k]}</span></button>`).join("");
  $(".sgm-jumps").innerHTML = `<span class="lab">Jump to</span>` + jb("");
  $(".sgm-jumppop").innerHTML = jb("");
  const jbtn = $(".sgm-jumpbtn"), jpop = $(".sgm-jumppop");
  const jmenu = (open) => { jpop.hidden = !open; jbtn.setAttribute("aria-expanded", open); };
  jbtn.addEventListener("click", () => jmenu(jpop.hidden));
  document.addEventListener("pointerdown", (e) => { if (!jpop.hidden && !e.target.closest(".sgm-jumpmenu")) jmenu(false); });
  for (const box of [$(".sgm-jumps"), jpop]) box.addEventListener("click", (e) => {
    const b = e.target.closest("button[data-k]"); if (!b) return;
    if (box === jpop) { jmenu(false); jbtn.focus(); }
    jump(b.dataset.k);
  });
  addEventListener("memoir:sgm-jump", (e) => { if (R.J.jumps[e.detail] != null) { stopTour(); jump(e.detail); } });   // from "Video results"
  const at = (f) => `calc(9px + (100% - 18px) * ${(f / n1).toFixed(5)})`;
  $(".sgm-marks").innerHTML = (R.J.absent || []).map(([a, b]) =>
    `<i class="gap" style="left:${at(a)};width:calc((100% - 18px) * ${((b - a + 1) / n1).toFixed(5)})" title="target out of view, frames ${a}–${b}"></i>`).join("") +
    jl.map(([k]) => `<i class="tick" style="left:${at(J[k])}"></i>`).join("");
  // layout popover
  const lb = $(".sgm-laybtn"), lp = $(".sgm-laypop");
  lb.addEventListener("click", () => { const open = lp.hidden; lp.hidden = !open; lb.setAttribute("aria-expanded", open); });
  document.addEventListener("keydown", (e) => {
    if (e.key !== "Escape") return;
    if (!lp.hidden) { lp.hidden = true; lb.setAttribute("aria-expanded", false); lb.focus(); }
    else if (!jpop.hidden) { jmenu(false); jbtn.focus(); }
    else if (T.on) stopTour(true);
  });
  const lt = $(".sgm-ltime"), ls = $(".sgm-lspread"), li = $(".sgm-limg");
  const applyLayout = () => {
    const time = Math.pow(2, +lt.value), spread = Math.pow(2, +ls.value);
    $(".sgm-ltime + output").textContent = time.toFixed(time < 1 ? 2 : 1) + "×";
    $(".sgm-lspread + output").textContent = spread.toFixed(spread < 1 ? 2 : 1) + "×";
    if (!viewOK) return;
    view.setLayout({ time, spread, images: li.checked ? 1 : 0.22 });
    view.autoFit(...fitRange());
  };
  lt.addEventListener("input", applyLayout);
  ls.addEventListener("input", applyLayout);
  li.addEventListener("change", applyLayout);
  $(".sgm-lreset").addEventListener("click", () => { lt.value = 0; ls.value = 0; li.checked = true; applyLayout(); });
  // side panel controls (re-rendered with the state; listeners delegated once)
  const ctl = $(".sgm-ctl"), info = $(".sgm-info");
  ctl.addEventListener("click", onCtl);
  info.addEventListener("click", onCtl);
  arrowNav(ctl);
  info.addEventListener("input", (e) => {
    if (!e.target.classList.contains("sgm-iter")) return;
    setPlaying(false); stopPpr(); S.it = +e.target.value; syncBeats(); update(false, true);
  });
  // 2D canvas hover
  const cv = $(".sgm-canvas");
  cv.addEventListener("pointermove", (e) => hover2d(e));
  cv.addEventListener("pointerleave", () => { hideTip(); if (viewOK && view) view.highlight(-1); });
  new ResizeObserver(() => draw2d()).observe($(".sgm-side"));
  // tour
  $(".sgm-tourbtn").addEventListener("click", () => (T.on ? stopTour() : startTour()));
  $(".sgm-tprev").addEventListener("click", () => tourGo(T.i - 1));
  $(".sgm-tnext").addEventListener("click", () => (T.i >= T.beats.length - 1 ? stopTour() : tourGo(T.i + 1)));
  $(".sgm-texit").addEventListener("click", () => stopTour(true));
  // any other control used during the tour pauses its auto-advance (orbiting the 3D view does not)
  $(".sgm-app").addEventListener("pointerdown", (e) => {
    if (T.on && !e.target.closest(".sgm-tour, .sgm-tourbtn, canvas.sgm-gl, .sgm-keybtn, .sgm-tabs, .sgm-more")) tourHold();
  }, true);
  $(".sgm-app").addEventListener("keydown", (e) => {
    if (T.on && e.key !== "Escape" && e.key !== "Tab" && !e.target.closest(".sgm-tour")) tourHold();
  }, true);
  // scrolling to #sgm-viz (hero button, cross-links) lands on the app, not on the section heading
  const lead = () => root.style.setProperty("--sgm-lead", Math.max(0, $(".sgm-app").getBoundingClientRect().top - root.getBoundingClientRect().top - 8) + "px");
  lead();
  new ResizeObserver(lead).observe(root);
}
function onCtl(e) {                 // stage / step / detail buttons of the side panel
  const b = e.target.closest("button");
  if (!b || b.disabled) return;
  const grp = b.parentElement;
  if (grp.classList.contains("sgm-steps") && grp.classList.contains("r")) {
    setPlaying(false);
    S.rstep = b.dataset.k;
    if (S.level === "pipeline") S.stage = "retrieve";
    S.it = 10;
    syncBeats();
    if (S.rstep === "ppr") startPpr();
    update();
  } else if (grp.classList.contains("sgm-steps") && grp.classList.contains("m")) {
    setPlaying(false);
    S.mstep = b.dataset.k;
    if (S.level === "pipeline") S.stage = "manage";
    syncBeats();
    update();
  } else if (grp.classList.contains("sgm-stages")) {
    setPlaying(false);
    const i = P.beats.findIndex((x) => x.set && x.set.stage === b.dataset.k);
    if (i >= 0) applyBeat(i);
  } else if (grp.classList.contains("sgm-detail")) {
    if (b.dataset.k === S.detail) return;
    S.detail = b.dataset.k;
    const playing = S.playing;
    setPlaying(false);
    syncBeats();
    update();
    if (playing) setPlaying(true);
  } else if (b.classList.contains("sgm-iplay")) { setPlaying(false); startPpr(true); }
  else if (b.classList.contains("sgm-playall")) playAllSteps();
  else if (b.classList.contains("sgm-replay")) { setPlaying(false); startFgal(curFocus(), 2600 / rate()); }
}
function fitCaption() {             // show "more" only when the one-line caption is cut
  const cap = $(".sgm-caption"), more = $(".sgm-more");
  if (cap.classList.contains("open")) { more.hidden = false; return; }
  more.hidden = !(cap.scrollWidth > cap.clientWidth + 1);
}
function markSeg(seg, k) {
  $$("button", seg).forEach((b) => { const on = b.dataset.k === k; b.classList.toggle("on", on); b.setAttribute("aria-pressed", on); });
}
function arrowNav(seg) {             // arrow keys move along the buttons of the focused button's group
  seg.addEventListener("keydown", (e) => {
    if (e.key !== "ArrowRight" && e.key !== "ArrowLeft") return;
    const cur = document.activeElement;
    if (!cur || cur.tagName !== "BUTTON" || !seg.contains(cur)) return;
    const bs = $$(":scope > button:not(:disabled)", cur.parentElement), i = bs.indexOf(cur);
    if (i < 0) return;
    const j = (i + (e.key === "ArrowRight" ? 1 : bs.length - 1)) % bs.length;
    bs[j].focus(); bs[j].click(); e.preventDefault();
  });
}
function setLevel(k) {
  if (k === S.level) return;
  setPlaying(false);
  S.level = k;
  S.pin = null;
  markSeg($(".sgm-levels"), k);
  stopFgal(); stopPpr();
  if (k === "retrieval") { S.rstep = "payload"; S.it = 10; }
  if (k === "management") { const m = mgAt(S.t); S.mstep = m && mgCats(m).capacity.length ? "capacity" : "before"; }
  if (k === "pipeline") { S.stage = "insert"; S.ins = "before"; }
  syncBeats(k === "pipeline");
  update(true);
}
async function setT(t) {
  t = Math.max(0, Math.min(IDX.num_frames - 1, t));
  S.t = t;
  $(".sgm-scrub").value = t;
  await ensureDet(t);
  if (S.t !== t) return;
  syncBeats();
  update();
}
async function jump(key) {
  const t = R.J.jumps[key], want = JUMPS.find((j) => j[0] === key)[2];
  if (t == null) return;
  setPlaying(false);
  stopFgal(); stopPpr();
  S.pin = null;
  S.t = t;
  $(".sgm-scrub").value = t;
  await ensureDet(t);
  if (want.mstep) {     // the management step that removed the most nodes
    const m = mgAt(t), c = m && mgCats(m);
    if (c) S.mstep = ["orphan", "redundancy", "capacity"].reduce((a, b) => (c[b].length > c[a].length ? b : a), "capacity");
  }
  if (S.level === "pipeline") { S.stage = want.stage; if (want.rstep) { S.rstep = want.rstep; S.it = 10; } }
  else if (S.level === "retrieval" && want.rstep) { S.rstep = want.rstep; S.it = 10; }
  if (S.level === "pipeline" && want.stage === "manage" && !mgAt(t)) S.stage = "insert";
  syncBeats();
  update();
}

// ------------------------------------------------------------------------------------------- beats (playback)
// Every level is played as a list of beats per tracking frame; a beat sets some fields of S and lasts `dur`
// milliseconds at 1x. Play walks the beats (then the next frame); step back / forward move by one beat.
const P = { t: -1, level: "", detail: "", beats: [], i: 0, timer: 0, stopAtEnd: false, until: -1 };
function rBeats(t, compact) {
  const d = retData(t), out = [];
  const add = (rstep, dur, it) => out.push({ set: { stage: "retrieve", rstep, it: it ?? 10 }, dur });
  const D = det(t);
  if (!d || !d.ppr) { add("route", 1400); if (D && D.ret && D.ret.pay) add("payload", 1600); return out; }
  const f = compact ? 0.7 : 1, n = d.ret.ppr.count;
  add("route", 1500 * f); add("seeds", 1500 * f);
  for (let i = 0; i < n; i++) add("ppr", i === n - 1 ? 1000 * f : compact ? 240 : 420, i);
  add("extract", 1500 * f); add("consolidate", 1700 * f); add("payload", 2200 * f);
  return out;
}
function mFired(t) {
  const m = mgAt(t);
  if (!m) return null;
  const c = mgCats(m);
  return MORDER.filter((k) => (k === "orphan" ? c.orphan.length : k === "redundancy" ? c.redundancy.length
    : k === "capacity" ? c.capacity.length : k === "downsample" ? (m.ds ? 1 : 0) : 0));
}
function mBeats(t, mode) {
  const fired = mFired(t);
  const add = (mstep, dur) => ({ set: { stage: "manage", mstep }, dur });
  if (!fired) return mode === "level" ? [add("before", 1200)] : [];
  if (mode === "level") return ["before", ...fired, "after"].map((k) => add(k, 1500));
  if (mode === "brief") return fired.length ? [add("after", 1100)] : [];
  return fired.length ? [...fired, "after"].map((k) => add(k, 1200)) : [add("after", 700)];
}
function pBeats(t) {
  const brief = S.detail === "brief", out = [];
  const has = R.frames[t].ins.length > 0;
  if (!has) out.push({ set: { stage: "insert", ins: "after" }, dur: 700 });
  else if (brief) out.push({ set: { stage: "insert", ins: "after" }, dur: 1100 });
  else out.push({ set: { stage: "insert", ins: "before" }, dur: 800 }, { set: { stage: "insert", ins: "after" }, dur: 1200 });
  out.push(...mBeats(t, brief ? "brief" : "pipe"));
  out.push({ set: { stage: "partition" }, fgal: !brief, dur: brief ? 800 : 2000 });
  if (brief) {
    const D = det(t), d = retData(t);
    out.push({ set: { stage: "retrieve", rstep: d && d.ppr ? "payload" : D && D.ret && D.ret.pay ? "payload" : "route", it: 10 }, dur: 1700 });
  } else out.push(...rBeats(t, true));
  return out;
}
function beatsOf(t) {
  if (!det(t)) return [{ dur: 300 }];
  switch (S.level) {
    case "growth": return [{ dur: 170 }];
    case "partition": return [{ fgal: true, dur: 2600 }];
    case "retrieval": return rBeats(t, false);
    case "management": return mBeats(t, "level");
    default: return pBeats(t);
  }
}
function syncBeats(reset) {        // rebuild the beat list of S.t and find the beat matching S
  P.t = S.t; P.level = S.level; P.detail = S.detail;
  P.beats = beatsOf(S.t);
  if (reset) { P.i = 0; Object.assign(S, P.beats[0].set || {}); return; }
  const score = (b) => {
    const s = b.set || {};
    let x = 0;
    for (const [k, v] of Object.entries(s)) if (S[k] === v) x += k === "it" ? 1 : 4; else if (k === "stage") x -= 100;
    return x;
  };
  let best = 0, bs = -1e9;
  P.beats.forEach((b, i) => { const s = score(b); if (s > bs) { bs = s; best = i; } });
  P.i = best;               // S keeps what the user chose, even if no beat matches it exactly
}
function applyBeat(i) {
  const prev = P.beats[P.i];
  P.i = i;
  const b = P.beats[i];
  const onlyIt = prev && prev !== b && prev.set && b.set && prev.set.rstep === "ppr" && b.set.rstep === "ppr" && prev.set.stage === b.set.stage;
  Object.assign(S, b.set || {});
  update(false, onlyIt);
  if (b.fgal != null) {
    const f = S.level === "partition" ? focusFrame() : S.t;
    startFgal(f, b.fgal && !reduce ? (b.dur * 0.85) / rate() : 0);
  } else settleFgal();
}
let stepping = false;
async function stepBy(dir) {
  if (stepping) return true;
  if (P.t !== S.t || P.level !== S.level || P.detail !== S.detail) syncBeats();
  const i = P.i + dir;
  if (i >= 0 && i < P.beats.length) { applyBeat(i); return true; }
  const t = S.t + dir;
  if (t < 0 || t >= IDX.num_frames) return false;
  stepping = true;
  try { await ensureDet(t); } finally { stepping = false; }
  S.t = t;
  $(".sgm-scrub").value = t;
  P.t = t;
  P.beats = beatsOf(t);
  P.i = -1;
  applyBeat(dir > 0 ? 0 : P.beats.length - 1);
  // keep the next chunk warm while playing
  if (t + 3 < IDX.num_frames) ensureDet(t + 3).catch(() => {});
  return true;
}
function setPlaying(on, stopAtEnd) {
  S.playing = on;
  P.stopAtEnd = !!stopAtEnd;
  const b = $(".sgm-play");
  b.classList.toggle("playing", on);
  b.setAttribute("aria-label", on ? "Pause" : "Play");
  const pa = $(".sgm-playall");
  if (pa) pa.classList.toggle("playing", on && P.stopAtEnd);
  clearTimeout(P.timer);
  if (!on) { P.until = -1; return; }
  stopPpr();
  if (P.t !== S.t || P.level !== S.level || P.detail !== S.detail) syncBeats();
  if (S.t >= IDX.num_frames - 1 && P.i >= P.beats.length - 1) {     // at the very end: start over
    setT(S.level === "retrieval" || S.level === "pipeline" ? R.J.jumps.first_retrieval ?? 0 : 0).then(() => { syncBeats(true); update(); schedule(); });
    return;
  }
  schedule();
}
function schedule() {
  clearTimeout(P.timer);
  if (!S.playing) return;
  const b = P.beats[P.i];
  P.timer = setTimeout(async () => {
    if (!S.playing) return;
    if (P.stopAtEnd && P.i >= P.beats.length - 1) { setPlaying(false); return; }
    const ok = await stepBy(1);
    if (!ok || (P.until >= 0 && S.t >= P.until && P.i >= P.beats.length - 1)) { setPlaying(false); return; }
    schedule();
  }, (b ? b.dur : 300) / rate());
}
function playAllSteps() {           // retrieval: the whole sequence of this frame, from Route to Payload
  if (S.playing && P.stopAtEnd) { setPlaying(false); return; }
  setPlaying(false);
  stopPpr();
  syncBeats(true);
  update();
  setPlaying(true, true);
}


// ------------------------------------------------------------------------------------------- guided tour
// A short story of the paper told with this run: each beat sets the state machine (level, frame, stage, step),
// plays what it shows, then waits for reading time and moves on. The caption box lies over the 3D view (no page
// height). Using any other control holds the tour where it is; Next carries on, Esc or ✕ ends it.
const T = { on: false, i: 0, beats: [], tok: 0, timer: 0, auto: true };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function waitFor(cond, tok, max = 30000) {
  const t0 = performance.now();
  while (T.tok === tok && !cond() && performance.now() - t0 < max) await sleep(120);
}
async function tourSet(o) {         // jump straight to a state (no beat playback)
  setPlaying(false); stopFgal(); stopPpr();
  S.pin = null;
  if (o.level && o.level !== S.level) { S.level = o.level; markSeg($(".sgm-levels"), o.level); }
  if (o.t != null && o.t !== S.t) { S.t = o.t; $(".sgm-scrub").value = o.t; }
  await ensureDet(S.t);
  for (const k of ["stage", "ins", "rstep", "mstep", "it", "detail"]) if (o[k] != null) S[k] = o[k];
  syncBeats();
  update();
}
function tourBeats() {
  const J = R.J.jumps, fps = IDX.fps;
  const leave = J.target_leaves, back = J.target_returns;
  const gap = (R.J.absent || []).find(([a]) => a === leave) || [leave, back - 1];
  let tA = 150;                     // a frame well before the exit at which a frame enters the graph
  while (tA < leave - 1 && !R.frames[tA].ins.length) tA++;
  const tC = Math.round((leave + back) / 20) * 10;   // the middle of the absence
  const clip = (window.MEMOIR_CLIPS || []).find((c) => c.inside === "target_returns");
  const mk = clip && clip.marks && clip.marks[0];
  const B = [];
  const add = (text, run) => B.push({ text, run });
  add(() => `Frame ${tA}: the dancer is in view. FGAL cuts every tracked frame into regions; this one into ${IDX.frames[tA].n} regions.`,
    async (tok) => {
      await tourSet({ level: "pipeline", t: tA, stage: "partition", detail: "detailed" });
      startFgal(tA, reduce ? 0 : 2600 / rate());
      await waitFor(() => !fgal.running && !fgal.loading, tok);
    });
  add(() => { const ins = R.frames[tA].ins; return `When a frame leaves the short FIFO, its regions become graph nodes (SGM), linked by spatial edges and temporal links: frame ${ins[ins.length - 1]} adds ${insCounts(tA).add}.`; },
    async (tok) => {
      await tourSet({ level: "pipeline", t: tA, stage: "insert", ins: "before" });
      await sleep(reduce ? 0 : 1600 / Math.min(2, rate()));
      if (T.tok === tok) await tourSet({ stage: "insert", ins: "after" });
    });
  add(() => `Frame ${leave}: she leaves the view, for about ${Math.round((gap[1] - gap[0] + 1) / fps)} s (frames ${gap[0]}–${gap[1]}).`,
    async (tok) => {
      if (reduce) { await tourSet({ level: "growth", t: leave }); return; }
      await tourSet({ level: "growth", t: Math.max(0, leave - 14) });
      P.until = leave;
      setPlaying(true);
      P.until = leave;
      await waitFor(() => !S.playing, tok);
    });
  add(() => {
    const w = sam3Window(tC).filter((f) => f > 0 && f < tC - 1);
    return w.length ? `Frame ${tC}, still away. SAM 3's own memory (green) holds frame 0, her exit (frames ${spans(w)}) and frame ${tC - 1}.`
      : `Frame ${tC}, still away. SAM 3's own memory (green) holds frame 0 and its most recent frames.`;
  }, async () => { await tourSet({ level: "growth", t: tC }); });
  add(() => {
    const st = stateAt(R, R.kEnd[tC]), fr = new Set();
    let f0 = 1e9;
    for (const i of st.live) { fr.add(R.nFrame[i]); f0 = Math.min(f0, R.nFrame[i]); }
    return `MEMOIR's graph still holds regions of ${fr.size} frames, back to frame ${f0}: views of her from long before she left.`;
  }, async () => { await tourSet({ level: "growth", t: tC }); });
  add(() => {
    const m = mgAt(J.most_deletions), c = m && mgCats(m);
    const tail = c && c.anchorOf.size ? ` At frame ${J.most_deletions}, ${c.anchorOf.size} evicted nodes go into ${Object.keys(m.anchor).length} Anchors (blue).` : "";
    return `BAM keeps the graph within its node and token budgets: it validates, compacts and evicts low-utility nodes.${tail}`;
  }, async () => { await tourSet({ level: "pipeline", t: J.most_deletions, stage: "manage", mstep: "capacity" }); });
  add(() => {
    const rt = det(back).rt, nr = rt && rt.stab ? rt.stab.length : IDX.frames[back].n;
    return `Frame ${back}: she returns. QCGR starts with Route: ${rt ? rt.uns.length : "the"} of ${nr} query regions are unstable (orange) and go to the graph.`;
  }, async () => { await tourSet({ level: "pipeline", t: back, stage: "retrieve", rstep: "route", detail: "detailed" }); });
  add(() => `Seeds: the ${(retData(back).ret.ppr || { seeds: [] }).seeds.length} graph nodes that match them best. Personalized PageRank spreads their relevance over the graph.`,
    async (tok) => {
      await tourSet({ level: "pipeline", t: back, stage: "retrieve", rstep: "seeds" });
      await sleep(reduce ? 0 : 2200 / Math.min(2, rate()));
      if (T.tok !== tok) return;
      await tourSet({ rstep: "ppr", it: 10 });
      startPpr();
      const d = retData(back);
      await waitFor(() => !d || !d.ppr || S.it >= d.ret.ppr.count - 1, tok);
    });
  add(() => { const c = retData(back).ret.cons; return `Extract takes the most relevant nodes; Consolidate keeps one per trajectory segment: ${c.n_emit} regions from ${c.src.length} frames (${c.src[0]}–${c.src[c.src.length - 1]}).`; },
    async (tok) => {
      await tourSet({ level: "pipeline", t: back, stage: "retrieve", rstep: "extract" });
      await sleep(reduce ? 0 : 1800 / Math.min(2, rate()));
      if (T.tok === tok) await tourSet({ rstep: "consolidate" });
    });
  add(() => `The Payload, these regions from before she left, is read by the frozen memory attention next to the native frames (green).`,
    async () => { await tourSet({ level: "pipeline", t: back, stage: "retrieve", rstep: "payload" }); });
  add(() => (mk ? `Result: SAM 3 alone misses her on return (J ${mk.sam3.toFixed(2)} at frame ${Math.round(mk.t * fps)}); with MEMOIR she is found (J ${mk.memoir.toFixed(2)}). No training: SAM 3 stays frozen.`
    : `Result: SAM 3 alone misses her on return; with MEMOIR she is found. No training: SAM 3 stays frozen.`) + ` <a href="#videos">Watch both ↓</a>`,
    async () => { await tourSet({ level: "pipeline", t: back, stage: "retrieve", rstep: "payload" }); });
  return B;
}
function startTour() {
  if (!R) return;
  T.on = true;
  T.beats = tourBeats();
  root.classList.add("sgm-touring");
  $(".sgm-tour").hidden = false;
  $(".sgm-tourbtn").setAttribute("aria-pressed", "true");
  if (viewOK) view.resetView(...fitRange());
  tourGo(0);
}
function stopTour(user) {
  if (!T.on) return;
  T.on = false;
  T.tok++;
  clearTimeout(T.timer);
  setPlaying(false); stopPpr();
  root.classList.remove("sgm-touring", "sgm-tour-held");
  $(".sgm-tour").hidden = true;
  $(".sgm-tourbtn").setAttribute("aria-pressed", "false");
  if (user) $(".sgm-tourbtn").focus({ preventScroll: true });
  if (viewOK) view.renderOnce();
}
function tourHold() {               // another control was used: stay on this beat
  if (!T.on || !T.auto) return;
  T.auto = false;
  clearTimeout(T.timer);
  root.classList.add("sgm-tour-held");
}
async function tourGo(i) {
  if (!T.on) return;
  i = Math.max(0, Math.min(T.beats.length - 1, i));
  T.i = i;
  const tok = ++T.tok;
  T.auto = !reduce;
  clearTimeout(T.timer);
  root.classList.remove("sgm-tour-held");
  const bar = $(".sgm-tourbar");
  bar.style.transition = "none"; bar.style.transform = "scaleX(0)";
  const b = T.beats[i], last = i === T.beats.length - 1;
  $(".sgm-tourcnt").textContent = `${i + 1} / ${T.beats.length}`;
  $(".sgm-tprev").disabled = i === 0;
  $(".sgm-tnext").textContent = last ? "Done" : "Next ›";
  const txt = $(".sgm-tourtxt");
  txt.classList.add("busy");
  const run = b.run(tok);
  // the text needs the beat's data (its frame's details); it appears once the state is set
  await ensureDet(S.t);
  await sleep(0);
  if (T.tok !== tok) return;
  txt.innerHTML = b.text();
  glossify(txt);
  txt.classList.remove("busy");
  await run;
  if (T.tok !== tok || !T.auto || last) return;
  // reading time: as set at the default speed, shorter at higher speeds, longer at lower ones
  const ms = Math.max(2400, Math.min(9000, Math.max(3800, txt.textContent.length * 55)) * 4 / Math.min(8, Math.max(2, rate())));
  void bar.offsetWidth;
  bar.style.transition = `transform ${ms}ms linear`; bar.style.transform = "scaleX(1)";
  T.timer = setTimeout(() => { if (T.tok === tok && T.auto) tourGo(i + 1); }, ms);
}

// ------------------------------------------------------------------------------------------- focus frame
function eff() {                    // which view the current state shows
  if (S.level !== "pipeline") return S.level;
  return { insert: "insert", manage: "management", partition: "qpart", retrieve: "retrieval" }[S.stage];
}
function focusFrame() {
  if (S.pin != null) return S.pin;
  const t = S.t, e = eff();
  if (e === "partition") {
    for (let u = t; u >= 0; u--) { const ins = R.frames[u].ins; if (ins.length) return ins[ins.length - 1]; }
    return t;
  }
  if (e === "insert") { const ins = R.frames[t].ins; return ins.length ? ins[ins.length - 1] : t; }
  if (e === "management") {
    const m = mgAt(t);
    if (m) {
      const cat = mgCats(m);
      const cur = S.mstep;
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
function mgAt(t) {
  const D = det(t);
  const m = D && D.mg ? D.mg[0] : null;
  if (m && !m._buf) m._buf = D.buf;
  return m;
}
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

// ------------------------------------------------------------------------------------------- main update
let pendingUpdate = 0;
function update(instant, keepInfo) {
  if (!R) return;
  const t = S.t;
  const fps = IDX.fps;
  $(".sgm-tlabel").innerHTML = `<span class="w">frame </span><b>${t}</b><span class="of"> / ${IDX.num_frames - 1}</span> <span>· ${fmtS(t, fps)}</span>`;
  $(".sgm-scrub").setAttribute("aria-valuetext", `frame ${t}, ${fmtS(t, fps)}`);
  if (!det(t)) {                  // details of this chunk are on their way
    root.classList.add("sgm-busy");
    const my = ++pendingUpdate;
    ensureDet(t).then(() => { if (my === pendingUpdate && S.t === t) { syncBeats(); update(instant, keepInfo); } }, () => {});
    return;
  }
  root.classList.remove("sgm-busy");
  const ci = chunkOf(t);
  if (t % IDX.chunk >= IDX.chunk - 3 && ci + 1 <= R.J.nchunks - 1) loadDetail(ci + 1).catch(() => {});
  const cap = $(".sgm-caption");
  if (cap._lv !== S.level) { cap._lv = S.level; cap.textContent = LEVELS[S.level].cap; glossify(cap); fitCaption(); }
  root.dataset.level = S.level;
  const vis = (lastVis = computeVisual());
  if (viewOK) {
    view.autoFit(...fitRange());
    view.setState(vis, instant);
    view.setNowLabel(vis.nowLabel || "");
    view.setSam3(sam3Window(t));
  }
  renderCounts(vis);
  renderLegend();
  if (keepInfo && $(".sgm-itlab")) refreshIter(); else renderInfo(vis);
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
  const EA = { spatial: 0.22, similarity: 0.7, temporal: 0.5 };
  const EC = { spatial: LIN.ink, similarity: LIN.indigo, temporal: LIN.orangeD };
  for (const [key, E] of Object.entries(R.edgeSets)) {
    const M = E.a.length, alpha = new Float32Array(M), rgb = new Float32Array(M * 3);
    for (let j = 0; j < M; j++) {
      if (eAlive(E, j, k)) alpha[j] = EA[key];
      rgb.set(EC[key], j * 3);
    }
    edges[key] = { alpha, rgb };
  }
  // planes: only every stride-th frame carries a thumbnail; the others are drawn only when they matter
  const nf = IDX.num_frames, planeAlpha = new Float32Array(nf), outlines = [];
  const stride = IDX.atlas.stride || 1;
  for (let f = 0; f < nf; f++) {
    if (R.insEv[f] <= k && f % stride === 0) { planeAlpha[f] = 0.07; outlines.push([f, HEX.plane, 0.11]); }
  }
  const fr = R.frames[t];
  for (const f of fr.short || []) if (!(R.insEv[f] <= k)) { planeAlpha[f] = 0.4; outlines.push([f, HEX.green, 0.85]); }
  planeAlpha[t] = 0.85;
  outlines.push([t, HEX.orangeD, 1]);
  outlines.push(["anchor", HEX.blue, 0]);
  return { st, k, nodeScale, nodeColor, edges, planeAlpha, outlines, links: [], anchors: [], halos: [], nowFrame: t, nowLabel: "now" };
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
const bold = (v, f, hex) => { v.outlines.push([f, hex, 1], [f, hex, 0.8, 0.975]); };

function computeVisual() {
  const t = S.t;
  const k = R.kEnd[t];
  const e = eff();
  if (e === "growth") { const v = baseVisual(k, t); v.focus = S.pin ?? t; return v; }
  if (e === "partition" || e === "qpart") {
    const v = baseVisual(k, t);
    const f = e === "qpart" ? t : focusFrame();
    const keep = e === "qpart" ? new Set() : new Set(R.byFrameNodes[f]);
    dimAll(v, keep);
    for (const i of keep) v.nodeScale[i] *= 1.35;
    if (keep.size) lightEdges(v, keep, k, 0.8);
    if (f !== t) { v.planeAlpha[f] = 0.8; bold(v, f, HEX.orange); } else bold(v, t, HEX.orangeD);
    v.focus = f;
    return v;
  }
  if (e === "insert") return insertVisual(t);
  if (e === "retrieval") return retrievalVisual(k, t);
  return managementVisual(t);
}

function insertVisual(t) {
  const fr = R.frames[t], ins = fr.ins;
  const k0 = fr.ev ? fr.ev[0] - 1 : R.kEnd[t];
  if (!ins.length) { const v = baseVisual(k0, t); v.focus = S.pin ?? t; return v; }
  const g = ins[ins.length - 1];
  if (S.ins === "before") {
    const v = baseVisual(k0, t);
    v.planeAlpha[g] = 0.7;
    bold(v, g, HEX.green);
    v.focus = S.pin ?? g;
    return v;
  }
  const kI = R.insK[t];
  const v = baseVisual(kI, t);
  const fresh = new Set();
  for (const i of v.st.live) if (R.birth[i] >= fr.ev[0] && R.birth[i] <= kI) fresh.add(i);
  dimAll(v, fresh);
  for (const i of fresh) v.nodeScale[i] *= 1.6;
  for (const [key, E] of Object.entries(R.edgeSets)) {
    const e = v.edges[key];
    for (let j = 0; j < E.a.length; j++) if (E.birth[j] >= fr.ev[0] && E.birth[j] <= kI && eAlive(E, j, kI)) e.alpha[j] = key === "temporal" ? 0.95 : 0.85;
  }
  v.planeAlpha[g] = 0.7;
  bold(v, g, HEX.orange);
  v.focus = S.pin ?? g;
  v.fresh = fresh;
  return v;
}

// ------------------------------------------------------------------------------------------- retrieval
function retData(t) {
  const D = det(t);
  const ret = D && D.ret;
  if (!ret) return null;
  if (ret._d) return ret._d;
  const b = D.buf, d = { ret };
  if (ret.cand) {
    d.cand = { ids: tv(b, ret.cand.ids), sc: tv(b, ret.cand.sc), br: tv(b, ret.cand.br) };
    d.candIdx = new Map(Array.from(d.cand.ids, (n, j) => [n, j]));
  }
  if (ret.ppr) {
    const p = ret.ppr;
    d.ppr = { final: tv(b, p.final), itIdx: tv(b, p.it_idx), itVal: tv(b, p.it_val), sel: tv(b, p.sel), selsc: tv(b, p.selsc) };
    d.seedSet = new Set(p.seeds);
    d.selIdx = new Map(Array.from(d.ppr.sel, (n, j) => [n, j]));
  }
  if (ret.cons) d.owner = tv(b, ret.cons.owner);
  ret._d = d;
  return d;
}
function pprValues(t, it) {      // Map node -> relevance at iteration `it` (top-k for intermediate iterates, all for the last)
  const d = retData(t), p = d.ret.ppr, st = stateAt(R, R.kEnd[t]);
  if (d._pv && d._pv.it === it) return d._pv;
  const m = new Map();
  let out;
  if (it >= p.count - 1) {
    for (let j = 0; j < d.ppr.final.length; j++) { const v = deLog(d.ppr.final[j], p.fmax); if (v > 0) m.set(st.live[j], v); }
    out = { m, vmax: p.fmax, full: true, it };
  } else {
    const k = p.k, vmax = p.it_max[it];
    for (let j = 0; j < k; j++) {
      const v = deLog(d.ppr.itVal[it * k + j], vmax);
      if (v > 0) m.set(st.live[d.ppr.itIdx[it * k + j]], v);
    }
    out = { m, vmax, full: false, it };
  }
  d._pv = out;
  return out;
}
const logNorm = (v, vmax, dec = 3) => Math.max(0, Math.min(1, (Math.log10(v / vmax) + dec) / dec));

function nativeFrames(d) {           // frames of the native recency memory in the payload
  const out = [];
  for (const row of (d && d.ret.pay ? d.ret.pay.rows : [])) if (row.role === "cond" || row.role === "middle" || row.role === "short") for (const f of row.frames) out.push([f, row.role]);
  return out;
}
function anchorGrid(n) {             // n Anchor diamonds laid out on the Anchor bank (positions are not recorded)
  const ar = IDX.hw[1] / IDX.hw[0];
  const nx = Math.max(1, Math.ceil(Math.sqrt(n * ar))), ny = Math.max(1, Math.ceil(n / nx));
  const out = [];
  for (let i = 0; i < n; i++) out.push([0.1 + 0.8 * ((i % nx) + 0.5) / nx, 0.1 + 0.8 * (Math.floor(i / nx) + 0.5) / ny, 0.055]);
  return out;
}

function retrievalVisual(k, t) {
  const v = baseVisual(k, t);
  const d = retData(t);
  v.focus = S.pin ?? t;
  const si = RORDER.indexOf(S.rstep);
  if (!d || !d.ppr) {
    dimAll(v);
    if (si === 5 && d) payloadMarks(v, d, k);
    return v;
  }
  const p = d.ret.ppr;
  const R2 = (i) => nodeR(R, i, v.st.ntok[i]);
  if (si === 0) { dimAll(v); return v; }
  if (si >= 1) v.halos = p.seeds.map((i) => [i, HEX.indigo, si === 1 ? 1.25 : 2.2]);
  if (si === 1) {
    const keep = new Set(d.cand.ids);
    dimAll(v, keep);
    const n = d.cand.ids.length, hi = d.cand.sc[0], lo = d.cand.sc[n - 1];
    for (let j = 0; j < n; j++) {
      const i = d.cand.ids[j], x = (d.cand.sc[j] - lo) / Math.max(1e-6, hi - lo);
      v.nodeColor.set(rampLin(0.15 + 0.8 * x), i * 3);
      v.nodeScale[i] = R2(i) * (0.9 + 0.7 * x);
    }
    for (const i of p.seeds) { v.nodeColor.set(LIN.indigo, i * 3); v.nodeScale[i] = R2(i) * 2.2; }
    return v;
  }
  if (si === 2) {
    const { m, vmax } = pprValues(t, S.it);
    // highlight nodes within ~2 decades of the maximum; the long tail of tiny relevance stays grey
    const keep = new Set();
    for (const [i, val] of m) if (logNorm(val, vmax) > 0.3) keep.add(i);
    for (const i of p.seeds) keep.add(i);
    dimAll(v, keep);
    for (const i of keep) {
      const x = m.has(i) ? logNorm(m.get(i), vmax) : 0.3;
      v.nodeColor.set(rampLin(x), i * 3);
      v.nodeScale[i] = R2(i) * (0.8 + 1.9 * x);
    }
    lightEdges(v, keep, k, 0.35);
    return v;
  }
  const sel = Array.from(d.ppr.sel);
  const own = d.owner;
  // faint PPR glow of relevant nodes that were not extracted (the earlier step stays visible)
  const glow = new Set();
  if (si <= 4) {
    const { m, vmax } = pprValues(t, p.count - 1);
    for (const [i, val] of m) if (logNorm(val, vmax) > 0.45 && !d.selIdx.has(i)) glow.add(i);
  }
  const keep = new Set([...sel, ...glow, ...p.seeds]);
  dimAll(v, keep);
  for (const i of glow) { v.nodeColor.set(LIN.orangeL, i * 3); v.nodeScale[i] = R2(i) * 0.75; }
  for (const i of p.seeds) if (!d.selIdx.has(i)) { v.nodeColor.set(LIN.dim, i * 3); v.nodeScale[i] = R2(i) * 0.8; }
  if (si === 3) {
    sel.forEach((i, j) => {
      const x = logNorm((d.ppr.selsc[j] / 65535) * p.fmax, p.fmax);
      const ex = own && own[j] === -1;
      v.nodeColor.set(ex ? LIN.green : LIN.orange, i * 3);
      v.nodeScale[i] = R2(i) * (ex ? 1.1 : 1.3 + 1.0 * x);
    });
    lightEdges(v, new Set(sel), k, 0.4);
    return v;
  }
  // consolidate / payload
  sel.forEach((i, j) => {
    const o = own ? own[j] : i;
    if (o === -1) { v.nodeColor.set(LIN.green, i * 3); v.nodeScale[i] = R2(i) * 1.1; }
    else if (o === i) { v.nodeColor.set(LIN.orange, i * 3); v.nodeScale[i] = R2(i) * 2.0; }
    else if (si === 4 && o >= 0) {
      v.nodeColor.set(LIN.orangeL, i * 3);
      v.nodeScale[i] = R2(i) * 1.15;
      v.links.push([i, o, HEX.orangeD, 0.6]);
    } else { v.nodeColor.set(LIN.dim, i * 3); v.nodeScale[i] = R2(i) * 0.7; }
  });
  if (si === 5) payloadMarks(v, d, k);
  return v;
}
function payloadMarks(v, d, k) {
  for (const [f, role] of nativeFrames(d)) {
    v.planeAlpha[f] = Math.max(v.planeAlpha[f], role === "short" ? 0.6 : 0.5);
    bold(v, f, role === "cond" ? HEX.greenD : HEX.green);
    for (const i of R.byFrameNodes[f]) if (alive(R, i, k)) { v.nodeColor.set(LIN.green, i * 3); v.nodeScale[i] = nodeR(R, i, v.st.ntok[i]) * 1.2; }
  }
  const arow = d.ret.pay && d.ret.pay.rows.find((r) => r.role === "anchor");
  if (arow) {
    v.anchors = anchorGrid(arow.rows);
    v.anchorToks = arow.toks || [];
    v.outlines.push(["anchor", HEX.blue, 0.9]);
  }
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
  const vals = tv(m._buf, m.util.val), st = stateAt(R, m.e - 1), mp = new Map();
  st.live.forEach((i, j) => mp.set(i, (vals[j] / 65535) * m.util.max));
  return (m._util = mp);
}
function managementVisual(t) {
  const m = mgAt(t);
  if (!m) { const v = baseVisual(R.kEnd[t], t); v.focus = S.pin ?? t; return v; }
  const si = MORDER.indexOf(S.mstep);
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
      const pos = new Map(list.map(([a], idx) => [a, idx]));
      for (const [n, a] of cat.anchorOf) {
        const ai = pos.get(a);
        if (ai != null) v.links.push([n, { a: ai }, HEX.blue, 0.35]);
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
  const cnt = (E) => { let c = 0; for (let j = 0; j < E.a.length; j++) if (eAlive(E, j, k)) c++; return c; };
  const sp = cnt(R.edgeSets.spatial), tp = cnt(R.edgeSets.temporal), si = cnt(R.edgeSets.similarity);
  let frames = 0;
  for (let f = 0; f < IDX.num_frames; f++) if (R.insEv[f] <= k) {
    for (const i of R.byFrameNodes[f]) if (alive(R, i, k)) { frames++; break; }
  }
  const anchors = R.frames[S.t].st.anchors;
  const html =
    `<span><b>${fmt(st.live.length)}</b> nodes <small>${fmt(st.nfg)} fg · ${fmt(st.live.length - st.nfg)} bg</small></span>` +
    `<span><b>${fmt(sp)}</b> spatial edges</span>` +
    `<span><b>${fmt(tp)}</b> temporal links</span>` +
    (si ? `<span><b>${fmt(si)}</b> similarity edges</span>` : "") +
    `<span title="native tokens held by the live graph nodes"><b>${fmt(st.tok)}</b> node tokens</span>` +
    `<span><b>${fmt(frames)}</b> frames in graph</span>` +
    (anchors != null ? `<span><b>${fmt(anchors)}</b> Anchors</span>` : "");
  const el = $(".sgm-counts");
  if (el._h !== html) { el.innerHTML = html; el._h = html; }
}

function legendItems() {
  const base = [["dot", HEX.orange, "foreground node"], ["dot", HEX.slate, "background node"]];
  const e = eff();
  if (e === "retrieval") {
    const s = S.rstep;
    if (s === "seeds") return [["ramp", 0, "direct relevance"], ["ring", HEX.indigo, "seed"]];
    if (s === "ppr") return [["ramp", 0, "PPR relevance (log)"], ["ring", HEX.indigo, "seed"]];
    if (s === "extract") return [["dot", HEX.orange, "extracted by PPR"], ["dot", HEX.green, "native memory (no PPR)"], ["dot", HEX.orangeL, "relevant, not extracted"], ["ring", HEX.indigo, "seed"]];
    if (s === "consolidate") return [["dot", HEX.orange, "representative"], ["dot", HEX.orangeL, "covered"], ["line", HEX.orangeD, "coverage"], ["dot", HEX.green, "native memory"], ["ring", HEX.indigo, "seed"]];
    if (s === "payload") return [["dot", HEX.orange, "Graph-LT, via PPR"], ["box", HEX.green, "native: Cond · Middle · Short"], ["diamond", HEX.blue, "Anchor"], ["ring", HEX.indigo, "seed"]];
    return [["dot", HEX.dim, "graph node"], ["box", HEX.orangeD, "query frame"]];
  }
  if (e === "management") {
    const s = S.mstep;
    const out = s === "after" ? base.slice() : [["ramp", 0, "utility"]];
    if (["orphan", "redundancy", "capacity"].includes(s)) out.push(["dot", HEX.red, "removed at this step"]);
    if (s === "capacity") out.push(["diamond", HEX.blue, "Anchor"]);
    if (s === "downsample") out.push(["dot", HEX.indigo, "downsampled"]);
    if (s === "after") out.push(["line", HEX.indigo, "edge added by repair"]);
    return out;
  }
  if (e === "insert") return S.ins === "before" ? [...base, ["box", HEX.green, "frame leaving the Short FIFO"]]
    : [...base, ["box", HEX.orange, "inserted frame (new nodes enlarged)"]];
  if (e === "partition") return [...base, ["box", HEX.orange, "partitioned frame"]];
  if (e === "qpart") return [["dot", HEX.dim, "graph node"], ["box", HEX.orangeD, "frame t, partitioned"]];
  return [...base, ["box", HEX.orangeD, "current frame"], ["box", HEX.green, "Short FIFO (not yet in graph)"]];
}
function renderLegend() {
  const it = legendItems().map(([kind, hex, txt]) => {
    const sw = kind === "ramp"
      ? `<i class="ramp" style="background:linear-gradient(90deg,${RAMP.map(css).join(",")})"></i>`
      : `<i class="${kind}" style="--c:${css(hex)}"></i>`;
    return `<span>${sw}${txt}</span>`;
  }).join("");
  const layer = (key, cls, txt, n) =>
    `<button type="button" data-layer="${key}" aria-pressed="${$(`.sgm-legend [data-layer="${key}"]`)?.getAttribute("aria-pressed") ?? "true"}"><i class="${cls}"></i>${txt}${n === 0 ? " <small>(none in this video)</small>" : ""}</button>`;
  const html = `<div class="items">${it}</div><div class="layers" role="group" aria-label="Layers">` +
    layer("spatial", "l-solid", "spatial", 1) + layer("temporal", "l-dash", "temporal", 1) +
    layer("similarity", "l-dot", "similarity", R.edgeSets.similarity.a.length) +
    (S3 ? layer("sam3", "l-s3", `SAM 3 reads now <small>(from its output masks)</small>`, 1) : "") + "</div>";
  const el = $(".sgm-legend");
  if (el._h !== html) { el.innerHTML = html; el._h = html; }
}

function stepSeg(steps, cur, cls, disabled) {
  return `<div class="seg sgm-steps ${cls}" role="group" aria-label="Step">` + steps.map(([k, name], i) =>
    `<button type="button" data-k="${k}" class="${k === cur ? "on" : ""}" aria-pressed="${k === cur}" ${disabled && disabled(k) ? "disabled" : ""}><span class="n">${i + 1}</span>${name}</button>`).join("") + "</div>";
}
const kv = (a) => `<p class="sgm-kv">${a.filter(Boolean).map((x) => `<span>${x}</span>`).join("")}</p>`;

function renderInfo(v) {
  const box = $(".sgm-info"), ctl = $(".sgm-ctl");
  const t = S.t;
  const lv = S.level;
  // the side panel: the stepper of the current level (.sgm-ctl, never scrolls away) and its text (.sgm-info)
  let c = "", h = "";
  if (lv === "pipeline") { c = pipelineCtl(); h = pipelineInfo(v); }
  else if (lv === "growth") h = insertText(t) + `<p class="note">Frame <b>${t}</b> is being tracked. A frame enters the graph only when it leaves the Short FIFO, so graph frames lag the tracked frame. Hover a node for its region; click a plane or node to show that frame in the frame panel.</p>` + sam3Note(t);
  else if (lv === "partition") h = partitionInfo(v.focus, true);
  else if (lv === "retrieval") { c = retrievalCtl(t, false); h = retrievalInfo(t, false); }
  else { c = managementCtl(t, false); h = managementInfo(t, false); }
  const fa = document.activeElement, refocus = fa && fa.tagName === "BUTTON" && fa.dataset.k && ctl.contains(fa) ? [fa.parentElement.className, fa.dataset.k] : null;
  if (ctl._h !== c) { ctl.innerHTML = c; ctl._h = c; }
  ctl.hidden = !c;
  if (refocus) { const g = [...ctl.querySelectorAll("button")].find((b) => b.parentElement.className === refocus[0] && b.dataset.k === refocus[1]); if (g) g.focus(); }
  box.innerHTML = h;
  glossify(box);
  const pa = $(".sgm-playall", ctl);
  if (pa) pa.classList.toggle("playing", S.playing && P.stopAtEnd);
  if (lv === "partition" && !S.playing) ensureFgal(v.focus);
  if (eff() === "qpart" && fgal.f !== S.t) startFgal(S.t, 0);
  if (eff() === "management") drawUtil(v);
  refreshIter();
}
function sam3Note(t) {
  const w = sam3Window(t);
  if (!w.length) return "";
  return `<p class="note sgm-s3note"><i aria-hidden="true"></i>SAM 3 alone reads frame${w.length > 1 ? "s" : ""} <b>${spans(w)}</b> now: frame 0 and its ${w.length - 1} most recent memory frame${w.length === 2 ? "" : "s"} (green planes; estimated from its output masks).</p>`;
}
function insCounts(t) {            // nodes added by the insert and removed by the management of tracking frame t
  const ev = R.frames[t].ev;
  let add = 0, rem = 0;
  if (ev) for (let i = 0; i < R.N; i++) { if (R.birth[i] >= ev[0] && R.birth[i] < ev[1]) add++; if (R.death[i] >= ev[0] && R.death[i] < ev[1]) rem++; }
  return { add, rem };
}
function insertText(t) {
  const ins = R.frames[t].ins, { add, rem } = insCounts(t);
  return `<p class="sgm-now">${ins.length
    ? `Frame <b>${ins.join(", ")}</b> leaves the Short FIFO and enters the graph: <b>+${add}</b> nodes${rem ? `, <b>−${rem}</b> removed by management` : ""}.`
    : t === 0 ? "Frame 0 is the conditioning frame. It enters the graph once the first prediction arrives." : "No frame enters the graph at this step."}</p>`;
}
function partitionInfo(f, replay) {
  const P0 = IDX.frames[f];
  let h = `<div class="sgm-fgal">${replay ? `<button type="button" class="btn small ghost sgm-replay">Replay merges</button>` : ""}
      <div class="sgm-prog" aria-hidden="true"><i></i></div><span class="sgm-phase"></span></div>`;
  const nodesF = R.byFrameNodes[f];
  const nfg = nodesF.filter((i) => R.fg0[i]).length;
  h += `<p class="note">Frame <b>${f}</b>: ${fmt(P0.m)} merges turn 5,184 cells into <b>${P0.n}</b> regions (FGAL threshold ${P0.thr}, minimum region ${P0.min} cells). ` +
    (R.insT[f] >= 0 ? `They became <b>${nodesF.length}</b> nodes (${nfg} foreground) when the frame entered the graph at tracking frame ${R.insT[f]}.` : "This frame never entered the graph.") + "</p>";
  return h;
}
function routeKV(t) {
  const rt = det(t).rt;
  if (!rt) return "";
  const cs = { warmup: "warm-up", mixed: "mixed", all_unstable: "all unstable", all_stable: "all stable" }[rt.case] || rt.case;
  const nu = (rt.uns || []).length, nr = rt.stab ? rt.stab.length : IDX.frames[t].n;
  let h = kv([`routing <b>${cs}</b>`, `<b>${nu}</b> of ${nr} regions unstable`]);
  if (rt.case === "warmup") h += `<p class="note">Warm-up: fewer than ${rt.hist} history frames, so no stability check yet; every region is routed.</p>`;
  return h;
}
function retrievalCtl(t, compact) {
  const d = retData(t);
  const off = !d || !d.ppr;
  return `<div class="sgm-rhead">` + stepSeg(RSTEPS, S.rstep, "r", (k) => off && k !== "route" && !(k === "payload" && d && d.ret.pay)) +
    (compact || off ? "" : `<button type="button" class="btn small ghost sgm-playall" title="Play Route → Payload for this frame"><span class="pl">▶ Play all steps</span><span class="pa">❚❚ Pause</span></button>`) + `</div>`;
}
function retrievalInfo(t, compact) {
  const d = retData(t);
  const off = !d || !d.ppr;
  let h = `<p class="note sgm-steptext">${RSTEPS.find((s) => s[0] === S.rstep)[2]}</p>`;
  if (S.rstep === "route" || !compact) h += routeKV(t);
  if (off) h += `<p class="note">${det(t).ret ? "Graph-LT retrieval is not active at this frame (the graph is still empty or too young)." : "No retrieval at this frame."}</p>`;
  else h += retrievalDetail(d, t, compact);
  return h;
}
function managementCtl(t, compact) {
  const m = mgAt(t);
  if (!m) return "";
  const fired = new Set(mFired(t));
  return stepSeg(MSTEPS, S.mstep, "m", compact ? (k) => k !== "after" && k !== "before" && !fired.has(k) : null);
}
function managementInfo(t, compact) {
  const m = mgAt(t);
  if (!m) return `<p class="note">No frame enters the graph at tracking frame ${t}, so there is no management step.</p>`;
  const cat = mgCats(m);
  let h = `<p class="note sgm-steptext">${MSTEPS.find((s) => s[0] === S.mstep)[2]}</p>`;
  h += mgDetail(m, cat);
  return h;
}
function pipelineCtl() {
  const t = S.t, cur = S.stage;
  const has = { insert: true, manage: !!mFired(t), partition: true, retrieve: !!det(t).ret };
  const order = STAGES.map((s) => s[0]);
  let h = `<div class="sgm-phead"><div class="sgm-stages" role="group" aria-label="Stage">` + STAGES.map(([k, name], i) =>
    `<button type="button" data-k="${k}" class="${k === cur ? "on" : order.indexOf(k) < order.indexOf(cur) ? "done" : ""}" aria-pressed="${k === cur}" ${has[k] && P.beats.some((b) => b.set && b.set.stage === k) ? "" : "disabled"}><span class="n">${i + 1}</span>${name}</button>`).join("") +
    `</div><div class="seg sgm-detail" role="group" aria-label="Detail">` + [["brief", "Brief"], ["detailed", "Detailed"]].map(([k, n]) =>
    `<button type="button" data-k="${k}" class="${k === S.detail ? "on" : ""}" aria-pressed="${k === S.detail}">${n}</button>`).join("") + `</div></div>`;
  if (cur === "manage") h += managementCtl(t, true);
  else if (cur === "retrieve") h += retrievalCtl(t, true);
  return h;
}
function pipelineInfo(v) {
  const t = S.t, cur = S.stage;
  let h = "";
  if (cur === "insert") {
    h += insertText(t);
    const ins = R.frames[t].ins;
    if (ins.length) h += `<p class="note">${S.ins === "before" ? `Frame ${ins[ins.length - 1]} (green) is the oldest frame in the Short FIFO. Before frame ${t} is tracked it leaves the FIFO; its FGAL regions become graph nodes.`
      : `New nodes (enlarged) get spatial edges to their neighbours and temporal links to the matching regions of earlier frames.`}</p>`;
  } else if (cur === "manage") {
    const f = mFired(t) || [];
    h += f.length ? `<p class="sgm-now">BAM acts at this step: ${f.map((k) => MSTEPS.find((s) => s[0] === k)[1].toLowerCase()).join(", ")}.</p>`
      : `<p class="sgm-now">The graph is within its budgets: nothing to remove at this step.</p>`;
    h += managementInfo(t, true);
  } else if (cur === "partition") {
    h += `<p class="sgm-now">FGAL partitions frame <b>${t}</b> into <b>${IDX.frames[t].n}</b> regions.</p>`;
    h += `<div class="sgm-fgal"><div class="sgm-prog" aria-hidden="true"><i></i></div><span class="sgm-phase"></span></div>`;
    h += `<p class="note">The query regions route this frame's retrieval; the same partition is reused when frame ${t} is admitted to the graph${R.insT[t] >= 0 ? ` (at tracking frame ${R.insT[t]})` : ""}.</p>`;
  } else {
    h += retrievalInfo(t, true);
    if (S.rstep === "payload" || S.rstep === "route") h += sam3Note(t);
  }
  return h;
}
function retrievalDetail(d, t, compact) {
  const p = d.ret.ppr, st = stateAt(R, R.kEnd[t]);
  const s = S.rstep;
  let h = "";
  if (s === "seeds") {
    h += kv([`<b>${fmt(d.ret.cand.n)}</b> nodes scored`, `top <b>10</b> are seeds`]);
    if (!compact) {
      const rows = p.seeds.map((n, j) => {
        const ci = d.candIdx.has(n) ? d.candIdx.get(n) : -1;
        return `<tr><td>${j + 1}</td><td>${n}</td><td>${R.nFrame[n]}</td><td>${ci >= 0 ? d.cand.sc[ci].toFixed(3) : "–"}</td><td>${ci >= 0 ? d.cand.br[ci] : "–"}</td></tr>`;
      }).join("");
      h += `<div class="sgm-tablewrap"><table class="sgm-table"><thead><tr><th>#</th><th>node</th><th>frame</th><th>Avg-MaxSim</th><th>best query region</th></tr></thead><tbody>${rows}</tbody></table></div>`;
    }
  } else if (s === "ppr") {
    if (!compact) h += `<div class="sgm-iterbar"><button type="button" class="icon sgm-iplay" aria-label="Play the iterations"><svg viewBox="0 0 24 24"><path d="M8 5.5v13l10.5-6.5z" fill="currentColor"/></svg></button>
      <label><span class="sgm-itlab"></span><input type="range" class="sgm-iter" min="0" max="${p.count - 1}" step="1" value="${Math.min(S.it, p.count - 1)}" aria-label="PPR iteration"></label></div>`;
    else h += `<p class="sgm-kv"><span class="sgm-itlab"></span></p>`;
    h += `<p class="sgm-kv sgm-itkv"></p>`;
  } else if (s === "extract") {
    const sel = Array.from(d.ppr.sel);
    let ex = 0;
    sel.forEach((i, j) => { if (d.owner && d.owner[j] === -1) ex++; });
    h += kv([`<b>${sel.length - ex}</b> nodes extracted`, `budget <b>${p.nb}</b> nodes / <b>${fmt(p.tb)}</b> tokens`, `<b>${ex}</b> excluded (native frames)`]);
  } else if (s === "consolidate") {
    const c = d.ret.cons;
    h += kv([`τ<sub>con</sub> = <b>${c.thr}</b>`, `<b>${c.n_emit}</b> representatives kept`, `from <b>${c.src.length}</b> source frames`, `<b>${fmt(c.fg)}</b> fg + <b>${fmt(c.bg)}</b> bg tokens`]);
  } else if (s === "payload") {
    h += payloadBar(d.ret.pay, compact);
    if (!compact) h += sam3Note(t);
  } else if (s === "route" && !compact) {
    h += `<p class="note">Right: query frame ${t}. Unstable regions (orange) are routed to the graph; stable regions (green) read only the native memory. Hover a region for its stability.</p>`;
  }
  return h;
}
const PAYCOL = { cond: HEX.greenD, middle: HEX.green, short: HEX.greenL, graph_lt: HEX.orange, anchor: HEX.blue };
function payloadBar(pay, compact) {
  if (!pay) return "";
  const name = { cond: "Cond", middle: "Middle", short: "Short", graph_lt: "Graph-LT", anchor: "Anchor" };
  const rows = pay.rows.slice();
  const ptr = (pay.ptr || []).reduce((a, b) => a + b, 0);
  const total = rows.reduce((a, r) => a + r.ntok, 0) + ptr;
  const seg = rows.map((r) => `<i style="flex:${r.ntok};background:${css(PAYCOL[r.role])}" title="${name[r.role]}: ${fmt(r.ntok)} tokens"></i>`).join("") +
    (ptr ? `<i style="flex:${Math.max(ptr, total * 0.004)};background:#4a4f57" title="object pointers: ${ptr}"></i>` : "");
  const src = (r) => (r.role === "graph_lt" || r.role === "anchor" ? "" : " · native");
  const list = rows.map((r) => {
    const fr = r.role === "graph_lt" ? `via PPR: ${r.nodes ? r.nodes.length : 0} regions from ${r.frames.length} frames`
      : r.role === "anchor" ? `${r.rows} Anchor summaries` : `frame${r.frames.length > 1 ? "s" : ""} ${r.frames.join(", ")}${src(r)}`;
    return `<li><i style="background:${css(PAYCOL[r.role])}"></i><b>${name[r.role]}</b><span>${fr}</span><em>${fmt(r.ntok)}</em></li>`;
  }).join("") + (ptr && !compact ? `<li><i style="background:#4a4f57"></i><b>Pointers</b><span>object pointers (cond / native / graph)</span><em>${ptr}</em></li>` : "");
  return `<div class="sgm-paybar" role="img" aria-label="Memory payload, ${fmt(total)} keys">${seg}</div><ul class="sgm-paylist">${list}</ul>` +
    (compact ? "" : `<p class="note">${fmt(pay.keys)} memory keys in total, in the tracker's order [Cond][Middle][Short][Graph-LT][Anchor][pointers]. Green rows are the native recency memory; only Graph-LT goes through PPR.</p>`);
}

function mgDetail(m, cat) {
  let h = "";
  const c = m.cap || {};
  const s = S.mstep;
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
  if (!cv || !v.mg || !v.mg.cap) return;
  const m = v.mg, units = m.cap.units, rem = new Set(m.cap.removed);
  const w = cv.clientWidth || 300, hgt = 70, dpr = Math.min(2, devicePixelRatio || 1);
  cv.width = w * dpr; cv.height = hgt * dpr;
  const g = ctx2d(cv);
  g.scale(dpr, dpr);
  let mx = 1e-9;
  for (const u of units) mx = Math.max(mx, u[0]);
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
  const it = Math.min(S.it, p.count - 1);
  lab.innerHTML = `iteration <b>${it}</b> / ${p.count - 1}`;
  const sl = $(".sgm-iter");
  if (sl && +sl.value !== it) sl.value = it;
  if (sl) sl.setAttribute("aria-valuetext", `iteration ${it} of ${p.count - 1}`);
  const { m } = pprValues(S.t, it);
  const kvEl = $(".sgm-itkv");
  if (kvEl) kvEl.innerHTML = `<span>α = <b>${p.alpha}</b></span><span><b>${fmt(st.live.length)}</b> nodes in the graph</span>` +
    `<span><b>${fmt(m.size)}</b> ${it === p.count - 1 ? "with relevance &gt; 0" : "shown (top 64 of this iterate)"}</span>`;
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
    syncBeats();
    update(false, true);
    if (S.it >= d.ret.ppr.count - 1) return;
    pprTimer = setTimeout(() => { S.it++; tick(); }, 420 / rate());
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
  im.src = vurl(IMG + `f${pad3(f)}.jpg`);
  imgCache.set(f, im);
  if (imgCache.size > 40) imgCache.delete(imgCache.keys().next().value);
  return im;
}
function prefetch(f) { if (f >= 0 && f < IDX.num_frames) frameImg(f); }
let focusNow = -1;
const PAL = [0xe0a46c, 0x8fb3d9, 0xa8c98f, 0xd49fb8, 0xc9b27a, 0x93c4bd, 0xb6a3d9, 0xe7c08a, 0x9fb0a0, 0xd9a28f, 0x84a9c9, 0xc4c780];

// 2D contexts are rasterised on the CPU: the region outlines are thousands of tiny segments, which a GPU-backed
// canvas (sharing the GPU with the 3D view) handles far worse
const ctx2d = (cv) => cv.getContext("2d", { willReadFrequently: true });
function cvSetup() {
  const cv = $(".sgm-canvas"), box = $(".sgm-frame");
  const ar = IDX.hw[0] / IDX.hw[1];                  // height / width
  let maxH = innerWidth <= 640 ? 300 : 320;
  if (innerWidth > 980) {          // desktop: the side panel has the fixed height of the 3D view; leave room for the
    const sideH = $(".sgm-side").clientHeight;       // frame header, the stepper (up to three rows) and some text
    if (sideH) maxH = Math.max(150, Math.min(320, sideH - 26 - 104 - 118 - 24));
  }
  let w = box.clientWidth, h = Math.round(w * ar);
  if (h > maxH) { h = maxH; w = Math.round(h / ar); }
  const dpr = Math.min(2, devicePixelRatio || 1);
  if (cv.width !== Math.round(w * dpr) || cv.height !== Math.round(h * dpr)) {
    cv.width = Math.round(w * dpr); cv.height = Math.round(h * dpr);
    cv.style.width = w + "px";
    cv.style.height = h + "px";
  }
  const g = ctx2d(cv);
  g.setTransform(dpr, 0, 0, dpr, 0, 0);
  return { g, w, h };
}
function drawBase(g, w, h, f, fade) {
  const im = frameImg(f);
  if (im.complete && im.naturalWidth) g.drawImage(im, 0, 0, w, h);
  else {
    const A = IDX.atlas, st = A.stride || 1, ti = Math.round(f / st);
    if (!atlasImg) { atlasImg = new Image(); atlasImg.src = vurl(IMG + "atlas.jpg"); atlasImg.onload = () => draw2d(); }
    if (atlasImg.complete && atlasImg.naturalWidth && ti < A.tiles) g.drawImage(atlasImg, (ti % A.cols) * A.tw, Math.floor(ti / A.cols) * A.th, A.tw, A.th, 0, 0, w, h);
    else { g.fillStyle = "#e9e4dc"; g.fillRect(0, 0, w, h); }
  }
  if (fade) { g.fillStyle = `rgba(250,248,244,${fade})`; g.fillRect(0, 0, w, h); }
}
const off72 = document.createElement("canvas");
off72.width = off72.height = 72;
function drawCells(g, w, h, colorOf) {   // colorOf(cell) -> [r,g,b,a] or null
  const x = ctx2d(off72), id = x.createImageData(72, 72);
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
const maskCv = document.createElement("canvas");
function drawMask(g, w, h, t) {
  const D = det(t);
  if (!D || !D.mask) return;
  const [mw, mh] = R.J.mask_wh;
  if (maskCv._t !== t) {
    const runs = tv(D.buf, D.mask);
    maskCv.width = mw; maskCv.height = mh;
    const cx = ctx2d(maskCv), id = cx.createImageData(mw, mh);
    let p = 0;
    for (let j = 0; j < runs.length; j++) {
      if (j % 2 === 1) for (let q = p; q < p + runs[j]; q++) id.data.set([224, 123, 57, 235], q * 4);
      p += runs[j];
    }
    cx.putImageData(id, 0, 0);
    maskCv._t = t;
  }
  g.drawImage(maskCv, 0, 0, w, h);
  const [x0, y0, x1, y1] = D.mbox, sx = w / IDX.hw[1], sy = h / IDX.hw[0];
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
  const html = `Frame <b>${f}</b> <span>· ${fmtS(f, fps)} · ${role}</span>${extra ? ` <em>${extra}</em>` : ""}`;
  const el = $(".sgm-fhead .ttl");
  if (el._h !== html) { el.innerHTML = html; el._h = html; }
  $(".sgm-unpin").hidden = S.pin == null;
  const tab = $("#sgm-tab-frame"), tl = `Frame <b>${f}</b>${S.pin != null ? " <i>pinned</i>" : ""}`;
  if (tab._h !== tl) { tab.innerHTML = tl; tab._h = tl; }
}
function headerOnly() {           // the frame tab label still follows the frame shown
  const e = eff();
  const f = (e === "partition" || e === "qpart" || e === "retrieval") && S.pin == null ? (e === "partition" ? focusFrame() : S.t) : curFocus();
  focusNow = f;
  header(f, "");
  syncFocusPlane(f);
}
function syncFocusPlane(f) {
  if (!viewOK || !view) return;
  const im = imgCache.get(f);
  view.setFocusImage(f, im && im.complete && im.naturalWidth ? im : null);
}

function draw2d() {
  if (!R || !IDX || !det(S.t)) return;
  if ($(".sgm-frame").offsetParent === null) { draw2d.key = ""; headerOnly(); return; }   // phones: frame tab not shown
  const t = S.t, e = eff();
  const { g, w, h } = cvSetup();
  const key0 = draw2d.key;
  draw2d.key = "";
  const k = R.kEnd[t];
  let f;
  if ((e === "partition" || e === "qpart") && S.pin == null) {
    f = e === "qpart" ? t : focusFrame();
    focusNow = f;
    header(f, e === "qpart" ? "FGAL partition of the query frame" : "FGAL region partition");
    if (fgal.f === f && fgal.parent) drawFgal(g, w, h, e === "partition");
    else drawBase(g, w, h, f, 0);
    prefetch(f + 1);
    syncFocusPlane(f);
    return;
  }
  if (e === "retrieval" && S.pin == null) {
    f = t; focusNow = f;
    const im = frameImg(f), lab0 = labCache.get(t);
    const key = `r${t}:${S.rstep === "seeds"}:${!!lab0}:${im.complete && im.naturalWidth > 0}:${w}x${h}`;
    if (key0 === key) { draw2d.key = key; syncFocusPlane(f); return; }   // unchanged (e.g. while the PPR iterations play)
    draw2d.key = key;
    drawBase(g, w, h, f, 0.15);
    const D = det(t), rt = D.rt, lab = labels(t);
    if (lab) {
      const unstable = new Set(rt ? rt.uns : []);
      const d = retData(t);
      const seedRegions = new Map();
      if (d && d.cand && S.rstep === "seeds") {
        d.ret.ppr.seeds.forEach((n, j) => {
          const ci = d.candIdx.get(n);
          if (ci != null) { const r0 = d.cand.br[ci]; if (!seedRegions.has(r0)) seedRegions.set(r0, []); seedRegions.get(r0).push(j + 1); }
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
    }
    drawMask(g, w, h, t);
    header(f, rt ? "query frame · routing" : "query frame");
    prefetch(t + 1);
    syncFocusPlane(f);
    return;
  }
  f = curFocus();
  focusNow = f;
  const v = lastVis;
  const kk = v ? v.k : k;
  const lab = labels(f);
  drawBase(g, w, h, f, 0.1);
  syncFocusPlane(f);
  if (!lab) { header(f, ""); return; }
  const rn = regionNodes(f, kk);
  const inGraph = R.insEv[f] <= kk;
  if (!inGraph) {
    drawBounds(g, w, h, (c) => lab[c], "rgba(255,255,255,.55)", 1);
    if (f === t) drawMask(g, w, h, t);
    header(f, f === t ? "being tracked · not yet in the graph" : e === "insert" ? "leaving the Short FIFO" : "not in the graph");
  } else {
    const colOfNode = (i) => (v && v.nodeColor ? linToHex(v.nodeColor, i) : HEX.slate);
    drawCells(g, w, h, (c) => {
      const i = rn.get(lab[c]);
      if (i == null) return [120, 112, 100, 70];
      return rgbA(colOfNode(i), 0.42);
    });
    hatchMissing(g, w, h, lab, rn);
    drawBounds(g, w, h, (c) => lab[c], "rgba(255,255,255,.8)", 1);
    nodeDots(g, w, h, [...rn.values()], (i) => (v && v.nodeScale[i] > 0 ? colOfNode(i) : null));
    if (f === t) drawMask(g, w, h, t);
    const lost = IDX.frames[f].n - rn.size;
    header(f, `${rn.size} of ${IDX.frames[f].n} regions in memory${lost ? ` · ${lost} removed` : ""}`);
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
  if (!lab) return null;
  const cnt = new Float64Array(n), sx = new Float64Array(n), sy = new Float64Array(n);
  for (let c = 0; c < 5184; c++) { const r0 = lab[c]; cnt[r0]++; sx[r0] += (c % 72) + 0.5; sy[r0] += Math.floor(c / 72) + 0.5; }
  const o = { cnt, cx: sx.map((x, i) => x / cnt[i] / 72), cy: sy.map((y, i) => y / cnt[i] / 72) };
  regCache.set(f, o);
  if (regCache.size > 40) regCache.delete(regCache.keys().next().value);
  return o;
}
let lastVis = null;
function curFocus() { return lastVis && lastVis.focus != null ? lastVis.focus : S.pin ?? S.t; }

// ------------------------------------------------------------------------------------------- FGAL replay
const fgal = { f: -1, codes: null, parent: null, k: 0, running: false, raf: 0, cache: new Map() };
async function fgalCodes(f) {
  if (fgal.cache.has(f)) return fgal.cache.get(f);
  const buf = await getBuf(BASE + `fgal/f${pad3(f)}.bin`);
  const a = new Uint16Array(buf);
  fgal.cache.set(f, a);
  if (fgal.cache.size > 12) fgal.cache.delete(fgal.cache.keys().next().value);
  return a;
}
function ensureFgal(f) {
  if (fgal.f === f && (fgal.parent || fgal.loading)) { paintFgalUI(); return; }
  startFgal(f, reduce ? 0 : 2600 / rate());
}
let fgalTok = 0;
async function startFgal(f, dur) {      // dur = 0: show the final partition at once
  stopFgal();
  const tok = ++fgalTok;
  fgal.f = f; fgal.loading = true; fgal.parent = null;
  labels(f);
  const codes = await fgalCodes(f);
  if (tok !== fgalTok) return;
  fgal.loading = false;
  fgal.codes = codes;
  fgal.parent = new Int32Array(5184).map((_, i) => i);
  fgal.k = 0;
  if (!dur) { applyMerges(codes.length); fgal.running = false; draw2d(); paintFgalUI(); return; }
  fgal.running = true;
  const t0 = performance.now();
  const stepF = (now) => {
    if (tok !== fgalTok || !fgal.running) return;
    const target = Math.min(codes.length, Math.ceil(codes.length * easeIO(Math.min(1, (now - t0) / dur))));
    applyMerges(target);
    draw2d();
    paintFgalUI();
    if (fgal.k < codes.length) fgal.raf = requestAnimationFrame(stepF);
    else { fgal.running = false; paintFgalUI(); draw2d(); }
  };
  fgal.raf = requestAnimationFrame(stepF);
}
const easeIO = (x) => (x < 0.5 ? 2 * x * x : 1 - Math.pow(-2 * x + 2, 2) / 2);
function stopFgal() { cancelAnimationFrame(fgal.raf); fgal.running = false; }
// At high speed a replay (or its download) can outlast its beat; it is completed at once rather than left redrawing
// the panel of the next stage every frame.
function settleFgal() {
  if (fgal.loading) { fgalTok++; fgal.loading = false; fgal.f = -1; }
  if (fgal.running) { cancelAnimationFrame(fgal.raf); applyMerges(fgal.codes.length); fgal.running = false; }
}
function find(p, x) { while (p[x] !== x) { p[x] = p[p[x]]; x = p[x]; } return x; }
function applyMerges(n) {
  const p = fgal.parent, c = fgal.codes;
  for (; fgal.k < n; fgal.k++) {
    const code = c[fgal.k], u = code >> 1, v = code & 1 ? u + 72 : u + 1;
    const a = find(p, u), b = find(p, v);
    if (a !== b) { if (a < b) p[b] = a; else p[a] = b; }
  }
}
function drawFgal(g, w, h, dots) {
  const f = fgal.f, p = fgal.parent;
  const done = !fgal.running && fgal.k >= fgal.codes.length;
  drawBase(g, w, h, f, 0);
  const rootOf = new Int32Array(5184);
  for (let c = 0; c < 5184; c++) rootOf[c] = find(p, c);
  drawCells(g, w, h, (c) => rgbA(PAL[(rootOf[c] * 2654435761 >>> 0) % PAL.length], done ? 0.38 : 0.55));
  drawBounds(g, w, h, (c) => rootOf[c], done ? "rgba(255,255,255,.95)" : "rgba(255,255,255,.6)", done ? 1.3 : 0.8);
  if (done && dots) nodeDots(g, w, h, R.byFrameNodes[f], (i) => (R.fg0[i] ? HEX.orange : HEX.slate), (i) => 2.6 + Math.sqrt(R.size[i]) * 0.12);
}
function paintFgalUI() {
  const bar = $(".sgm-prog i"), ph = $(".sgm-phase");
  if (!bar || !fgal.codes || fgal.f !== curFocus()) return;
  const M = fgal.codes.length, k = fgal.k;
  bar.style.width = (100 * k) / Math.max(1, M) + "%";
  const P0 = IDX.frames[fgal.f].ph;
  const phase = k < P0[0] ? "ordinary merging" : k < P0[0] + P0[1] ? "minimum-size cleanup" : k < M ? "final pass" : "done";
  let regions = 0;
  for (let c = 0; c < 5184; c++) if (fgal.parent[c] === c) regions++;
  ph.textContent = k >= M ? `${regions} regions, one node each` : `${fmt(k)} / ${fmt(M)} merges · ${phase} · ${fmt(regions)} regions`;
}

// ------------------------------------------------------------------------------------------- tooltip / picking
const tip = document.createElement("div");
tip.className = "tip sgm-tip";
tip.hidden = true;
tip.innerHTML = `<canvas class="sgm-patch" aria-hidden="true"></canvas><div class="sgm-tiptxt"></div>`;
const patchCv = tip.firstChild, tipTxt = tip.lastChild;
document.body.appendChild(tip);
let tipNode = -1;                 // node whose appearance the tooltip shows (-1: text only)
function showTip(html, x, y, node) {
  if (tipTxt._h !== html) { tipTxt.innerHTML = html; tipTxt._h = html; }
  tipNode = node ?? -1;
  tip.classList.toggle("has-patch", tipNode >= 0 && drawPatch(tipNode));
  tip.hidden = false;
  const pad = 14, w = tip.offsetWidth, h = tip.offsetHeight;
  let X = x + pad, Y = y + pad;
  if (X + w > innerWidth - 8) X = x - w - pad;
  if (Y + h > innerHeight - 8) Y = y - h - pad;
  tip.style.left = Math.max(4, X) + "px"; tip.style.top = Math.max(4, Y) + "px";
}
function hideTip() { tip.hidden = true; tipNode = -1; }
addEventListener("scroll", () => { if (!tip.hidden) hideTip(); }, { passive: true });   // a tapped tooltip is fixed

// ------------------------------------------------------------------------------------------- node appearance
// The pixels a node stores: its FGAL region (the cells of regions/cNNN.bin equal to its region id) cut out of the
// frame image fNNN.jpg, around the region's bounding box with some context, the context faded and the region outlined.
// Everything is drawn into canvases made once; only the hovered node's frame image and region chunk are fetched.
const PATCH = 104;
const pMask = document.createElement("canvas");
pMask.width = pMask.height = 72;
let pMaskData = null;
const pTmp = document.createElement("canvas");
const hovImgs = new Map();
function hoverImg(f) {           // separate from the panel's cache, so sweeping over nodes never evicts its frames
  if (imgCache.has(f)) return imgCache.get(f);
  if (hovImgs.has(f)) return hovImgs.get(f);
  const im = new Image();
  im.decoding = "async";
  im.onload = () => { if (tipNode >= 0 && R.nFrame[tipNode] === f && !tip.hidden) drawPatch(tipNode); };
  im.src = vurl(IMG + `f${pad3(f)}.jpg`);
  hovImgs.set(f, im);
  if (hovImgs.size > 24) hovImgs.delete(hovImgs.keys().next().value);
  return im;
}
function drawPatch(i) {          // false if the node has no cells (topology-only Anchor carrier)
  const f = R.nFrame[i], reg = R.nRegion[i];
  const lab = labels(f);
  if (!lab) {
    loadRegions(chunkOf(f)).then(() => { if (tipNode === i && !tip.hidden) showTipPatch(i); }, () => {});
  }
  const im = hoverImg(f), imOK = im.complete && im.naturalWidth > 0;
  const dpr = Math.min(2, devicePixelRatio || 1), P = PATCH;
  const key = `${i}:${!!lab}:${imOK}:${dpr}`;
  if (patchCv._key === key) return patchCv._ok;
  patchCv._key = key;
  if (patchCv.width !== P * dpr) { patchCv.width = patchCv.height = pTmp.width = pTmp.height = P * dpr; patchCv.style.width = patchCv.style.height = P + "px"; }
  const g = ctx2d(patchCv);
  g.setTransform(dpr, 0, 0, dpr, 0, 0);
  g.fillStyle = "#ece7df";
  g.fillRect(0, 0, P, P);
  if (!lab) return (patchCv._ok = true);       // neutral square until the region map arrives
  if (!pMaskData) pMaskData = ctx2d(pMask).createImageData(72, 72);
  const md = pMaskData.data;
  let c0 = 72, c1 = -1, r0 = 72, r1 = -1;
  for (let c = 0; c < 5184; c++) {
    const on = lab[c] === reg;
    md[c * 4 + 3] = on ? 255 : 0;
    if (on) { const x = c % 72, y = (c / 72) | 0; if (x < c0) c0 = x; if (x > c1) c1 = x; if (y < r0) r0 = y; if (y > r1) r1 = y; }
  }
  if (c1 < 0) return (patchCv._ok = false);
  ctx2d(pMask).putImageData(pMaskData, 0, 0);
  // context around the box, then the crop scaled to fit the square in the frame's true aspect (grid cells are not square)
  const mx = Math.max(2, Math.round((c1 - c0 + 1) * 0.3)), my = Math.max(2, Math.round((r1 - r0 + 1) * 0.3));
  const C0 = Math.max(0, c0 - mx), C1 = Math.min(71, c1 + mx), R0 = Math.max(0, r0 - my), R1 = Math.min(71, r1 + my);
  const cw = IDX.hw[1] / 72, chh = IDX.hw[0] / 72;
  const sc = Math.min(P / ((C1 - C0 + 1) * cw), P / ((R1 - R0 + 1) * chh));
  const dw = (C1 - C0 + 1) * cw * sc, dh = (R1 - R0 + 1) * chh * sc, dx = (P - dw) / 2, dy = (P - dh) / 2;
  const src = imOK ? [C0 * im.naturalWidth / 72, R0 * im.naturalHeight / 72, (C1 - C0 + 1) * im.naturalWidth / 72, (R1 - R0 + 1) * im.naturalHeight / 72] : null;
  if (src) { g.globalAlpha = 0.3; g.drawImage(im, ...src, dx, dy, dw, dh); g.globalAlpha = 1; }
  // the region itself at full strength: the crop, cut by the cell mask
  const t = ctx2d(pTmp);
  t.setTransform(dpr, 0, 0, dpr, 0, 0);
  t.globalCompositeOperation = "source-over";
  t.clearRect(0, 0, P, P);
  if (src) t.drawImage(im, ...src, dx, dy, dw, dh);
  else { t.fillStyle = css(R.fg0[i] ? HEX.orangeL : HEX.grayB); t.fillRect(dx, dy, dw, dh); }
  t.globalCompositeOperation = "destination-in";
  t.imageSmoothingEnabled = false;
  t.drawImage(pMask, C0, R0, C1 - C0 + 1, R1 - R0 + 1, dx, dy, dw, dh);
  t.imageSmoothingEnabled = true;
  t.globalCompositeOperation = "source-over";
  g.drawImage(pTmp, 0, 0, P, P);
  // outline along the cell boundaries of the region
  const inR = (r, c) => r >= 0 && r < 72 && c >= 0 && c < 72 && lab[r * 72 + c] === reg;
  const X = (c) => dx + (c - C0) * cw * sc, Y = (r) => dy + (r - R0) * chh * sc;
  g.beginPath();
  for (let r = r0 - 1; r <= r1; r++) for (let c = c0 - 1; c <= c1; c++) {
    const a = inR(r, c);
    if (a !== inR(r, c + 1)) { g.moveTo(X(c + 1), Y(r)); g.lineTo(X(c + 1), Y(r + 1)); }
    if (a !== inR(r + 1, c)) { g.moveTo(X(c), Y(r + 1)); g.lineTo(X(c + 1), Y(r + 1)); }
  }
  g.lineCap = "round";
  g.strokeStyle = "rgba(255,255,255,.9)"; g.lineWidth = 2.6; g.stroke();
  g.strokeStyle = css(R.fg0[i] ? HEX.orangeD : HEX.ink); g.lineWidth = 1.2; g.stroke();
  return (patchCv._ok = true);
}
function showTipPatch(i) { tip.classList.toggle("has-patch", drawPatch(i)); }
function nodeTip(i, nb) {
  const v = lastVis, t = S.t;
  const st = v ? v.st : stateAt(R, R.kEnd[t]);
  const fg = st.fg[i];
  let h = `<b>Node ${i}</b> · frame ${R.nFrame[i]} (${fmtS(R.nFrame[i], IDX.fps)})<br>region ${R.nRegion[i]} · <span class="k" style="background:${css(fg ? HEX.orange : HEX.slate)}"></span>${fg ? "foreground" : "background"}<br>${fmt(R.size[i])} cells · ${fmt(st.ntok[i])} tokens${st.ntok[i] !== R.ntok0[i] ? ` (was ${fmt(R.ntok0[i])})` : ""}`;
  const e = eff();
  if (e === "retrieval") {
    const d = retData(t);
    if (d && d.cand && d.candIdx.has(i)) {
      const ci = d.candIdx.get(i);
      h += `<br>Avg-MaxSim <b>${d.cand.sc[ci].toFixed(3)}</b> (rank ${ci + 1}${d.seedSet && d.seedSet.has(i) ? ", seed" : ""})`;
    }
    if (d && d.ppr) {
      const sj = d.selIdx.has(i) ? d.selIdx.get(i) : -1;
      if (sj >= 0) h += `<br>PPR relevance <b>${sig((d.ppr.selsc[sj] / 65535) * d.ret.ppr.fmax)}</b> · rank #${sj + 1}`;
      else if (S.rstep === "ppr") {
        const { m } = pprValues(t, S.it);
        if (m.has(i)) h += `<br>PPR relevance <b>${sig(m.get(i), 2)}</b> (iteration ${S.it})`;
      }
      if (d.owner && sj >= 0) {
        const o = d.owner[sj];
        h += o === i ? "<br>trajectory representative → Graph-LT" : o === -1 ? "<br>frame in native memory: read without PPR" : o >= 0 ? `<br>covered by node ${o}` : "";
      }
    }
  }
  if (e === "management") {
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
  if (e === "insert" && lastVis && lastVis.fresh && lastVis.fresh.has(i)) h += "<br><b>new</b>: inserted at this step";
  if (nb) {
    const parts = [["spatial", "spatial"], ["temporal", "temporal"], ["similarity", "similarity"]].filter(([k]) => nb[k]).map(([k, n]) => `${nb[k]} ${n}`);
    h += `<br><span class="sgm-tipnb">${parts.length ? `linked: ${parts.join(" · ")} (enlarged)` : "no drawn edges in this view"}</span>`;
  }
  return h;
}
function hover3d(h, x, y) {
  if (!h) { hideTip(); return; }
  if (h.kind === "node") showTip(nodeTip(h.i, h.nb), x, y, h.i);
  else if (h.kind === "plane") showTip(`<b>Frame ${h.i}</b> · ${fmtS(h.i, IDX.fps)}<br>click to show it on the right`, x, y);
  else if (h.kind === "anchor") {
    const v = lastVis;
    if (v && v.anchorIds) {
      const a = v.anchorIds[h.i], m = mgAt(S.t), ns = m && m.anchor && a != null ? m.anchor[a] : [];
      showTip(`<b>Anchor ${a}</b><br>absorbs ${ns.length} evicted node${ns.length === 1 ? "" : "s"} at this step`, x, y);
    } else if (v && v.anchorToks) {
      const tk = v.anchorToks[h.i];
      showTip(`<b>Anchor summary ${h.i + 1}</b>${tk != null ? `<br>${fmt(tk)} tokens in the payload` : ""}<br>(placed on a grid: Anchor positions are not recorded)`, x, y);
    }
  }
}
function pick3d(h, e) {
  const touch = e && e.pointerType === "touch";
  if (touch) hideTip();
  if (!h) return;
  const f = h.kind === "node" ? R.nFrame[h.i] : h.kind === "plane" ? h.i : null;
  if (f == null) return;
  S.pin = f;
  if (eff() === "partition") stopFgal();
  update();
  if (touch && h.kind === "node") showTip(nodeTip(h.i, h.nb), e.clientX, e.clientY, h.i);   // what hover shows
}
function hover2d(e) {
  const cv = $(".sgm-canvas"), r = cv.getBoundingClientRect();
  const x = (e.clientX - r.left) / r.width, y = (e.clientY - r.top) / r.height;
  if (x < 0 || y < 0 || x >= 1 || y >= 1) { hideTip(); if (viewOK && view) view.highlight(-1); return; }
  const f = focusNow;
  if (f < 0) return;
  const lab = labels(f);
  if (!lab) return;
  const c = Math.floor(y * 72) * 72 + Math.floor(x * 72);
  const reg = lab[c];
  const info = regionInfo(f);
  let h = `<b>Frame ${f}</b> · region ${reg} · ${fmt(info ? info.cnt[reg] : 0)} cells`;
  const ef = eff();
  if (ef === "retrieval" && S.pin == null) {
    const rt = det(S.t) && det(S.t).rt;
    if (rt && rt.stab) h += `<br>stability <b>${rt.stab[reg] == null ? "–" : rt.stab[reg].toFixed(2)}</b> (τ<sub>route</sub> = ${rt.thr})`;
    if (rt) h += `<br>${(rt.uns || []).includes(reg) ? "unstable → routed to the graph" : "stable → native memory only"}`;
  } else if (ef !== "partition" && ef !== "qpart") {
    const v = lastVis;
    const rn = regionNodes(f, v ? v.k : R.kEnd[S.t]);
    const i = rn.get(reg);
    if (i != null) h = nodeTip(i, viewOK && view ? view.highlight(i) : null);
    else if (R.insEv[f] <= (v ? v.k : R.kEnd[S.t])) h += "<br>no longer in the graph";
    if (i == null && viewOK && view) view.highlight(-1);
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
