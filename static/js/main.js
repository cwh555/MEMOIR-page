(function () {
  "use strict";

  const $ = (s, r = document) => r.querySelector(s);
  const $$ = (s, r = document) => Array.from(r.querySelectorAll(s));
  const SVGNS = "http://www.w3.org/2000/svg";
  const css = (name) => getComputedStyle(document.documentElement).getPropertyValue(name).trim();
  const fmt1 = (x) => x.toFixed(1);
  const signed = (x) => (x > 0 ? "+" : x < 0 ? "−" : "±") + Math.abs(x).toFixed(1);

  function svgEl(tag, attrs, parent) {
    const e = document.createElementNS(SVGNS, tag);
    for (const k in attrs) e.setAttribute(k, attrs[k]);
    if (parent) parent.appendChild(e);
    return e;
  }
  function text(parent, x, y, str, cls, anchor, extra) {
    const t = svgEl("text", Object.assign({ x, y, class: cls || "", "text-anchor": anchor || "start", "dominant-baseline": "middle" }, extra || {}), parent);
    t.textContent = str;
    return t;
  }

  /* ------------------------------------------------------------------ tooltip */
  const tip = $("#tip");
  function showTip(html, ev) {
    tip.innerHTML = html;
    tip.hidden = false;
    const pad = 14, w = tip.offsetWidth, h = tip.offsetHeight;
    let x = ev.clientX + pad, y = ev.clientY + pad;
    if (x + w > innerWidth - 8) x = ev.clientX - w - pad;
    if (y + h > innerHeight - 8) y = ev.clientY - h - pad;
    x = Math.max(8, Math.min(x, innerWidth - w - 8));          // keep it on screen on narrow phones
    tip.style.left = x + "px";
    tip.style.top = y + "px";
  }
  function hideTip() { tip.hidden = true; }
  const key = (c) => `<i class="k" style="background:${c}"></i>`;

  /* ------------------------------------------------- images: placeholder + lightbox */
  function markMissing(img) {
    const box = document.createElement("div");
    box.className = "img-missing";
    box.textContent = "Image not added yet: " + img.getAttribute("src");
    img.replaceWith(box);
  }
  $$("img[data-zoom]").forEach((img) => {
    if (img.complete && img.naturalWidth === 0) markMissing(img);
    else img.addEventListener("error", () => markMissing(img), { once: true });
  });

  const lb = $("#lightbox");
  document.addEventListener("click", (e) => {
    const img = e.target.closest("img[data-zoom], [data-zoom-src]");   // an image, or a button naming one
    if (!img) return;
    lb.querySelector("img").src = img.dataset.zoomSrc || img.currentSrc || img.src;
    lb.querySelector("img").alt = img.dataset.zoomCap || img.alt;
    const cap = img.closest("figure") && img.closest("figure").querySelector("figcaption b");
    lb.querySelector("p").textContent = img.dataset.zoomCap || (cap ? cap.textContent : "");
    lb.hidden = false;
  });
  lb.addEventListener("click", () => { lb.hidden = true; });
  document.addEventListener("keydown", (e) => { if (e.key === "Escape") lb.hidden = true; });

  /* ------------------------------------------------- WHAT STAYS REACHABLE (Prop. 1) */
  // Schematic of the paper's Fig. 1 case: the target is away for frames [AWAY0, AWAY1). SAM 3 reads frame 0 and the
  // K most recent frames it retained, and retains a frame only if it found the target there (t-1 always); after the
  // return it misses the target (J = 0 in Fig. 1), so it retains nothing new. MEMOIR keeps the same native memory
  // (finding the target again) and adds region nodes of every frame that left the recent window, fewer per frame
  // as frames age (budget).
  (() => {
    const box = $("#reach-fig");
    if (!box) return;
    const F = 48, K = 6, AWAY0 = 18, AWAY1 = 34, RET = 6;     // RET: frames after the return that show retrieval
    const C = { sam3: css("--c-sam3"), ours: css("--c-ours") };   // the chart palette (declared later in the file)
    const present = (s) => s < AWAY0 || s >= AWAY1;
    const found = { sam3: (s) => s < AWAY0, ours: present };
    // tracked correctly: a mask while the target is in view, no mask while it is away. SAM 3 misses it from the return on.
    const tracked = { sam3: (s) => s < AWAY1, ours: () => true };
    const MISS = "#d0342c";
    const reads = (who, t) => {                               // {0} U TopK({t-1} U {s < t-1 : found})
      const o = [];
      for (let s = t - 1; s >= 1 && o.length < K; s--) if (s === t - 1 || found[who](s)) o.push(s);
      return new Set([0, ...o]);
    };
    const kept = (age) => (age <= 12 ? 3 : age <= 24 ? 2 : 1);   // regions kept per graph frame
    const slider = $("#reach-t"), btn = $("#reach-play"), msg = $("#reach-msg");
    let t = 1, timer = 0;
    function draw() {
      const W = box.clientWidth || 800, narrow = W < 560, L = narrow ? 58 : 76, cw = (W - L - 4) / F;
      const rows = { tgt: 12, sam3: 38, ours: 80, graph: 118 }, H = 172, RH = 24;
      const x = (s) => L + s * cw;
      box.innerHTML = "";
      const svg = svgEl("svg", { viewBox: `0 0 ${W} ${H}`, height: H, role: "img",
        "aria-label": `Frame ${t}: memory that SAM 3 and MEMOIR can read` }, box);
      [["target", rows.tgt + 5], ["SAM 3", rows.sam3 + 12], ["MEMOIR", rows.ours + 12], ["+ graph", rows.graph + 14]]
        .forEach(([n, y]) => text(svg, 0, y, n, "reach-l"));
      const r3 = reads("sam3", t), ro = reads("ours", t);
      const back = t >= AWAY1 && t < AWAY1 + RET;
      for (let s = 0; s < F; s++) {
        const fut = s >= t, w = Math.max(1.5, cw - (cw > 6 ? 1.5 : 0.6));
        svgEl("rect", { x: x(s), y: rows.tgt, width: w, height: 10, rx: 1.5, fill: present(s) ? (fut ? "#e4ded5" : "#5c5650") : "none",
          stroke: present(s) ? "none" : "#cfc8bd", "stroke-dasharray": "2 2" }, svg);
        if (fut) continue;
        // fill: read now or not; outline: was this frame tracked correctly (red: the target was missed)
        [["sam3", r3], ["ours", ro]].forEach(([who, rd]) => {
          const ok = tracked[who](s), sw = ok ? 1 : (cw > 6 ? 2 : 1.4);
          svgEl("rect", { x: x(s) + sw / 2, y: rows[who] + sw / 2, width: Math.max(0.5, w - sw), height: RH - sw, rx: 2,
            fill: rd.has(s) ? C.sam3 : "#f1ece4", stroke: ok ? "#a39b90" : MISS, "stroke-width": sw }, svg);
        });
        if (s >= 1 && s < t - K) {                         // left the recent window: region nodes in the graph
          const n = kept(t - s), rr = Math.min(4.4, cw / 2 - 0.3);
          for (let k = 0; k < n; k++) {
            const tg = k === 0 && present(s) && s < t;
            const cx = x(s) + w / 2, cy = rows.graph + 4 + k * (rr * 2 + 3);
            svgEl("circle", { cx, cy, r: rr, fill: tg ? C.ours : "#b9b2a6" }, svg);
            if (tg && back && s < AWAY0) svgEl("circle", { cx, cy, r: rr + 2.2, fill: "none", stroke: "#5a3fc8", "stroke-width": 1.6 }, svg);
          }
        }
      }
      svgEl("line", { x1: x(t) - 1, x2: x(t) - 1, y1: 2, y2: H - 2, stroke: "var(--ink)", "stroke-width": 1.5 }, svg);
      text(svg, Math.min(x(t) + 3, W - 40), 4, "now", "reach-now");
      const away = t >= AWAY0 && t < AWAY1;
      msg.innerHTML = t < AWAY0
        ? "<b>Target in view.</b> Both read the first frame and the latest frames. Frames that leave the recent window become region nodes in MEMOIR's graph."
        : away ? "<b>Target away.</b> Frames without the target are not retained, so SAM&nbsp;3's window stays on the frames of the exit. MEMOIR's graph keeps growing; older frames keep fewer nodes under the budget."
        : back ? "<b>Target back.</b> SAM&nbsp;3 reads only the exit frames and misses her (red outline). MEMOIR's unstable regions query the graph and retrieve her regions from before she left (ringed), so it tracks her again."
        : "<b>Afterwards.</b> SAM&nbsp;3, still missing the target (red outline), retains no new frames and stays on the exit. MEMOIR found her, so its window refills with current frames.";
      slider.value = t;
    }
    const step = () => { t = t >= F - 1 ? 1 : t + 1; draw(); if (t === F - 1) { stop(); timer = setTimeout(play, 1800); } };
    function play() { stop(); btn.classList.add("playing"); btn.setAttribute("aria-label", "Pause"); timer = setInterval(step, 380); }
    function stop() { clearInterval(timer); clearTimeout(timer); timer = 0; btn.classList.remove("playing"); btn.setAttribute("aria-label", "Play"); }
    btn.addEventListener("click", () => (btn.classList.contains("playing") ? stop() : play()));
    slider.addEventListener("input", () => { stop(); t = +slider.value; draw(); });
    draw();
    if ("ResizeObserver" in window) { let w0 = 0; new ResizeObserver(() => { if (Math.abs(box.clientWidth - w0) > 2) { w0 = box.clientWidth; draw(); } }).observe(box); }
    // It lives on a carousel slide: it plays only while that slide is shown and on screen, and starts by itself
    // the first time both hold.
    const slide = box.closest(".mcar-slide");
    let shown = !slide, onScreen = false, started = false;
    const sync = () => {
      if (!(shown && onScreen)) { if (btn.classList.contains("playing")) stop(); return; }
      if (!started && !matchMedia("(prefers-reduced-motion: reduce)").matches) { started = true; play(); }
    };
    if (slide) $("#mcar").addEventListener("mcar:show", (e) => { shown = e.detail === +slide.dataset.slide; sync(); });
    if ("IntersectionObserver" in window) new IntersectionObserver(([e]) => { onScreen = e.isIntersecting; sync(); }, { threshold: 0.4 }).observe(box);
    else { onScreen = true; sync(); }
  })();

  /* ------------------------------------------------------------- hero loop */
  (() => {
    const box = $("#hero-vid");
    if (!box) return;
    const v = $("video", box), st = $(".hero-state", box);
    const BACK = 2.2;          // the dancer returns 2.2 s into the loop (16.2 s in the source video)
    const label = () => {
      const back = v.currentTime >= BACK;
      setLabel(back ? "Target back in view" : "Target out of view", back);
    };
    const setLabel = (txt, back) => { if (st.textContent !== txt) { st.textContent = txt; st.classList.toggle("back", back); } };
    if ("requestVideoFrameCallback" in v) { const f = () => { label(); v.requestVideoFrameCallback(f); }; v.requestVideoFrameCallback(f); }
    else v.addEventListener("timeupdate", label);
    if (matchMedia("(prefers-reduced-motion: reduce)").matches) { v.controls = true; return; }   // no autoplay
    const tryPlay = () => { const p = v.play(); if (p && p.catch) p.catch(() => { v.controls = true; }); };
    if ("IntersectionObserver" in window) {   // play only while on screen
      new IntersectionObserver(([e]) => { if (e.isIntersecting) tryPlay(); else v.pause(); }).observe(box);
    } else tryPlay();
  })();

  /* ------------------------------------------------- why region nodes (granularity) */
  (() => {
    const G = window.MEMOIR_GRAN, cv = $("#gran-canvas");
    if (!G || !cv) return;
    const N = 72, AL = "0123456789abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ-_";
    const lab = Array.from(G.labels, (ch) => AL.indexOf(ch)), tgt = Array.from(G.target, (ch) => +ch / 9);
    const total = tgt.reduce((a, b) => a + b, 0);
    // node id of every 72x72 memory-token cell under each way of cutting the frame
    const NODES = {
      frame: { name: "Whole frame", id: () => 0 },
      grid: { name: "6×6 grid", id: (i) => Math.floor(Math.floor(i / N) / 12) * 6 + Math.floor((i % N) / 12) },
      region: { name: "Regions", id: (i) => lab[i] },
    };
    const stats = {};
    for (const k in NODES) {
      const cells = {}, tsum = {};
      for (let i = 0; i < N * N; i++) { const n = NODES[k].id(i); cells[n] = (cells[n] || 0) + 1; tsum[n] = (tsum[n] || 0) + tgt[i]; }
      const ids = Object.keys(cells).map(Number);
      const hold = ids.reduce((b, n) => (tsum[n] > tsum[b] ? n : b), ids[0]);       // node holding most of the dancer
      stats[k] = { count: ids.length, cells, tsum, hold, purity: tsum[hold] / cells[hold], share: tsum[hold] / total };
    }
    const img = new Image();
    img.src = $("#gran-canvas").dataset.src || "static/images/granularity.jpg";
    const ctx = cv.getContext("2d"), W = cv.width, H = cv.height, cw = W / N, ch = H / N;
    const ORANGE = css("--orange") || "#e07b39";
    let mode = "region";
    function draw() {
      const nid = NODES[mode].id, st = stats[mode];
      ctx.clearRect(0, 0, W, H);
      if (img.complete && img.naturalWidth) ctx.drawImage(img, 0, 0, W, H);
      // dim the frame, then redraw the holding node undimmed (clipped to its cells on integer pixels: no seams)
      ctx.fillStyle = "rgba(20,18,16,.3)"; ctx.fillRect(0, 0, W, H);
      const X = (c) => Math.round(c * cw), Y = (r) => Math.round(r * ch);
      ctx.save(); ctx.beginPath();
      for (let i = 0; i < N * N; i++) if (nid(i) === st.hold) { const c = i % N, r = Math.floor(i / N); ctx.rect(X(c), Y(r), X(c + 1) - X(c), Y(r + 1) - Y(r)); }
      ctx.clip();
      if (img.complete && img.naturalWidth) ctx.drawImage(img, 0, 0, W, H);
      ctx.fillStyle = "rgba(224,123,57,.14)"; ctx.fillRect(0, 0, W, H);
      ctx.restore();
      // node boundaries: white between nodes, orange around the holding node
      const seg = (hold) => {
        ctx.beginPath();
        for (let r = 0; r < N; r++) for (let c = 0; c < N; c++) {
          const a = nid(r * N + c);
          if (c < N - 1) { const b = nid(r * N + c + 1); if (a !== b && (!hold || a === st.hold || b === st.hold)) { ctx.moveTo((c + 1) * cw, r * ch); ctx.lineTo((c + 1) * cw, (r + 1) * ch); } }
          if (r < N - 1) { const b = nid((r + 1) * N + c); if (a !== b && (!hold || a === st.hold || b === st.hold)) { ctx.moveTo(c * cw, (r + 1) * ch); ctx.lineTo((c + 1) * cw, (r + 1) * ch); } }
        }
        ctx.stroke();
      };
      ctx.lineWidth = 2; ctx.strokeStyle = "rgba(255,255,255,.85)"; seg(false);
      ctx.lineWidth = 4; ctx.strokeStyle = ORANGE; seg(true);
      if (mode === "frame") { ctx.lineWidth = 6; ctx.strokeRect(3, 3, W - 6, H - 6); }
      // one bar per cut: the tokens of the node that holds the dancer, split into dancer and background
      const pct = (v) => (v < 0.1 ? (100 * v).toFixed(1) : Math.round(100 * v)) + "%";
      const num = (v) => Math.round(v).toLocaleString("en-US");
      $("#gran-bars").innerHTML = Object.keys(NODES).map((k) => {
        const s2 = stats[k], n = s2.cells[s2.hold], d = s2.tsum[s2.hold];
        return `<button type="button" class="gran-row${k === mode ? " on" : ""}" data-k="${k}">` +
          `<span class="gl">${NODES[k].name}<small>${s2.count} node${s2.count > 1 ? "s" : ""} per frame</small></span>` +
          `<span class="gb" title="${num(d)} of ${num(n)} tokens"><i class="d" style="width:${Math.max(0.6, 100 * s2.purity)}%"></i></span>` +
          `<b>${pct(s2.purity)} dancer<small>${num(d)} of ${num(n)}</small></b></button>`;
      }).join("");
      $("#gran-note").innerHTML = `With ${NODES[mode].name.toLowerCase()} as nodes, retrieving the dancer brings back ` +
        `<b>${num(st.cells[st.hold])}</b> memory tokens, of which ${pct(st.purity)} are her and ${pct(1 - st.purity)} background.`;
    }
    function set(k) { mode = k; $$("#seg-gran button").forEach((b) => b.classList.toggle("on", b.dataset.k === k)); draw(); }
    $("#seg-gran").addEventListener("click", (e) => { const b = e.target.closest("button[data-k]"); if (b) set(b.dataset.k); });
    $("#gran-bars").addEventListener("click", (e) => { const b = e.target.closest("button[data-k]"); if (b) set(b.dataset.k); });
    cv.addEventListener("pointermove", (e) => {
      const r = cv.getBoundingClientRect(), c = Math.floor((e.clientX - r.left) / r.width * N), rr = Math.floor((e.clientY - r.top) / r.height * N);
      if (c < 0 || rr < 0 || c >= N || rr >= N) return hideTip();
      const st = stats[mode], n = NODES[mode].id(rr * N + c);
      showTip(`This node: ${st.cells[n].toLocaleString("en-US")} memory tokens<br><b>${(100 * st.tsum[n] / st.cells[n]).toFixed(1)}%</b> dancer`, e);
    });
    cv.addEventListener("pointerleave", hideTip);
    img.onload = draw;
    draw();
  })();

  /* ------------------------------------------------------------------ bibtex */
  $("#copy-bib").addEventListener("click", async (e) => {
    const btn = e.currentTarget;
    try {
      await navigator.clipboard.writeText($("#bib-text").textContent);
      btn.textContent = "Copied";
    } catch (_) {
      const r = document.createRange(); r.selectNodeContents($("#bib-text"));
      const s = getSelection(); s.removeAllRanges(); s.addRange(r);
      btn.textContent = "Selected";
    }
    setTimeout(() => (btn.textContent = "Copy"), 1500);
  });

  /* ------------------------------------------------------- segmented controls */
  function bindSeg(seg, onPick) {
    seg.addEventListener("click", (e) => {
      const b = e.target.closest("button");
      if (!b || !seg.contains(b)) return;
      $$("button", seg).forEach((x) => { x.classList.toggle("on", x === b); x.setAttribute("aria-selected", x === b); });
      onPick(b);
    });
    $$("button", seg).forEach((x) => { x.setAttribute("role", "tab"); x.setAttribute("aria-selected", x.classList.contains("on")); });
  }
  const segValue = (seg) => (seg.querySelector("button.on") || seg.querySelector("button")).dataset.k;

  /* ======================================================= METHOD CAROUSEL */
  (() => {
    const car = $("#mcar");
    if (!car) return;
    const slides = $$(".mcar-slide", car), dots = $$(".mcar-dots [data-go]", car), steps = $$(".steps [data-go]", car);
    const N = slides.length;                 // step i shows slide i
    const wide = matchMedia("(min-width: 981px)");   // figure beside the steps
    const desc = $(".mcar-desc", car);
    const reduceMotion = () => matchMedia("(prefers-reduced-motion: reduce)").matches;
    let cur = 0;
    function go(i, focusIn) {
      cur = (i + N) % N;
      slides.forEach((s) => {
        const on = +s.dataset.slide === cur;
        s.hidden = false;
        s.classList.toggle("on", on);
        s.setAttribute("aria-hidden", String(!on));
        s.inert = !on;
      });
      fit();
      [dots, steps].forEach((list) => list.forEach((b) => {
        const on = +b.dataset.go === cur;
        b.setAttribute("aria-selected", String(on));
        b.tabIndex = on ? 0 : -1;
        if (on && focusIn === list) b.focus();
      }));
      // narrow screens: the open step's text sits under the chip row, and its chip scrolls into view
      const sb = steps.find((b) => +b.dataset.go === cur), body = sb && $(".step-body", sb);
      if (desc) desc.innerHTML = body ? body.innerHTML : "";
      if (!wide.matches && sb) {
        const row = sb.parentElement, rr = row.getBoundingClientRect(), br = sb.getBoundingClientRect();
        row.scrollTo({ left: row.scrollLeft + br.left - rr.left - (rr.width - br.width) / 2, behavior: reduceMotion() ? "auto" : "smooth" });
      }
      car.dispatchEvent(new CustomEvent("mcar:show", { detail: cur }));
    }
    // a link to something on a slide (e.g. #memory-curve) opens that slide
    function openFor(id) {
      const el = id && document.getElementById(id), s = el && el.closest(".mcar-slide");
      if (!s) return false;
      go(+s.dataset.slide);
      return true;
    }
    document.addEventListener("click", (e) => {
      const a = e.target.closest('a[href^="#"]');
      if (a && openFor(a.getAttribute("href").slice(1))) { e.preventDefault(); $("#method").scrollIntoView({ behavior: "smooth" }); history.replaceState(null, "", a.getAttribute("href")); }
    });
    car.addEventListener("click", (e) => {
      const b = e.target.closest("[data-go]");
      if (!b) return;
      go(+b.dataset.go);
    });
    [dots, steps].forEach((list) => list.forEach((b) => b.addEventListener("keydown", (e) => {
      if (e.key === "ArrowRight" || e.key === "ArrowLeft") { go(cur + (e.key === "ArrowRight" ? 1 : -1), list); e.preventDefault(); }
    })));
    const view = $(".mcar-view", car);
    // touch screens: a horizontal swipe on the figure moves to the next or previous slide
    let sx = null, sy = 0;
    view.addEventListener("touchstart", (e) => {
      sx = e.touches.length === 1 && !e.target.closest("input, canvas, select, .chart") ? e.touches[0].clientX : null;
      if (sx !== null) sy = e.touches[0].clientY;
    }, { passive: true });
    view.addEventListener("touchend", (e) => {
      if (sx === null) return;
      const t = e.changedTouches[0], dx = t.clientX - sx, dy = t.clientY - sy;
      sx = null;
      if (Math.abs(dx) > 60 && Math.abs(dy) < 45) go(cur + (dx < 0 ? 1 : -1));
    }, { passive: true });
    // Wide screens: the shared grid cell is as tall as the tallest slide by itself (CSS), so switching never moves
    // the page. Narrow screens: the active slide's height, animated by CSS.
    function fit() {
      view.style.height = wide.matches ? "" : (slides[cur] || slides[0]).offsetHeight + "px";
    }
    wide.addEventListener ? wide.addEventListener("change", fit) : wide.addListener(fit);
    if ("ResizeObserver" in window) { const ro = new ResizeObserver(fit); slides.forEach((s) => ro.observe(s)); }
    else addEventListener("resize", fit);
    if (!openFor(location.hash.slice(1))) go(0);
  })();

  /* =========================================================== VIDEO PLAYER */
  const clips = window.MEMOIR_CLIPS || [];
  // out-of-view spans: computed from the ground truth (clip_scores.js) rather than typed in clips.js
  clips.forEach((c) => { const d = (window.MEMOIR_SCORES || {})[c.id]; if (d && d.a) c.absent = d.a; });
  const player = $("#player"), stage = $(".stage", player), video = $("video", stage);
  const sides = ["sam3", "memoir"];
  const GAP = 12;   // px between the two panels inside each video (tools/render_comparison.py GAP)
  const btnPlay = $("#btn-play"), tl = $("#timeline"), status = $("#status");
  const fillEl = $("#tl-fill"), headEl = $("#tl-head"), tCur = $("#t-cur"), cursorEl = $("#tl-cursor");
  const scoreEl = {}; sides.forEach((s) => (scoreEl[s] = $(`[data-score="${s}"]`, player)));
  let cur = null, dur = 0, playing = false, rate = 1, raf = 0, dragging = false;

  const fmtTime = (t) => {
    t = Math.max(0, t || 0);
    const m = Math.floor(t / 60), s = t - m * 60;
    return m + ":" + (s < 10 ? "0" : "") + s.toFixed(1);
  };
  const srcOf = (c) => c.src || `static/videos/${c.id}.mp4`;
  const setText = (el, v) => { if (el._v !== v) { el._v = v; el.textContent = v; } };    // DOM writes only on change
  const setHTML = (el, v) => { if (el._v !== v) { el._v = v; el.innerHTML = v; } };

  function renderCards() {
    const box = $("#clips");
    clips.forEach((c, i) => {
      const b = document.createElement("button");
      b.className = "ccard";
      b.type = "button";
      const sp = c.speed || 1;
      const absent = sp * Math.max(0, ...(c.absent || []).map(([s, e]) => e - s));  // longest absence, real seconds
      const m = (c.marks || []).find((k) => k.sam3 != null && k.memoir != null);
      b.innerHTML =
        `<div class="t"></div>${c.desc ? '<div class="d"></div>' : ""}<div class="meta">` +
        `<span class="chip"></span>` +
        (absent > 0 ? `<span class="chip">absent ${absent.toFixed(absent < 10 ? 1 : 0)} s</span>` : "") +
        (sp !== 1 ? `<span class="chip" title="The video file is sped up; the absence is given in real time">sped up ${sp}×</span>` : "") +
        (m ? `<span class="chip j"><i>J</i> ${m.sam3.toFixed(2)} → <b>${m.memoir.toFixed(2)}</b></span>` : "") +
        `</div>`;
      $(".t", b).textContent = c.title;
      if (c.desc) $(".d", b).textContent = c.desc;
      $(".chip", b).textContent = c.dataset || "";
      b.addEventListener("click", () => {
        loadClip(i);
        play();
        const r = player.getBoundingClientRect();
        if (r.top < 0 || r.bottom > innerHeight) {
          if (window.memoirNavHold) window.memoirNavHold();
          player.scrollIntoView({ behavior: matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth", block: "start" });
        }
      });
      box.appendChild(b);
    });
  }

  function drawTimeline() {
    const bands = $("#tl-bands"), marks = $("#tl-marks");
    bands.innerHTML = ""; marks.innerHTML = "";
    if (!cur || !dur) return;
    (cur.absent || []).forEach(([s, e]) => {
      const d = document.createElement("div");
      d.className = "tl-band";
      d.style.left = (100 * Math.max(0, s) / dur) + "%";
      d.style.width = (100 * (Math.min(dur, e) - Math.max(0, s)) / dur) + "%";
      d.title = `target out of view ${fmt1(s)}–${fmt1(e)} s`;
      bands.appendChild(d);
    });
    (cur.marks || []).forEach((m) => {
      const d = document.createElement("div");
      d.className = "tl-mark";
      d.style.left = (100 * m.t / dur) + "%";
      marks.appendChild(d);
    });
    drawSpark();
    tl.setAttribute("aria-valuemax", dur.toFixed(1));
    $("#t-dur").textContent = fmtTime(dur);
  }

  // Per-frame J of both methods above the seek track; lines break where the target is out of view.
  function drawSpark() {
    const sp = $("#tl-spark"), d = SCORES[cur.id];
    tl.classList.toggle("has-spark", !!d);
    if (!d) { sp.innerHTML = ""; return; }
    const H = 34, X = (t) => (1000 * t / dur).toFixed(1), Y = (j) => (2 + (1 - j) * (H - 4)).toFixed(1);
    const line = (vals) => {
      let p = "", pen = false;
      d.t.forEach((t, i) => {
        if (d.e[i] || t > dur) { pen = false; return; }
        p += (pen ? "L" : "M") + X(t) + " " + Y(vals[i]); pen = true;
      });
      return p;
    };
    sp.innerHTML = (cur.absent || []).map(([a, b]) =>
      `<rect class="ab" x="${X(Math.max(0, a))}" y="0" width="${(1000 * (Math.min(dur, b) - Math.max(0, a)) / dur).toFixed(1)}" height="${H}"/>`).join("") +
      `<line class="base" x1="0" x2="1000" y1="${Y(0)}" y2="${Y(0)}"/>` +
      `<path class="j m" d="${line(d.m)}"/><path class="j s" d="${line(d.s)}"/>`;   // dashed SAM 3 on top: visible where both agree
  }

  const SCORES = window.MEMOIR_SCORES || {};
  function scoreIndex(d, t) {                  // last scored frame at or before t, or -1
    if (!d || !d.t.length || t < d.t[0] - 1e-3) return -1;
    let lo = 0, hi = d.t.length - 1;
    while (lo < hi) { const mid = (lo + hi + 1) >> 1; if (d.t[mid] <= t + 1e-3) lo = mid; else hi = mid - 1; }
    return lo;
  }
  function nearestScore(d, t) {                // annotated frame closest to t (the shown frame is at most 1/12 s away)
    const i = scoreIndex(d, t);
    if (i < 0) return d && d.t.length && d.t[0] - t < 0.1 ? 0 : -1;
    return i + 1 < d.t.length && d.t[i + 1] - t < t - d.t[i] ? i + 1 : i;
  }
  function liveScores(t) {
    const d = cur && SCORES[cur.id];
    const lo = nearestScore(d, t);
    sides.forEach((s) => {
      if (lo < 0) { setHTML(scoreEl[s], ""); return; }
      const j = (s === "sam3" ? d.s : d.m)[lo], z = ((s === "sam3" ? d.zs : d.zm) || [])[lo] || 0;
      // a false mask is often a few stray pixels: give its size, so a readout of "false" matches what is visible
      setHTML(scoreEl[s], d.e[lo]
        ? (j >= 0.5 ? `no target <span class="ok">✓ no mask</span>`
            : `no target <span class="bad">✗ ${z < 0.3 ? "stray pixels" : "false mask"}</span>${z ? ` <small>${z}% of frame</small>` : ""}`)
        : `<i>J</i> <span class="${j >= 0.7 ? "ok" : j >= 0.4 ? "mid" : "bad"}">${j.toFixed(2)}</span>`);
    });
  }

  let lastP = -1;
  function updateUI(t) {
    const p = dur ? Math.min(1, t / dur) : 0;
    if (Math.abs(p - lastP) > 1e-4) {           // transform: no layout work per frame
      lastP = p;
      fillEl.style.transform = `scaleX(${p})`;
      headEl.style.left = cursorEl.style.left = p * 100 + "%";
    }
    setText(tCur, fmtTime(t));
    liveScores(t);
    tl.setAttribute("aria-valuenow", t.toFixed(1));
    tl.setAttribute("aria-valuetext", fmtTime(t));
    let msg = "", back = false;
    for (const [s, e] of (cur && cur.absent) || []) {
      if (t >= s && t < e) { msg = "Target out of view"; break; }
      if (t >= e && t < e + 3) { msg = "Target back in view"; back = true; }
    }
    setText(status, msg);
    status.classList.toggle("show", !!msg);
    status.classList.toggle("back", back);
  }

  function setPlaying(on) {
    playing = on;
    btnPlay.classList.toggle("playing", on);
    btnPlay.setAttribute("aria-label", on ? "Pause" : "Play");
    cancelAnimationFrame(raf);
    if (on) raf = requestAnimationFrame(tick);
  }
  function tick() {
    if (!dragging) updateUI(video.currentTime);
    if (playing) raf = requestAnimationFrame(tick);
  }

  // Each clip is downloaded completely (a few MB) before it plays, so playback and seeking never wait for the
  // network; the next clip is fetched in the background. Falls back to streaming the file directly (file://,
  // old browsers, or any fetch error).
  const vcache = {};                              // url -> { p: Promise<src>, got, total, onprog, ctl, done }
  function fetchVideo(url) {
    if (vcache[url]) return vcache[url];
    const e = (vcache[url] = { got: 0, total: 0, onprog: null, done: false, ctl: window.AbortController ? new AbortController() : null });
    e.p = (async () => {
      if (location.protocol === "file:" || !window.fetch || !window.ReadableStream) return url;
      const r = await fetch(url, e.ctl ? { signal: e.ctl.signal } : {});
      if (!r.ok || !r.body) return url;
      e.total = +r.headers.get("content-length") || 0;
      const reader = r.body.getReader(), parts = [];
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        parts.push(value); e.got += value.length;
        if (e.onprog) e.onprog(e);
      }
      return URL.createObjectURL(new Blob(parts, { type: "video/mp4" }));
    })().catch(() => url).then((src) => { e.done = true; return src; });
    return e;
  }
  function abortOthers(keep) {                    // free the bandwidth for the clip that was just chosen
    Object.keys(vcache).forEach((u) => {
      const e = vcache[u];
      if (u !== keep && !e.done && e.ctl) { e.ctl.abort(); delete vcache[u]; }
    });
  }
  const loadBar = $(".stage-loading i", stage), loadTxt = $(".stage-loading span", stage);
  let loadSeq = 0, wantPlay = false, ready = false, inView = false, curIdx = -1;

  function startLoad() {                          // called once the player is near the viewport
    if (!cur || ready || stage.classList.contains("fetching")) return;
    abortOthers(srcOf(cur));
    const seq = loadSeq, e = fetchVideo(srcOf(cur));
    stage.classList.add("fetching");
    const prog = (x) => {
      if (seq !== loadSeq) return;
      const f = x.total ? x.got / x.total : 0;
      loadBar.style.transform = `scaleX(${f})`;
      loadTxt.textContent = x.total ? `Loading video ${Math.round(100 * f)}%` : "Loading video…";
    };
    e.onprog = prog; prog(e);
    e.p.then((src) => {
      if (seq !== loadSeq) return;
      stage.classList.remove("fetching");
      ready = true;
      video.src = src;
      video.load();
      setTimeout(prefetchNext, 1500);
    });
  }
  // The next clip is fetched only while nothing plays, so the download never competes with playback.
  function prefetchNext() {
    if (playing || !ready || (navigator.connection && navigator.connection.saveData)) return;
    const nxt = clips[(curIdx + 1) % clips.length];
    if (nxt && nxt !== cur) fetchVideo(srcOf(nxt));
  }
  video.addEventListener("canplay", () => { if (wantPlay) { wantPlay = false; play(); } });

  function play() {
    if (stage.classList.contains("missing")) return;
    if (!ready || video.readyState < 2) { wantPlay = true; startLoad(); setPlaying(true); return; }
    video.playbackRate = rate;
    const p = video.play();
    if (p) p.catch(() => setPlaying(false));
    setPlaying(true);
  }
  function pause() {
    wantPlay = false;
    video.pause();
    setPlaying(false);
    setTimeout(prefetchNext, 800);
    updateUI(video.currentTime);
  }
  function seek(t) {                              // never stack seeks: one requested mid-seek runs on "seeked"
    t = Math.max(0, Math.min(dur || 0, t));
    if (video.readyState >= 1) { if (video.seeking) video._pending = t; else video.currentTime = t; }
    updateUI(t);
  }
  video.addEventListener("seeked", () => {
    if (video._pending != null) { const t = video._pending; video._pending = null; video.currentTime = t; }
    else if (!playing && !dragging) updateUI(video.currentTime);   // also after a seek from outside seek()
  });

  // Panel geometry: the video holds [SAM 3 | GAP | MEMOIR]; the stage shows both or crops to one.
  function layoutStage() {
    const W = video.videoWidth || (cur && cur.size && cur.size[0]), H = video.videoHeight || (cur && cur.size && cur.size[1]);
    if (!W || !H) return;
    const pw = (W - GAP) / 2;
    player.style.setProperty("--ar-full", W / H);
    player.style.setProperty("--ar-one", pw / H);
    player.style.setProperty("--k", W / pw);                    // video width in panel widths
    player.style.setProperty("--pfrac", pw / W);                // one panel as a fraction of the video
    player.style.setProperty("--off", (pw + GAP) / W);          // left edge of the MEMOIR panel
  }

  function loadClip(i) {
    cur = clips[i];
    if (!cur) return;
    $$(".ccard").forEach((b, j) => { b.classList.toggle("on", j === i); b.setAttribute("aria-pressed", j === i); });
    pause();
    curIdx = i;
    loadSeq++; ready = false;
    dur = cur.duration || 0;
    const path = srcOf(cur);
    stage.classList.remove("missing", "fetching");
    $(".pane-missing", stage).textContent = "Video not added yet:\n" + path;
    video._pending = null;
    video.removeAttribute("src");
    video.load();
    loadBar.style.transform = "scaleX(0)";
    layoutStage();                                // from clips.js size, before the video arrives
    if (inView) startLoad();
    const firstEnd = (cur.absent || [])[0];
    $("#btn-inside").hidden = !cur.inside;
    $("#btn-jump").disabled = !firstEnd;
    $("#btn-jump").style.display = firstEnd ? "" : "none";
    sides.forEach((s) => { scoreEl[s].title = "Per-frame J against the ground truth (6 fps scored frames)"; });
    drawTimeline();
    updateUI(0);
  }

  video.addEventListener("error", () => { if (video.getAttribute("src")) stage.classList.add("missing"); });
  video.addEventListener("loadedmetadata", () => {
    layoutStage();
    if (isFinite(video.duration) && video.duration > 0) { dur = video.duration; drawTimeline(); updateUI(video.currentTime); }
  });
  video.addEventListener("ended", () => {
    if ($("#loop").checked) { video.currentTime = 0; play(); } else pause();
  });
  // keep the button in step if the browser pauses or resumes on its own
  video.addEventListener("pause", () => { if (playing && !video.ended) setPlaying(false); });

  btnPlay.addEventListener("click", () => (playing ? pause() : play()));

  function seekFromEvent(ev) {
    const r = tl.getBoundingClientRect();
    seek(Math.max(0, Math.min(1, (ev.clientX - r.left) / r.width)) * dur);
  }
  let touch0 = null;
  tl.addEventListener("pointerdown", (ev) => {
    if (ev.pointerType === "touch") { touch0 = { x: ev.clientX, y: ev.clientY }; return; }
    dragging = true; tl.setPointerCapture(ev.pointerId); seekFromEvent(ev);
  });
  tl.addEventListener("pointermove", (ev) => {
    if (touch0 && !dragging) {
      const dx = Math.abs(ev.clientX - touch0.x), dy = Math.abs(ev.clientY - touch0.y);
      if (dx > 8 && dx > dy) { dragging = true; try { tl.setPointerCapture(ev.pointerId); } catch (e) { /* already released */ } }
    }
    if (dragging) seekFromEvent(ev);
  });
  tl.addEventListener("pointerup", (ev) => {
    if (touch0 && !dragging && Math.abs(ev.clientX - touch0.x) < 10 && Math.abs(ev.clientY - touch0.y) < 10) seekFromEvent(ev);
    dragging = false; touch0 = null;
  });
  // hover readout of the J strip (mouse only; touch scrubs)
  tl.addEventListener("pointermove", (ev) => {
    const d = cur && SCORES[cur.id];
    if (dragging || ev.pointerType !== "mouse" || !d || !dur) return;
    const r = tl.getBoundingClientRect(), t = dur * Math.min(1, Math.max(0, (ev.clientX - r.left) / r.width));
    const i = scoreIndex(d, t);
    if (i < 0) { hideTip(); return; }
    const v = (j) => `<b>${j.toFixed(2)}</b>`;
    showTip(`${fmtTime(t)}<br>` + (d.e[i] ? "target out of view"
      : `MEMOIR <i>J</i> ${v(d.m[i])} · SAM&nbsp;3 <i>J</i> ${v(d.s[i])}`), ev);
  });
  tl.addEventListener("pointerleave", hideTip);
  tl.addEventListener("pointercancel", () => { dragging = false; touch0 = null; });
  tl.addEventListener("keydown", (ev) => {
    const step = ev.shiftKey ? 5 : 1;
    if (ev.key === "ArrowRight") { seek(video.currentTime + step); ev.preventDefault(); }
    else if (ev.key === "ArrowLeft") { seek(video.currentTime - step); ev.preventDefault(); }
    else if (ev.key === "Home") { seek(0); ev.preventDefault(); }
    else if (ev.key === "End") { seek(dur); ev.preventDefault(); }
    else if (ev.key === " ") { playing ? pause() : play(); ev.preventDefault(); }
  });

  bindSeg($("#layout"), (b) => { player.dataset.layout = b.dataset.layout; });
  bindSeg($("#speed"), (b) => { rate = +b.dataset.rate; video.playbackRate = rate; });
  // to the same moment in "Inside the memory" (it opens there by default; once loaded it listens for this event)
  $("#btn-inside").addEventListener("click", () => {
    pause();
    if (cur && cur.inside) dispatchEvent(new CustomEvent("memoir:sgm-jump", { detail: cur.inside }));
  });
  $("#btn-jump").addEventListener("click", () => {
    // the return compared on the card: the span that ends at or just before the first mark, else the longest
    const sp = (cur && cur.absent) || [], m = cur && (cur.marks || [])[0];
    const before = m ? sp.filter(([, e]) => e <= m.t + 0.05) : [];
    const a = before.length ? before[before.length - 1] : sp.slice().sort((x, y) => (y[1] - y[0]) - (x[1] - x[0]))[0];
    if (!a) return;
    seek(Math.max(0, a[1] - 1.5));
    play();
  });

  // pause when the player scrolls out of view; start downloading when it comes near
  if ("IntersectionObserver" in window) {
    new IntersectionObserver((es) => es.forEach((e) => { if (!e.isIntersecting && playing) pause(); }), { threshold: 0 }).observe(player);
    new IntersectionObserver((es) => es.forEach((e) => { inView = e.isIntersecting; if (inView) startLoad(); }),
      { rootMargin: "800px 0px" }).observe(player);
  } else { inView = true; }

  const strip = $("#clips"), prevB = $(".strip-btn.prev"), nextB = $(".strip-btn.next");
  function stripButtons() {
    prevB.hidden = strip.scrollLeft < 4;
    nextB.hidden = strip.scrollLeft + strip.clientWidth > strip.scrollWidth - 4;
  }
  prevB.addEventListener("click", () => strip.scrollBy({ left: -strip.clientWidth * 0.8, behavior: "smooth" }));
  nextB.addEventListener("click", () => strip.scrollBy({ left: strip.clientWidth * 0.8, behavior: "smooth" }));
  strip.addEventListener("scroll", stripButtons, { passive: true });
  addEventListener("resize", stripButtons);

  if (clips.length) { renderCards(); loadClip(0); stripButtons(); }
  else $("#videos").hidden = true;

  /* ============================================================ RESULT DECK */
  // One chart card at a time; a link to a card or to anything inside it opens that card.
  (() => {
    const deck = $("#deck");
    if (!deck) return;
    const tabs = $$(".deck-tabs [data-deck]", deck), panels = $$(".deck-panel", deck);
    function show(id, focus) {
      tabs.forEach((b) => {
        const on = b.dataset.deck === id;
        b.setAttribute("aria-selected", String(on)); b.tabIndex = on ? 0 : -1;
        if (on && focus) b.focus();
      });
      panels.forEach((p) => { p.hidden = p.id !== id; });
    }
    tabs.forEach((b, i) => {
      b.setAttribute("aria-controls", b.dataset.deck);
      b.addEventListener("click", () => show(b.dataset.deck));
      b.addEventListener("keydown", (e) => {
        if (e.key !== "ArrowRight" && e.key !== "ArrowLeft") return;
        show(tabs[(i + (e.key === "ArrowRight" ? 1 : tabs.length - 1)) % tabs.length].dataset.deck, true); e.preventDefault();
      });
    });
    const openFor = (id) => {
      const el = id && document.getElementById(id), p = el && el.closest(".deck-panel");
      if (!p) return false;
      show(p.id); return true;
    };
    document.addEventListener("click", (e) => {
      const a = e.target.closest('a[href^="#"]');
      if (!a || !openFor(a.getAttribute("href").slice(1))) return;
      e.preventDefault();
      if (window.memoirNavHold) window.memoirNavHold();
      deck.scrollIntoView({ behavior: matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth", block: "start" });
      history.replaceState(null, "", a.getAttribute("href"));
    });
    show(tabs[0].dataset.deck);
    if (location.hash) openFor(location.hash.slice(1));
  })();

  /* ======================================================= SMALL DISCLOSURES */
  // The player legend is open on wide screens; Proposition 1 is closed on phones; phones read the abstract's first paragraph.
  (() => {
    const wideQ = matchMedia("(min-width: 981px)"), phoneQ = matchMedia("(max-width: 640px)");
    const lgd = $(".legend-box"), prop = $(".prop");
    const set = () => { if (lgd) lgd.open = wideQ.matches; if (prop) prop.open = !phoneQ.matches; };
    set();
    [wideQ, phoneQ].forEach((q) => (q.addEventListener ? q.addEventListener("change", set) : q.addListener(set)));
    const more = $(".abs-more");
    if (more) more.addEventListener("click", () => { $("#abstract").classList.add("open"); more.setAttribute("aria-expanded", "true"); });
  })();

  /* =============================================================== SECTION NAV */
  // Shown while the reader scrolls up (looking for something), hidden while reading down and during jumps, so it never
  // takes vertical space from a figure that is being read.
  (() => {
    const nav = document.getElementById("topnav"), hero = document.getElementById("top");
    if (!nav || !hero) return;
    const links = [...nav.querySelectorAll("a[href^='#']:not(.tn-brand)")];
    const secs = links.map((a) => document.querySelector(a.getAttribute("href")));
    let lastY = scrollY, hold = 0, holdT = 0, ticking = false;
    const setShow = (v) => nav.classList.toggle("show", v);
    window.memoirNavHold = () => { hold = 1; setShow(false); clearTimeout(holdT); holdT = setTimeout(() => { hold = 0; lastY = scrollY; }, 900); };
    document.addEventListener("click", (e) => {
      const a = e.target.closest && e.target.closest("a[href^='#']");
      if (a) window.memoirNavHold();
    }, true);
    function update() {
      ticking = false;
      const y = scrollY;
      if (hold) { clearTimeout(holdT); holdT = setTimeout(() => { hold = 0; lastY = scrollY; }, 250); lastY = y; return; }
      if (y < hero.offsetTop + hero.offsetHeight) setShow(false);
      else if (y < lastY - 6) setShow(true);
      else if (y > lastY + 6) setShow(false);
      if (Math.abs(y - lastY) > 6) lastY = y;
      let k = -1;
      secs.forEach((sec, i) => { if (sec && sec.getBoundingClientRect().top < 90) k = i; });
      links.forEach((a, i) => a.classList.toggle("on", i === k));
    }
    addEventListener("scroll", () => { if (!ticking) { ticking = true; requestAnimationFrame(update); } }, { passive: true });
  })();

  /* =============================================================== GLOSSARY */
  // Any <span class="gl" data-gl="KEY"> (here or written by the 3D replay) shows its definition: hover or focus with a
  // mouse or keyboard, tap on touch screens.
  (() => {
    const G = {
      SGM: "<b>Structured Graph Memory (SGM)</b><br>Stores each frame's memory tokens as region nodes, linked by spatial, similarity and temporal edges.",
      QCGR: "<b>Query-Conditioned Graph Retrieval (QCGR)</b><br>Route, Retrieve, Read: brings long-term evidence from the graph only for the query regions that recent memory cannot support.",
      BAM: "<b>Budget-Aware Graph Memory Management (BAM)</b><br>Keeps the graph within node and token budgets by temporal validation, redundancy compaction and utility-guided eviction.",
      FGAL: "<b>Feature-guided agglomeration (FGAL)</b><br>Cuts a frame's grid of memory tokens into spatially coherent regions by merging neighbouring cells with similar features. Nothing is trained.",
      PPR: "<b>Personalized PageRank (PPR)</b><br>Spreads relevance from the seed nodes along the graph's edges, so evidence connected to a good match is retrieved with it.",
      Anchor: "<b>Anchor</b><br>A bounded summary of the older nodes evicted from one trajectory, kept so that their persistent appearance stays reachable.",
      Route: "<b>Route</b><br>Measures how stable each query region has been over the last frames; only unstable regions, such as a returning target, query the graph.",
      Seeds: "<b>Seeds</b><br>The graph nodes that best match a routed query region in the frozen memory-attention space; PPR starts from them.",
      Payload: "<b>Payload</b><br>The memory tokens handed to the frozen memory attention: the native recent memory plus what was retrieved.",
      FIFO: "<b>Short FIFO</b><br>SAM 3's window of its most recent frames; a frame leaving it enters MEMOIR's graph.",
      JF: "<b><i>J</i>&amp;<i>F</i></b><br>The standard video-segmentation score: the mean of region similarity <i>J</i> (mask IoU) and contour accuracy <i>F</i>, in percent. MOSEv2 reports <i>J</i>&amp;<i>Ḟ</i>, whose contour tolerance adapts to the object's size.",
      Native: "<b>Native memory</b><br>What SAM 3 reads on its own: the first frame and the few most recent frames where it found the target.",
    };
    const gdl = document.querySelector("#glossary dl");
    if (gdl) gdl.innerHTML = Object.keys(G).map((k) => {
      const m = G[k].match(/^<b>(.*?)<\/b><br>(.*)$/);
      return m ? `<dt>${m[1]}</dt><dd>${m[2]}</dd>` : "";
    }).join("");
    let on = null, lastPointer = "mouse";
    const show = (el) => {
      const html = G[el.dataset.gl];
      if (!html) return;
      const r = el.getBoundingClientRect();
      showTip(html, { clientX: r.left - 6, clientY: r.bottom - 8 });
      on = el;
    };
    const hide = () => { if (on) { on = null; hideTip(); } };
    const term = (t) => (t && t.closest ? t.closest(".gl[data-gl]") : null);
    document.addEventListener("pointerdown", (e) => { lastPointer = e.pointerType || "mouse"; }, true);
    document.addEventListener("pointerover", (e) => { const el = term(e.target); if (el && e.pointerType === "mouse") show(el); });
    document.addEventListener("pointerout", (e) => { const el = term(e.target); if (el && el === on && !el.contains(e.relatedTarget)) hide(); });
    document.addEventListener("focusin", (e) => { const el = term(e.target); if (el) show(el); });
    document.addEventListener("focusout", (e) => { if (on && e.target === on) hide(); });
    document.addEventListener("click", (e) => {
      const el = term(e.target);
      if (el && lastPointer !== "mouse") { if (on === el) hide(); else show(el); }
      else if (!el) hide();
    });
    addEventListener("scroll", hide, { passive: true });
  })();

  /* ================================================================= CHARTS */
  const C = { sam3: css("--c-sam3"), ours: css("--c-ours"), variant: css("--c-var"), ciw: "#eaa676", rail: "#d4ccbf" };

  function niceStep(range, target) {
    const raw = range / target, mag = Math.pow(10, Math.floor(Math.log10(raw)));
    for (const m of [1, 2, 2.5, 5, 10]) if (m * mag >= raw) return m * mag;
    return 10 * mag;
  }
  function tableHTML(head, rows) {
    return "<table><thead><tr>" + head.map((h) => `<th>${h}</th>`).join("") + "</tr></thead><tbody>" +
      rows.map((r) => "<tr>" + r.map((c) => `<td>${c}</td>`).join("") + "</tr>").join("") + "</tbody></table>";
  }

  /* ---- 1. absence / reappearance: paired dot plot (SAM 3 vs MEMOIR) ---- */
  const SPLIT = {
    names: ["SA-V val", "SA-V test", "LVOSv2 val", "MOSEv2 val"],
    sam3: { all: [81.8, 83.0, 87.9, 60.0], d: [82.6, 83.2, 67.2, 64.4], r: [61.5, 62.8, 75.4, 42.7] },
    ours: { all: [82.9, 83.5, 89.2, 62.4], d: [84.2, 84.0, 67.1, 65.2], r: [63.9, 63.6, 79.1, 46.7] },
    label: { all: "<i>J</i>&amp;<i>Ḟ</i> (all frames)", d: "<i>J</i>&amp;<i>Ḟ</i><sub>d</sub> (disappearance)", r: "<i>J</i>&amp;<i>Ḟ</i><sub>r</sub> (reappearance)" },
    note: {
      all: "Over all frames, MEMOIR leads SAM 3 on every split.",
      d: "While the target is away, both models behave alike (−0.1 to +1.6): MEMOIR does not trade false alarms for recall.",
      r: "When the target returns, MEMOIR leads on all four splits by 0.8 to 4.0 points, where historical evidence decides."
    }
  };

  function drawSplit() {
    const box = $("#chart-split"), k = segValue($("#seg-split"));
    const W = box.clientWidth || 480, narrow = W < 420;
    const L = narrow ? 76 : 92, cA = L + (narrow ? 38 : 46), cB = cA + (narrow ? 52 : 62), P0 = cB + 18, R = 46, T = 26, rowH = 44;
    const a = SPLIT.sam3[k], b = SPLIT.ours[k], d = a.map((v, i) => +(b[i] - v).toFixed(1));
    const lo = Math.min(0, ...d), hi = Math.max(0.5, ...d);
    const X = (v) => P0 + (v - lo) / (hi - lo) * (W - P0 - R);
    const H = T + SPLIT.names.length * rowH + 4;
    box.innerHTML = "";
    const s = svgEl("svg", { viewBox: `0 0 ${W} ${H}`, height: H, role: "img", "aria-label": "Gain of MEMOIR over SAM 3 per benchmark split" }, box);
    text(s, cA, 8, "SAM 3", "axis-t", "end");
    text(s, cB, 8, "+ MEMOIR", "axis-t", "end");
    text(s, P0, 8, "Δ", "axis-t", "start");
    svgEl("line", { x1: X(0), x2: X(0), y1: T - 6, y2: H - 4, stroke: "#9a9289", "stroke-width": 1.5 }, s);
    SPLIT.names.forEach((n, i) => {
      const y = T + i * rowH + rowH / 2;
      const hit = svgEl("rect", { x: 0, y: y - rowH / 2, width: W, height: rowH, class: "hit" }, s);
      text(s, 0, y, n, "row-l");
      text(s, cA, y, fmt1(a[i]), "val dim", "end");
      text(s, cB, y, fmt1(b[i]), "val", "end");
      const x0 = X(Math.min(0, d[i])), x1 = X(Math.max(0, d[i]));
      svgEl("rect", { x: x0, y: y - 8, width: Math.max(2, x1 - x0), height: 16, rx: 4, fill: d[i] >= 0 ? C.ours : C.variant }, s);
      text(s, x1 + 7, y, signed(d[i]), "val", "start");   // always right of the bar, also for a negative gain
      const html = `<b>${n}</b> · ${SPLIT.label[k]}<br>SAM 3 ${fmt1(a[i])}<br>SAM 3 + MEMOIR ${fmt1(b[i])}<br>${key(d[i] >= 0 ? C.ours : C.variant)}Δ <b>${signed(d[i])}</b>`;
      hit.addEventListener("pointermove", (e) => showTip(html, e));
      hit.addEventListener("pointerleave", hideTip);
    });
    $("#note-split").textContent = SPLIT.note[k];
    $("#table-chart-split").innerHTML = tableHTML(["Split", "SAM 3", "SAM 3 + MEMOIR", "Δ"],
      SPLIT.names.map((n, i) => [n, fmt1(a[i]), fmt1(b[i]), signed(d[i])]));
  }

  /* ---- 2. gain vs absence length / video length: point + 95% CI ---- */
  const GAIN = {
    gap: { bins: ["≤1 s", "1–2 s", "2–4 s", "4–8 s", ">8 s"], d: [1.9, 1.6, 4.0, 4.9, 8.9], lo: [-0.1, -1.1, 0.8, -1.2, 3.4], hi: [4.0, 4.6, 7.1, 10.7, 14.4],
      what: "reappearance J&F", axis: "Absence length",
      note: "Reappearance J&F gain, binned by how long the target was out of view. Beyond 8 s the whole interval is above zero (+8.9)." },
    len: { bins: ["≤10 s", "10–20 s", "20–40 s", "40–80 s", ">80 s"], d: [2.9, 1.3, 1.5, 2.6, 5.7], lo: [-0.5, 0.2, 0.1, 0.2, 2.5], hi: [6.5, 2.4, 2.9, 5.4, 9.2],
      what: "J&F", axis: "Video length",
      note: "J&F gain per video, binned by video length. Beyond 80 s the whole interval is above zero (+5.7)." }
  };

  function drawGain() {
    const box = $("#chart-gain"), g = GAIN[segValue($("#seg-gain"))];
    const W = box.clientWidth || 480, H = 260, L = 40, T = 22, B = 40, R = W < 420 ? 4 : 8;
    const lo0 = Math.min(0, ...g.lo), hi0 = Math.max(...g.hi);
    const st = niceStep(hi0 - lo0, 5);
    const lo = Math.floor(lo0 / st) * st, hi = Math.ceil(hi0 / st) * st;
    const Y = (v) => T + (hi - v) / (hi - lo) * (H - T - B);
    const bw = (W - L - R) / g.bins.length, Xc = (i) => L + bw * (i + 0.5);
    const short = bw < 70;   // phones: bin labels drop the unit, values sit above the interval
    box.innerHTML = "";
    const s = svgEl("svg", { viewBox: `0 0 ${W} ${H}`, height: H, role: "img", "aria-label": "Gain of MEMOIR over SAM 3 with 95% confidence intervals" }, box);
    for (let v = lo; v <= hi + 1e-9; v += st) {
      svgEl("line", { x1: L, x2: W - R, y1: Y(v), y2: Y(v), class: "grid" }, s);
      text(s, L - 8, Y(v), (Math.round(v * 10) / 10).toString(), "axis-t", "end");
    }
    svgEl("line", { x1: L, x2: W - R, y1: Y(0), y2: Y(0), stroke: "#9a9289", "stroke-width": 1.5, "stroke-dasharray": "4 4" }, s);
    text(s, 0, 6, "Δ " + g.what, "axis-t", "start");
    text(s, L + (W - L - R) / 2, H - 6, short ? g.axis + " (s)" : g.axis, "axis-t", "middle");
    g.bins.forEach((n, i) => {
      const x = Xc(i);
      const hit = svgEl("rect", { x: x - bw / 2, y: T - 8, width: bw, height: H - T - B + 16, class: "hit" }, s);
      svgEl("line", { x1: x, x2: x, y1: Y(g.lo[i]), y2: Y(g.hi[i]), stroke: C.ciw, "stroke-width": 2.5, "stroke-linecap": "round" }, s);
      [g.lo[i], g.hi[i]].forEach((v) => svgEl("line", { x1: x - 6, x2: x + 6, y1: Y(v), y2: Y(v), stroke: C.ciw, "stroke-width": 2.5, "stroke-linecap": "round" }, s));
      svgEl("circle", { cx: x, cy: Y(g.d[i]), r: 6.5, fill: C.ours, stroke: "#fff", "stroke-width": 2 }, s);
      if (short) text(s, x, Y(g.hi[i]) - 10, signed(g.d[i]), "val", "middle");
      else text(s, x + 10, Y(g.d[i]), signed(g.d[i]), "val", "start");
      text(s, x, H - B + 14, short ? n.replace(" s", "") : n, "row-l", "middle");
      const html = `<b>${g.axis} ${n}</b><br>Δ ${g.what}: <b>${signed(g.d[i])}</b><br>95% CI [${fmt1(g.lo[i])}, ${fmt1(g.hi[i])}]`;
      hit.addEventListener("pointermove", (e) => showTip(html, e));
      hit.addEventListener("pointerleave", hideTip);
    });
    $("#note-gain").textContent = g.note;
    $("#table-chart-gain").innerHTML = tableHTML([g.axis, "Δ " + g.what, "95% CI"],
      g.bins.map((n, i) => [n, signed(g.d[i]), `[${fmt1(g.lo[i])}, ${fmt1(g.hi[i])}]`]));
  }

  /* ---- 3. ablations: variants against the full model and SAM 3 ---- */
  const BENCH = { savval: "SA-V val", savtest: "SA-V test", lvos: "LVOSv2", mose2: "MOSEv2" };
  const MI = { all: 0, d: 1, r: 2 }, MNAME = { all: "J&Ḟ", d: "J&Ḟ (disappearance)", r: "J&Ḟ (reappearance)" };
  const FULL = { savval: [82.9, 84.2, 63.9], savtest: [83.5, 84.0, 63.6], lvos: [89.2, 67.1, 79.1], mose2: [62.4, 65.2, 46.7] };
  const BASE = { savval: [81.8, 82.6, 61.5], savtest: [83.0, 83.2, 62.8], lvos: [87.9, 67.2, 75.4], mose2: [60.0, 64.4, 42.7] };
  const ABL = [
    { g: "Memory unit", n: "Frame-level units", s: "Frame units", v: { savval: [81.8, 84.7, 60.5], savtest: [83.0, 83.9, 62.5], lvos: [88.4, 67.5, 76.7], mose2: [60.8, 64.8, 44.2] } },
    { g: "Memory unit", n: "Grid units (6×6)", s: "Grid 6×6", v: { savval: [82.4, 84.3, 62.1], savtest: [83.5, 84.0, 63.7], lvos: [88.8, 67.9, 77.9], mose2: [61.6, 63.9, 45.7] } },
    { g: "Retrieval", n: "w/o routing", s: "No routing", v: { savval: [82.7, 84.6, 62.5], savtest: [83.4, 84.3, 63.7], lvos: [88.6, 66.6, 77.5], mose2: [61.9, 63.7, 45.9] } },
    { g: "Retrieval", n: "w/o consolidation", s: "No consolidation", v: { savval: [81.9, 83.0, 62.9], savtest: [82.8, 81.9, 63.0], lvos: [87.5, 64.7, 78.0], mose2: [60.6, 61.5, 45.1] } },
    { g: "Retrieval", n: "w/o graph (similarity only)", s: "No graph", v: { savval: [80.5, 80.5, 61.1], savtest: [81.6, 79.1, 62.1], lvos: [86.0, 60.1, 77.0], mose2: [59.7, 61.3, 43.5] } },
    { g: "Retrieval", n: "similarity in place of PPR", s: "No PPR", v: { savval: [82.6, 84.3, 62.7], savtest: [82.6, 82.3, 62.4], lvos: [87.7, 65.9, 78.0], mose2: [61.1, 63.2, 45.3] } },
    { g: "Management", n: "w/o temporal validation", s: "No validation", v: { savval: [82.3, 84.1, 62.9], savtest: [83.1, 83.0, 63.8], lvos: [88.5, 66.4, 77.8], mose2: [61.9, 64.5, 45.8] } },
    { g: "Management", n: "w/o redundancy compaction", s: "No compaction", v: { savval: [82.6, 84.3, 63.1], savtest: [83.4, 84.2, 63.9], lvos: [88.8, 67.5, 78.5], mose2: [61.9, 64.3, 45.9] } },
    { g: "Management", n: "FIFO deletion (by age)", s: "Delete by age", v: { savval: [82.8, 84.4, 62.6], savtest: [82.5, 82.6, 62.0], lvos: [88.6, 66.6, 78.2], mose2: [61.8, 64.6, 45.5] } },
    { g: "Same budget, no graph", n: "SAM 3 + 5 older full frames", s: "+5 full frames", v: { savval: [81.5, 82.7, 61.1], savtest: [82.9, 83.0, 62.5], lvos: [88.6, 67.3, 77.2], mose2: [60.0, 63.3, 44.1] } }
  ];
  // Paper Table R1: other long-term memory designs, each in its SAM 3 implementation, under the same protocol
  const RIVALS = [
    { g: "Memory designs on SAM 3", n: "SAM3Long", v: { savval: [81.4, 81.0, 61.7], savtest: [83.5, 82.7, 64.5], lvos: [87.9, 64.6, 76.0], mose2: [59.3, 61.5, 44.5] } },
    { g: "Memory designs on SAM 3", n: "DAM4SAM-3", v: { savval: [79.0, 77.1, 61.9], savtest: [81.2, 81.7, 64.1], lvos: [88.2, 64.1, 76.8], mose2: [57.2, 57.3, 44.5] } },
    { g: "Memory designs on SAM 3", n: "SAMURAI-3", v: { savval: [77.4, 63.1, 63.5], savtest: [79.8, 69.5, 63.7], lvos: [87.5, 52.2, 77.8], mose2: [56.9, 45.3, 48.1] } },
    { g: "Memory designs on SAM 3", n: "SAMITE-3", v: { savval: [80.0, 69.0, 64.9], savtest: [80.8, 70.6, 65.5], lvos: [87.9, 55.2, 77.9], mose2: [54.1, 41.2, 45.7] } },
    { g: "Memory designs on SAM 3", n: "HiM2SAM-3", v: { savval: [78.9, 70.2, 62.9], savtest: [79.7, 71.4, 62.3], lvos: [84.8, 50.8, 75.8], mose2: [50.0, 38.0, 43.0] } }
  ];

  // rows against the full model and SAM 3, one benchmark and metric at a time: the ablations and Table R1
  const drawAbl = () => drawDots("abl", ABL, "variant", "Ablation variants compared with the full model and SAM 3");
  const drawRiv = () => drawDots("riv", RIVALS, "method", "Other memory designs on SAM 3 compared with MEMOIR and SAM 3");
  function drawDots(id, ABL, what, label) {
    const box = $("#chart-" + id);
    const b = segValue($(`#seg-${id}-bench`)), m = segValue($(`#seg-${id}-metric`)), mi = MI[m];
    const full = FULL[b][mi], base = BASE[b][mi];
    const W = box.clientWidth || 900, narrow = W < 560;
    // phones: short names left of the plot, one line per row (the tooltip and the table give the full names)
    const L = narrow ? 112 : 222, R = narrow ? 46 : 58, T = narrow ? 46 : 30, rowH = narrow ? 28 : 27, grpH = narrow ? 24 : 24, DX = narrow ? 40 : 50;
    const vals = ABL.map((r) => r.v[b][mi]).concat([full, base]);
    const st = niceStep(Math.max(...vals) - Math.min(...vals) + 1, 6);
    const lo = Math.floor((Math.min(...vals) - 0.4) / st) * st, hi = Math.ceil((Math.max(...vals) + 0.4) / st) * st;
    const X = (v) => L + (v - lo) / (hi - lo) * (W - L - R);
    const groups = [...new Set(ABL.map((r) => r.g))];
    const H = T + groups.length * grpH + ABL.length * rowH + 6;
    box.innerHTML = "";
    const s = svgEl("svg", { viewBox: `0 0 ${W} ${H}`, height: H, role: "img", "aria-label": label }, box);
    for (let v = lo; v <= hi + 1e-9; v += st) {
      svgEl("line", { x1: X(v), x2: X(v), y1: T - 4, y2: H - 2, class: "grid" }, s);
      text(s, X(v), T - 12, (Math.round(v * 10) / 10).toString(), "axis-t", "middle");
    }
    text(s, W - R + DX, T - 12, id === "riv" ? "Δ ours" : "Δ full", "axis-t", "end");
    // reference lines
    svgEl("line", { x1: X(base), x2: X(base), y1: T - 4, y2: H - 2, stroke: C.sam3, "stroke-width": 2, "stroke-dasharray": "5 4" }, s);
    svgEl("line", { x1: X(full), x2: X(full), y1: T - 4, y2: H - 2, stroke: C.ours, "stroke-width": 2.5 }, s);
    let y = T;
    groups.forEach((gname) => {
      text(s, 0, y + grpH / 2 + 2, gname, "grp-l");
      y += grpH;
      ABL.filter((r) => r.g === gname).forEach((r) => {
        const v = r.v[b][mi], cy = y + rowH / 2;
        const hit = svgEl("rect", { x: 0, y, width: W, height: rowH, class: "hit" }, s);
        text(s, narrow ? 4 : 12, cy, narrow ? (r.s || r.n) : r.n, narrow ? "row-l sm" : "row-l");
        svgEl("line", { x1: X(full), x2: X(v), y1: cy, y2: cy, stroke: C.rail, "stroke-width": 2.5 }, s);
        svgEl("circle", { cx: X(v), cy, r: 6, fill: C.variant, stroke: "#fff", "stroke-width": 2 }, s);
        const right = v >= full;
        text(s, X(v) + (right ? 10 : -10), cy, fmt1(v), "val dim", right ? "start" : "end");
        text(s, W - R + DX, cy, signed(v - full), "val", "end");
        const html = `<b>${r.n}</b><br>${BENCH[b]} · ${MNAME[m]}<br>${key(C.variant)}${what} ${fmt1(v)}<br>${key(C.ours)}full MEMOIR ${fmt1(full)} (Δ ${signed(v - full)})<br>${key(C.sam3)}SAM 3 ${fmt1(base)} (Δ ${signed(v - base)})`;
        hit.addEventListener("pointermove", (e) => showTip(html, e));
        hit.addEventListener("pointerleave", hideTip);
        y += rowH;
      });
    });
    // reference labels on top, pushed apart
    // reference labels: side by side on wide screens, on two lines when narrow; kept inside the plot
    const place = (x, str, y, toRight) => {
      const w = str.length * 7;
      let ax = toRight ? x + 5 : x - 5;
      if (toRight && ax + w > W) { ax = x - 5; toRight = false; }
      if (!toRight && ax - w < 0) { ax = x + 5; toRight = true; }
      text(s, ax, y, str, "val", toRight ? "start" : "end");
    };
    const fx = X(full), bx = X(base), fRight = fx >= bx;
    place(fx, "MEMOIR " + fmt1(full), 6, fRight);
    place(bx, "SAM 3 " + fmt1(base), narrow ? 22 : 6, !fRight);
    $(`#table-chart-${id}`).innerHTML = tableHTML([what[0].toUpperCase() + what.slice(1), BENCH[b] + " " + MNAME[m], "Δ vs full", "Δ vs SAM 3"],
      [["SAM 3", fmt1(base), signed(base - full), "–"], ["Full MEMOIR", fmt1(full), "–", signed(full - base)]]
        .concat(ABL.map((r) => { const v = r.v[b][mi]; return [r.n, fmt1(v), signed(v - full), signed(v - base)]; })));
  }

  /* ---- 4. memory over the longest LVOSv2 video (paper Fig. 3): two log-scale panels, shared crosshair ---- */
  const MC = window.MEMOIR_MEMCURVE;
  const compact = (v) => v >= 1e6 ? (v / 1e6).toFixed(v >= 1e7 ? 1 : 2) + "M" : v >= 1e3 ? Math.round(v / 1e3) + "k" : String(Math.round(v));
  const gbs = (v) => (v < 10 ? v.toFixed(2) : v.toFixed(1)) + " GB";
  const MEM_PANELS = [
    { key: "gpu", title: "GPU memory beyond weights and frames", lo: 0.5, hi: 100, ticks: [0.5, 1, 2, 5, 10, 20, 50, 100],
      tick: (v) => v + (v === 100 ? " GB" : ""), fmt: gbs,
      series: [["n", "variant", "no budgets"], ["m", "ours", "MEMOIR"], ["s", "sam3", "SAM 3"]] },
    { key: "tok", title: "Memory tokens stored in the graph", lo: 1e3, hi: 3e7, ticks: [1e3, 1e4, 1e5, 1e6, 1e7],
      tick: (v) => v >= 1e6 ? v / 1e6 + "M" : v / 1e3 + "k", fmt: compact,
      series: [["n", "variant", "no budgets"], ["m", "ours", "MEMOIR"]] },
  ];
  const CAP_FRAME = 67;   // first frame at which MEMOIR's graph reaches its 1,000-node cap (from the same run)
  function drawMem() {
    const box = $("#chart-mem");
    if (!MC || !box) return;
    const W = box.clientWidth || 900, two = W >= 720, gap = 40;
    const pw = two ? (W - gap) / 2 : W, ph = two ? 250 : 185;
    const H = two ? ph : 2 * ph + 24;
    const L = 46, R = two ? 92 : 86, T = 28, B = 26, n = MC.f.length, fMax = MC.f[n - 1];
    box.innerHTML = "";
    const s = svgEl("svg", { viewBox: `0 0 ${W} ${H}`, height: H, role: "img",
      "aria-label": "GPU memory and stored graph tokens over the longest LVOSv2 video for SAM 3, MEMOIR, and MEMOIR without budgets" }, box);
    const panels = MEM_PANELS.map((P, pi) => {
      const ox = two ? pi * (pw + gap) : 0, oy = two ? 0 : pi * (ph + 24);
      const x0 = ox + L, x1 = ox + pw - R, y0 = oy + T, y1 = oy + ph - B;
      const X = (f) => x0 + (f / fMax) * (x1 - x0);
      const lg = (v) => Math.log10(Math.max(P.lo, v));
      const Y = (v) => y1 - (lg(v) - lg(P.lo)) / (lg(P.hi) - lg(P.lo)) * (y1 - y0);
      const g = svgEl("g", {}, s);
      text(g, ox, oy + 8, P.title, "row-l");
      P.ticks.forEach((v) => {
        svgEl("line", { x1: x0, x2: x1, y1: Y(v), y2: Y(v), class: "grid" }, g);
        text(g, x0 - 6, Y(v), P.tick(v), "axis-t", "end");
      });
      (x1 - x0 > 320 ? [0, 500, 1000, 1500, 2000] : [0, 1000, 2000]).forEach((f) => text(g, X(f), y1 + 14, String(f), "axis-t", "middle"));
      if (P.key === "tok") text(g, x1 + 6, y1 + 14, "frame", "axis-t");   // GPU panel: SAM 3's end label sits there
      if (P.key === "tok") {
        svgEl("line", { x1: X(CAP_FRAME), x2: X(CAP_FRAME), y1: y0, y2: y1, stroke: "#b9b2a6", "stroke-dasharray": "2 3" }, g);
        text(g, X(CAP_FRAME) + 5, y0 + 6, "node cap reached", "axis-t");
      }
      const ends = [];
      P.series.forEach(([k, c, name]) => {
        const v = MC[P.key][k];
        let d = "";
        for (let i = 0; i < n; i++) d += (i ? "L" : "M") + X(MC.f[i]).toFixed(1) + " " + Y(v[i]).toFixed(1);
        svgEl("path", { d, fill: "none", stroke: C[c], "stroke-width": k === "m" ? 2.2 : 2, "stroke-linejoin": "round",
          "stroke-dasharray": k === "s" ? "5 4" : "none" }, g);
        ends.push({ y: Y(v[n - 1]), str: P.fmt(v[n - 1]), name });
      });
      ends.sort((a, b) => a.y - b.y);                           // direct end labels, nudged apart
      for (let i = 1; i < ends.length; i++) if (ends[i].y - ends[i - 1].y < 26) ends[i].y = ends[i - 1].y + 26;
      ends.forEach((e) => { text(g, x1 + 6, e.y - 6, e.str, "val"); text(g, x1 + 6, e.y + 8, e.name, "axis-t"); });
      const cross = svgEl("line", { y1: y0, y2: y1, stroke: "rgba(40,36,32,.45)", visibility: "hidden" }, g);
      const dots = P.series.map(([k, c]) => svgEl("circle", { r: 4, fill: C[c], stroke: "#fff", "stroke-width": 2, visibility: "hidden" }, g));
      const hit = svgEl("rect", { x: x0, y: y0, width: x1 - x0, height: y1 - y0, fill: "transparent" }, g);
      return { P, X, Y, x0, x1, cross, dots, hit };
    });
    const show = (i, ev) => {
      panels.forEach(({ P, X, Y, cross, dots }) => {
        const x = X(MC.f[i]);
        cross.setAttribute("x1", x); cross.setAttribute("x2", x); cross.setAttribute("visibility", "visible");
        P.series.forEach(([k], j) => { dots[j].setAttribute("cx", x); dots[j].setAttribute("cy", Y(MC[P.key][k][i])); dots[j].setAttribute("visibility", "visible"); });
      });
      showTip(`<b>Frame ${MC.f[i]}</b> · GPU memory, graph tokens<br>` +
        `${key(C.ours)}MEMOIR <b>${gbs(MC.gpu.m[i])}</b> · ${compact(MC.tok.m[i])}<br>` +
        `${key(C.sam3)}SAM&nbsp;3 <b>${gbs(MC.gpu.s[i])}</b><br>` +
        `${key(C.variant)}No budgets <b>${gbs(MC.gpu.n[i])}</b> · ${compact(MC.tok.n[i])}`, ev);
    };
    const hide = () => { panels.forEach(({ cross, dots }) => [cross, ...dots].forEach((e) => e.setAttribute("visibility", "hidden"))); hideTip(); };
    panels.forEach(({ hit, x0, x1 }) => {
      hit.addEventListener("pointermove", (ev) => {
        const r = hit.getBoundingClientRect(), f = fMax * Math.min(1, Math.max(0, (ev.clientX - r.left) / r.width));
        let i = 0; while (i < n - 1 && MC.f[i + 1] <= f) i++;
        show(i, ev);
      });
      hit.addEventListener("pointerleave", hide);
    });
    const rows = [0, 67, 250, 500, 1000, 1500, 2000, fMax].map((f) => MC.f.reduce((b, x, i) => Math.abs(x - f) < Math.abs(MC.f[b] - f) ? i : b, 0));
    // phones: two narrower tables (GPU memory, graph tokens) instead of one six-column table
    $("#table-chart-mem").innerHTML = W < 560
      ? `<p class="table-cap">GPU memory beyond weights and frames</p>` +
        tableHTML(["Frame", "SAM 3", "MEMOIR", "no budgets"], rows.map((i) => [MC.f[i], gbs(MC.gpu.s[i]), gbs(MC.gpu.m[i]), gbs(MC.gpu.n[i])])) +
        `<p class="table-cap">Memory tokens stored in the graph</p>` +
        tableHTML(["Frame", "MEMOIR", "no budgets"], rows.map((i) => [MC.f[i], compact(MC.tok.m[i]), compact(MC.tok.n[i])]))
      : tableHTML(["Frame", "GPU, SAM 3", "GPU, MEMOIR", "GPU, no budgets", "Graph tokens, MEMOIR", "Graph tokens, no budgets"],
        rows.map((i) => [MC.f[i], gbs(MC.gpu.s[i]), gbs(MC.gpu.m[i]), gbs(MC.gpu.n[i]), compact(MC.tok.m[i]), compact(MC.tok.n[i])]));
  }

  const charts = { "chart-split": drawSplit, "chart-gain": drawGain, "chart-abl": drawAbl, "chart-riv": drawRiv, "chart-mem": drawMem };
  bindSeg($("#seg-split"), drawSplit);
  bindSeg($("#seg-base"), () => {            // results table: MEMOIR on SAM 3 (Table 1) or on SAM 2.1 (Table 11)
    const k = segValue($("#seg-base"));
    $("#tb-sam3").hidden = k !== "sam3";
    $("#tb-sam21").hidden = $("#note-sam21").hidden = k !== "sam21";
  });
  bindSeg($("#seg-gain"), drawGain);
  bindSeg($("#seg-abl-bench"), drawAbl);
  bindSeg($("#seg-abl-metric"), drawAbl);
  bindSeg($("#seg-riv-bench"), drawRiv);
  bindSeg($("#seg-riv-metric"), drawRiv);
  $$(".table-toggle").forEach((btn) => btn.addEventListener("click", () => {
    const t = $("#table-" + btn.dataset.for);
    t.hidden = !t.hidden;
    btn.textContent = t.hidden ? "Show as table" : "Hide table";
  }));

  const widths = {};
  function drawAll() { Object.keys(charts).forEach((id) => { widths[id] = $("#" + id).clientWidth; charts[id](); }); }
  drawAll();
  if ("ResizeObserver" in window) {
    const ro = new ResizeObserver((es) => es.forEach((e) => {
      const id = e.target.id, w = e.target.clientWidth;
      if (Math.abs(w - (widths[id] || 0)) > 2) { widths[id] = w; charts[id](); }
    }));
    Object.keys(charts).forEach((id) => ro.observe($("#" + id)));
  } else addEventListener("resize", drawAll);
  if (document.fonts && document.fonts.ready) document.fonts.ready.then(drawAll);
})();
