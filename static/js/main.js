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
    const img = e.target.closest("img[data-zoom]");
    if (!img) return;
    lb.querySelector("img").src = img.currentSrc || img.src;
    lb.querySelector("img").alt = img.alt;
    const cap = img.closest("figure") && img.closest("figure").querySelector("figcaption b");
    lb.querySelector("p").textContent = cap ? cap.textContent : "";
    lb.hidden = false;
  });
  lb.addEventListener("click", () => { lb.hidden = true; });
  document.addEventListener("keydown", (e) => { if (e.key === "Escape") lb.hidden = true; });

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
    const SLIDE_OF = [0, 1, 2, 1];          // step -> slide: SGM (1) and BAM (3) share the memory figure
    const slides = $$(".mcar-slide", car), dots = $$(".mcar-dots [data-go]", car), steps = $$(".steps [data-go]", car);
    const wide = matchMedia("(min-width: 981px)");   // figure beside the steps
    let cur = 0;
    function go(i, focusIn) {
      cur = (i + 4) % 4;
      slides.forEach((s) => {
        const on = +s.dataset.slide === SLIDE_OF[cur];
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
    }
    car.addEventListener("click", (e) => {
      const b = e.target.closest("[data-go]");
      if (!b) return;
      go(+b.dataset.go);
      // narrow screens: the figure is above the step list; bring it back into view if it scrolled away
      if (!wide.matches && b.classList.contains("step") && view.getBoundingClientRect().top < 0)
        view.scrollIntoView({ behavior: matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth", block: "start" });
    });
    [dots, steps].forEach((list) => list.forEach((b) => b.addEventListener("keydown", (e) => {
      if (e.key === "ArrowRight" || e.key === "ArrowLeft") { go(cur + (e.key === "ArrowRight" ? 1 : -1), list); e.preventDefault(); }
    })));
    const view = $(".mcar-view", car);
    // Wide screens (figure beside the steps): as tall as the tallest slide, so switching never moves the page.
    // Narrow screens: the active slide's height (animated by CSS).
    function fit() {
      const h = wide.matches ? Math.max(...slides.map((x) => x.offsetHeight))
        : (slides.find((x) => +x.dataset.slide === SLIDE_OF[cur]) || slides[0]).offsetHeight;
      view.style.height = h + "px";
    }
    wide.addEventListener ? wide.addEventListener("change", fit) : wide.addListener(fit);
    if ("ResizeObserver" in window) { const ro = new ResizeObserver(fit); slides.forEach((s) => ro.observe(s)); }
    else addEventListener("resize", fit);
    // swipe on touch screens
    let x0 = null;
    view.addEventListener("touchstart", (e) => { x0 = e.touches[0].clientX; }, { passive: true });
    view.addEventListener("touchend", (e) => {
      if (x0 == null) return;
      const dx = e.changedTouches[0].clientX - x0; x0 = null;
      if (Math.abs(dx) > 50) go(cur + (dx < 0 ? 1 : -1));
    });
    go(0);
  })();

  /* =========================================================== VIDEO PLAYER */
  const clips = window.MEMOIR_CLIPS || [];
  const player = $("#player"), stage = $(".stage", player), video = $("video", stage);
  const sides = ["sam3", "memoir"];
  const GAP = 12;   // px between the two panels inside each video (tools/render_comparison.py GAP)
  const btnPlay = $("#btn-play"), tl = $("#timeline"), status = $("#status");
  const fillEl = $("#tl-fill"), headEl = $("#tl-head"), tCur = $("#t-cur");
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
        (sp !== 1 ? `<span class="chip">${sp}× speed</span>` : "") +
        (m ? `<span class="chip j"><i>J</i> ${m.sam3.toFixed(2)} → <b>${m.memoir.toFixed(2)}</b></span>` : "") +
        `</div>`;
      $(".t", b).textContent = c.title;
      if (c.desc) $(".d", b).textContent = c.desc;
      $(".chip", b).textContent = c.dataset || "";
      b.addEventListener("click", () => loadClip(i));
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
    tl.setAttribute("aria-valuemax", dur.toFixed(1));
    $("#t-dur").textContent = fmtTime(dur);
  }

  const SCORES = window.MEMOIR_SCORES || {};
  function liveScores(t) {
    const d = cur && SCORES[cur.id];
    let lo = -1;
    if (d && d.t.length && t >= d.t[0] - 1e-3) {
      let hi = d.t.length - 1; lo = 0;          // last scored frame at or before t
      while (lo < hi) { const mid = (lo + hi + 1) >> 1; if (d.t[mid] <= t + 1e-3) lo = mid; else hi = mid - 1; }
    }
    sides.forEach((s) => {
      if (lo < 0) { setHTML(scoreEl[s], ""); return; }
      const j = (s === "sam3" ? d.s : d.m)[lo];
      setHTML(scoreEl[s], d.e[lo]
        ? (j >= 0.5 ? `no target <span class="ok">✓ empty</span>` : `no target <span class="bad">✗ false mask</span>`)
        : `<i>J</i> <span class="${j >= 0.7 ? "ok" : j >= 0.4 ? "mid" : "bad"}">${j.toFixed(2)}</span>`);
    });
  }

  let lastP = -1;
  function updateUI(t) {
    const p = dur ? Math.min(1, t / dur) : 0;
    if (Math.abs(p - lastP) > 1e-4) {           // transform: no layout work per frame
      lastP = p;
      fillEl.style.transform = `scaleX(${p})`;
      headEl.style.left = p * 100 + "%";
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
  tl.addEventListener("pointerdown", (ev) => { dragging = true; tl.setPointerCapture(ev.pointerId); seekFromEvent(ev); });
  tl.addEventListener("pointermove", (ev) => { if (dragging) seekFromEvent(ev); });
  tl.addEventListener("pointerup", () => { dragging = false; });
  tl.addEventListener("pointercancel", () => { dragging = false; });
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
  $("#btn-jump").addEventListener("click", () => {
    const a = cur && (cur.absent || [])[0];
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
    const W = box.clientWidth || 480, H = 260, L = 40, R = 8, T = 22, B = 40;
    const lo0 = Math.min(0, ...g.lo), hi0 = Math.max(...g.hi);
    const st = niceStep(hi0 - lo0, 5);
    const lo = Math.floor(lo0 / st) * st, hi = Math.ceil(hi0 / st) * st;
    const Y = (v) => T + (hi - v) / (hi - lo) * (H - T - B);
    const bw = (W - L - R) / g.bins.length, Xc = (i) => L + bw * (i + 0.5);
    box.innerHTML = "";
    const s = svgEl("svg", { viewBox: `0 0 ${W} ${H}`, height: H, role: "img", "aria-label": "Gain of MEMOIR over SAM 3 with 95% confidence intervals" }, box);
    for (let v = lo; v <= hi + 1e-9; v += st) {
      svgEl("line", { x1: L, x2: W - R, y1: Y(v), y2: Y(v), class: "grid" }, s);
      text(s, L - 8, Y(v), (Math.round(v * 10) / 10).toString(), "axis-t", "end");
    }
    svgEl("line", { x1: L, x2: W - R, y1: Y(0), y2: Y(0), stroke: "#9a9289", "stroke-width": 1.5, "stroke-dasharray": "4 4" }, s);
    text(s, 0, 6, "Δ " + g.what, "axis-t", "start");
    text(s, L + (W - L - R) / 2, H - 6, g.axis, "axis-t", "middle");
    g.bins.forEach((n, i) => {
      const x = Xc(i);
      const hit = svgEl("rect", { x: x - bw / 2, y: T - 8, width: bw, height: H - T - B + 16, class: "hit" }, s);
      svgEl("line", { x1: x, x2: x, y1: Y(g.lo[i]), y2: Y(g.hi[i]), stroke: C.ciw, "stroke-width": 2.5, "stroke-linecap": "round" }, s);
      [g.lo[i], g.hi[i]].forEach((v) => svgEl("line", { x1: x - 6, x2: x + 6, y1: Y(v), y2: Y(v), stroke: C.ciw, "stroke-width": 2.5, "stroke-linecap": "round" }, s));
      svgEl("circle", { cx: x, cy: Y(g.d[i]), r: 6.5, fill: C.ours, stroke: "#fff", "stroke-width": 2 }, s);
      text(s, x + 10, Y(g.d[i]), signed(g.d[i]), "val", "start");
      text(s, x, H - B + 14, n, "row-l", "middle");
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
    { g: "Memory unit", n: "Frame-level units", v: { savval: [81.8, 84.7, 60.5], savtest: [83.0, 83.9, 62.5], lvos: [88.4, 67.5, 76.7], mose2: [60.8, 64.8, 44.2] } },
    { g: "Memory unit", n: "Grid units (6×6)", v: { savval: [82.4, 84.3, 62.1], savtest: [83.5, 84.0, 63.7], lvos: [88.8, 67.9, 77.9], mose2: [61.6, 63.9, 45.7] } },
    { g: "Retrieval", n: "w/o routing", v: { savval: [82.7, 84.6, 62.5], savtest: [83.4, 84.3, 63.7], lvos: [88.6, 66.6, 77.5], mose2: [61.9, 63.7, 45.9] } },
    { g: "Retrieval", n: "w/o consolidation", v: { savval: [81.9, 83.0, 62.9], savtest: [82.8, 81.9, 63.0], lvos: [87.5, 64.7, 78.0], mose2: [60.6, 61.5, 45.1] } },
    { g: "Retrieval", n: "w/o graph (similarity only)", v: { savval: [80.5, 80.5, 61.1], savtest: [81.6, 79.1, 62.1], lvos: [86.0, 60.1, 77.0], mose2: [59.7, 61.3, 43.5] } },
    { g: "Management", n: "w/o temporal validation", v: { savval: [82.3, 84.1, 62.9], savtest: [83.1, 83.0, 63.8], lvos: [88.5, 66.4, 77.8], mose2: [61.9, 64.5, 45.8] } },
    { g: "Management", n: "w/o redundancy compaction", v: { savval: [82.6, 84.3, 63.1], savtest: [83.4, 84.2, 63.9], lvos: [88.8, 67.5, 78.5], mose2: [61.9, 64.3, 45.9] } },
    { g: "Management", n: "FIFO deletion (by age)", v: { savval: [82.8, 84.4, 62.6], savtest: [82.5, 82.6, 62.0], lvos: [88.6, 66.6, 78.2], mose2: [61.8, 64.6, 45.5] } }
  ];

  function drawAbl() {
    const box = $("#chart-abl");
    const b = segValue($("#seg-abl-bench")), m = segValue($("#seg-abl-metric")), mi = MI[m];
    const full = FULL[b][mi], base = BASE[b][mi];
    const W = box.clientWidth || 900, narrow = W < 560;
    const L = narrow ? 12 : 210, R = 58, T = narrow ? 46 : 30, rowH = narrow ? 44 : 30, grpH = 26;
    const vals = ABL.map((r) => r.v[b][mi]).concat([full, base]);
    const st = niceStep(Math.max(...vals) - Math.min(...vals) + 1, 6);
    const lo = Math.floor((Math.min(...vals) - 0.4) / st) * st, hi = Math.ceil((Math.max(...vals) + 0.4) / st) * st;
    const X = (v) => L + (v - lo) / (hi - lo) * (W - L - R);
    const groups = [...new Set(ABL.map((r) => r.g))];
    const H = T + groups.length * grpH + ABL.length * rowH + 6;
    box.innerHTML = "";
    const s = svgEl("svg", { viewBox: `0 0 ${W} ${H}`, height: H, role: "img", "aria-label": "Ablation variants compared with the full model and SAM 3" }, box);
    for (let v = lo; v <= hi + 1e-9; v += st) {
      svgEl("line", { x1: X(v), x2: X(v), y1: T - 4, y2: H - 2, class: "grid" }, s);
      text(s, X(v), T - 12, (Math.round(v * 10) / 10).toString(), "axis-t", "middle");
    }
    text(s, W - R + 50, T - 12, "Δ full", "axis-t", "end");
    // reference lines
    svgEl("line", { x1: X(base), x2: X(base), y1: T - 4, y2: H - 2, stroke: C.sam3, "stroke-width": 2, "stroke-dasharray": "5 4" }, s);
    svgEl("line", { x1: X(full), x2: X(full), y1: T - 4, y2: H - 2, stroke: C.ours, "stroke-width": 2.5 }, s);
    let y = T;
    groups.forEach((gname) => {
      text(s, 0, y + grpH / 2 + 2, gname, "grp-l");
      y += grpH;
      ABL.filter((r) => r.g === gname).forEach((r) => {
        const v = r.v[b][mi], cy = narrow ? y + 31 : y + rowH / 2;
        const hit = svgEl("rect", { x: 0, y, width: W, height: rowH, class: "hit" }, s);
        text(s, 12, narrow ? y + 11 : cy, r.n, "row-l");
        svgEl("line", { x1: X(full), x2: X(v), y1: cy, y2: cy, stroke: C.rail, "stroke-width": 2.5 }, s);
        svgEl("circle", { cx: X(v), cy, r: 6, fill: C.variant, stroke: "#fff", "stroke-width": 2 }, s);
        const right = v >= full;
        text(s, X(v) + (right ? 10 : -10), cy, fmt1(v), "val dim", right ? "start" : "end");
        text(s, W - R + 50, cy, signed(v - full), "val", "end");
        const html = `<b>${r.n}</b><br>${BENCH[b]} · ${MNAME[m]}<br>${key(C.variant)}variant ${fmt1(v)}<br>${key(C.ours)}full MEMOIR ${fmt1(full)} (Δ ${signed(v - full)})<br>${key(C.sam3)}SAM 3 ${fmt1(base)} (Δ ${signed(v - base)})`;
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
    $("#table-chart-abl").innerHTML = tableHTML(["Variant", BENCH[b] + " " + MNAME[m], "Δ vs full", "Δ vs SAM 3"],
      [["SAM 3", fmt1(base), signed(base - full), "–"], ["Full MEMOIR", fmt1(full), "–", signed(full - base)]]
        .concat(ABL.map((r) => { const v = r.v[b][mi]; return [r.n, fmt1(v), signed(v - full), signed(v - base)]; })));
  }

  const charts = { "chart-split": drawSplit, "chart-gain": drawGain, "chart-abl": drawAbl };
  bindSeg($("#seg-split"), drawSplit);
  bindSeg($("#seg-gain"), drawGain);
  bindSeg($("#seg-abl-bench"), drawAbl);
  bindSeg($("#seg-abl-metric"), drawAbl);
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
