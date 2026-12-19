// 3D view of the Structured Graph Memory: frames stacked along a time axis, nodes at region centroids.
// The app sets target sizes / colours / opacities; this module only draws and animates towards them.
// Rendering is on demand: a frame is drawn only when something changed, and frames keep coming only while
// a transition, a camera move, a layout change or orbit damping is in progress.
import * as THREE from "../vendor/three.module.min.js";
import { OrbitControls } from "../vendor/OrbitControls.js";

export const GEO = { PW: 3.2, PH: 1.8, ANCHOR_GAP: 1.4, LENGTH: 21 };   // PW / PH follow the video aspect
const BG = 0xfaf8f4;

// mark only the first n items of an attribute for upload (the rest of the buffer is outside the draw range)
function upload(attr, n) {
  if (n <= 0) return;                   // nothing drawn from it
  attr.clearUpdateRanges();
  attr.addUpdateRange(0, n * attr.itemSize);
  attr.needsUpdate = true;
}

export function createView(host, opts) {
  const reduce = opts.reducedMotion;
  const index = opts.index;
  const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: false, powerPreference: "high-performance" });
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
  renderer.setClearColor(BG, 1);
  renderer.domElement.className = "sgm-gl";
  renderer.domElement.setAttribute("aria-hidden", "true");
  host.appendChild(renderer.domElement);
  const labelsEl = document.createElement("div");
  labelsEl.className = "sgm-labels";
  host.appendChild(labelsEl);

  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(32, 1, 0.05, 600);
  scene.add(new THREE.HemisphereLight(0xffffff, 0xd9d2c6, 2.1));
  const sun = new THREE.DirectionalLight(0xffffff, 1.3);
  sun.position.set(4, 8, 6);
  scene.add(sun);

  const controls = new OrbitControls(camera, renderer.domElement);
  controls.enableDamping = !reduce;
  controls.dampingFactor = 0.12;
  controls.screenSpacePanning = true;
  controls.minDistance = 0.8;
  controls.maxDistance = 220;
  controls.zoomSpeed = 0.9;

  // Touch: one finger scrolls the page (touch-action: pan-y; it does nothing to the graph, which would otherwise tilt
  // with every scroll before the browser takes the gesture over); two fingers turn the graph and pinch to zoom. While
  // a finger is down the canvas takes no page panning, so a two-finger drag turns the graph rather than the page.
  const cvs = renderer.domElement;
  controls.touches = { ONE: null, TWO: THREE.TOUCH.DOLLY_ROTATE };
  cvs.style.touchAction = "pan-y";
  cvs.addEventListener("touchstart", (e) => {
    cvs.style.touchAction = "none";
    if (e.touches.length > 1) e.preventDefault();     // a second finger: the gesture is the graph's, not a page scroll
  }, { passive: false });
  const touchesOff = (e) => { if (!e.touches.length) cvs.style.touchAction = "pan-y"; };
  cvs.addEventListener("touchend", touchesOff, { passive: true });
  cvs.addEventListener("touchcancel", touchesOff, { passive: true });
  // Mouse wheel: zooms once the view has been clicked or dragged (until the pointer leaves it), or with Ctrl / Cmd held
  // (a trackpad pinch sends Ctrl + wheel); otherwise the wheel scrolls the page, so a reader scrolling past is not caught.
  let engaged = false;
  cvs.addEventListener("pointerdown", (e) => { if (e.pointerType === "mouse") engaged = true; });
  cvs.addEventListener("pointerleave", (e) => { if (e.pointerType === "mouse") engaged = false; });
  host.addEventListener("wheel", (e) => {
    if (engaged || e.ctrlKey || e.metaKey) return;
    e.stopPropagation();             // never reaches OrbitControls, which would cancel the page scroll
    opts.onWheelPass?.();
  }, { capture: true, passive: true });

  // ----------------------------------------------------------------- layout (time spacing, node spread)
  const nFrames = index.num_frames;
  {
    const ar = index.hw[1] / index.hw[0];         // width / height
    if (ar >= 1) { GEO.PW = 3.2; GEO.PH = 3.2 / ar; } else { GEO.PH = 3.2; GEO.PW = 3.2 * ar; }
  }
  const baseDX = Math.min(0.2, Math.max(0.03, GEO.LENGTH / Math.max(1, nFrames - 1)));
  const lay = { time: 1, spread: 1, images: 1 }, layT = { time: 1, spread: 1, images: 1 };
  let DX = baseDX, SP = 1, X0 = ((nFrames - 1) * DX) / 2;
  const X = (f) => f * DX - X0;                     // time axis, centred
  const AX = () => X(0) - GEO.ANCHOR_GAP * Math.max(1, SP);
  const YofCy = (cy) => (0.5 - cy) * GEO.PH * SP;   // image rows grow downwards
  const ZofCx = (cx) => (0.5 - cx) * GEO.PW * SP;   // seen from +X, screen-right is -Z
  const applyLay = () => { DX = baseDX * lay.time; SP = lay.spread; X0 = ((nFrames - 1) * DX) / 2; };
  const rect = (x, s) => {                          // 8 points (4 segments) of a frame rectangle at x
    const h = (GEO.PH / 2) * s, w = (GEO.PW / 2) * s;
    return [[x, h, w], [x, h, -w], [x, h, -w], [x, -h, -w], [x, -h, -w], [x, -h, w], [x, -h, w], [x, h, w]];
  };

  // ----------------------------------------------------------------- frame planes (one mesh, LOD)
  // Only every `stride`-th frame has a thumbnail in the atlas; the others are drawn as faint outlines
  // by the app (planeAlpha of an untextured frame is ignored).
  const A = index.atlas;
  const stride = A.stride || 1, tiles = A.tiles || nFrames;
  const hasTex = new Uint8Array(nFrames);
  for (let f = 0; f < nFrames; f += stride) if (f / stride < tiles) hasTex[f] = 1;
  const planePos = new Float32Array(nFrames * 4 * 3), planeUV = new Float32Array(nFrames * 4 * 2);
  const planeCol = new Float32Array(nFrames * 4 * 4).fill(1);
  const planeAlphaCur = new Float32Array(nFrames), planeAlphaTgt = new Float32Array(nFrames);
  let atlasTex = null;
  const planeGeo = new THREE.BufferGeometry();
  {
    const idx = new Uint32Array(nFrames * 6);
    for (let f = 0; f < nFrames; f++) {
      const ti = hasTex[f] ? f / stride : 0;
      const c = ti % A.cols, r = Math.floor(ti / A.cols);
      const u0 = (c * A.tw + 0.5) / A.w, u1 = ((c + 1) * A.tw - 0.5) / A.w;
      const v0 = 1 - (r * A.th + 0.5) / A.h, v1 = 1 - ((r + 1) * A.th - 0.5) / A.h;
      planeUV.set([u0, v0, u1, v0, u1, v1, u0, v1], f * 8);
      for (let k = 0; k < 4; k++) planeCol[(f * 4 + k) * 4 + 3] = 0;
      idx.set([f * 4, f * 4 + 1, f * 4 + 2, f * 4, f * 4 + 2, f * 4 + 3], f * 6);
    }
    planeGeo.setAttribute("position", new THREE.BufferAttribute(planePos, 3).setUsage(THREE.DynamicDrawUsage));
    planeGeo.setAttribute("uv", new THREE.BufferAttribute(planeUV, 2));
    planeGeo.setAttribute("color", new THREE.BufferAttribute(planeCol, 4).setUsage(THREE.DynamicDrawUsage));
    planeGeo.setIndex(new THREE.BufferAttribute(idx, 1));
  }
  // a 1x1 placeholder keeps the shader variant fixed until the real textures arrive (no recompiling later)
  const blank = new THREE.DataTexture(new Uint8Array([250, 248, 244, 255]), 1, 1);
  blank.needsUpdate = true;
  const planeMat = new THREE.MeshBasicMaterial({ vertexColors: true, transparent: true, side: THREE.DoubleSide, depthWrite: false, map: blank });
  const planes = new THREE.Mesh(planeGeo, planeMat);
  planes.renderOrder = 0;
  planes.frustumCulled = false;
  scene.add(planes);
  new THREE.TextureLoader().load(opts.atlasUrl, (tex) => {
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.anisotropy = Math.min(4, renderer.capabilities.getMaxAnisotropy());
    atlasTex = tex;
    planeMat.map = tex;
    kick();
  });
  // the frame shown in the 2D panel, drawn at full resolution on its plane
  const fpMat = new THREE.MeshBasicMaterial({ transparent: true, opacity: 0.92, side: THREE.DoubleSide, depthWrite: false, map: blank });
  const focusPlane = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), fpMat);
  focusPlane.rotation.y = Math.PI / 2;
  focusPlane.visible = false;
  focusPlane.renderOrder = 1;
  scene.add(focusPlane);
  let fpF = -1, fpImg = null, fpTex = null;
  function layoutFocus() {
    if (fpF < 0) return;
    focusPlane.position.set(X(fpF), 0, 0);
    focusPlane.scale.set(GEO.PW * SP, GEO.PH * SP, 1);
  }
  function setFocusImage(f, img) {
    const ok = f != null && img && img.complete && img.naturalWidth;
    if (!ok) { if (focusPlane.visible) { focusPlane.visible = false; kick(); } return; }
    if (f === fpF && img === fpImg && focusPlane.visible) return;
    if (img !== fpImg) {
      if (fpTex) fpTex.dispose();
      fpTex = new THREE.Texture(img);
      fpTex.colorSpace = THREE.SRGBColorSpace;
      fpTex.needsUpdate = true;
      fpMat.map = fpTex;
      fpImg = img;
    }
    fpF = f;
    layoutFocus();
    focusPlane.visible = true;
    kick();
  }
  function layoutPlanes() {
    const h = (GEO.PH / 2) * SP, w = (GEO.PW / 2) * SP;
    for (let f = 0; f < nFrames; f++) {
      const x = X(f);
      planePos.set([x, h, w, x, h, -w, x, -h, -w, x, -h, w], f * 12);
    }
    planeGeo.attributes.position.needsUpdate = true;
  }
  function writePlaneAlpha() {
    for (let f = 0; f < nFrames; f++) {
      const a = hasTex[f] ? planeAlphaCur[f] * lay.images : 0;
      for (let k = 0; k < 4; k++) planeCol[(f * 4 + k) * 4 + 3] = a;
    }
    planeGeo.attributes.color.needsUpdate = true;
  }

  const outlines = new THREE.LineSegments(new THREE.BufferGeometry(),
    new THREE.LineBasicMaterial({ vertexColors: true, transparent: true, depthWrite: false }));
  outlines.renderOrder = 1;
  outlines.frustumCulled = false;
  scene.add(outlines);
  let outlineList = [];
  function buildOutlines() {
    const n = outlineList.length;
    const pos = new Float32Array(n * 8 * 3), col = new Float32Array(n * 8 * 4);
    const tmp = new THREE.Color();
    for (let i = 0; i < n; i++) {
      const [f, hex, a, s] = outlineList[i];
      const P = rect(f === "anchor" ? AX() : X(f), SP * (s || 1));
      tmp.set(hex);
      for (let k = 0; k < 8; k++) {
        pos.set(P[k], (i * 8 + k) * 3);
        col.set([tmp.r, tmp.g, tmp.b, a], (i * 8 + k) * 4);
      }
    }
    outlines.geometry.dispose();
    const g = new THREE.BufferGeometry();
    g.setAttribute("position", new THREE.BufferAttribute(pos, 3));
    g.setAttribute("color", new THREE.BufferAttribute(col, 4));
    outlines.geometry = g;
  }
  // anchor bank (dashed) and time axis
  const anchorBank = new THREE.LineSegments(new THREE.BufferGeometry(),
    new THREE.LineDashedMaterial({ color: 0x1f4ea8, dashSize: 0.08, gapSize: 0.06, transparent: true, opacity: 0.45 }));
  scene.add(anchorBank);
  const axis = new THREE.Line(new THREE.BufferGeometry(), new THREE.LineBasicMaterial({ color: 0x9a948a }));
  scene.add(axis);
  function layoutStatic() {
    anchorBank.geometry.dispose();
    anchorBank.geometry = new THREE.BufferGeometry().setFromPoints(rect(AX(), SP).map((p) => new THREE.Vector3(...p)));
    anchorBank.computeLineDistances();
    const h = (GEO.PH / 2) * SP, w = (GEO.PW / 2) * SP;
    axis.geometry.dispose();
    axis.geometry = new THREE.BufferGeometry().setFromPoints([new THREE.Vector3(X(0) - 0.1, -h - 0.12, w), new THREE.Vector3(X(nFrames - 1) + 0.25, -h - 0.12, w)]);
  }

  // ----------------------------------------------------------------- "SAM 3 reads now"
  // The frames SAM 3's native memory reads at the current frame (given by the app): a translucent green card on each
  // plane, a double outline, and one label at the largest group of them.
  const S3 = 0x3f7a30;
  const s3Fill = new THREE.Mesh(new THREE.BufferGeometry(),
    new THREE.MeshBasicMaterial({ color: S3, transparent: true, opacity: 0.16, side: THREE.DoubleSide, depthWrite: false }));
  s3Fill.renderOrder = 1;
  s3Fill.frustumCulled = false;
  const s3Line = new THREE.LineSegments(new THREE.BufferGeometry(),
    new THREE.LineBasicMaterial({ color: S3, transparent: true, opacity: 0.95, depthWrite: false }));
  s3Line.renderOrder = 1;
  s3Line.frustumCulled = false;
  scene.add(s3Fill, s3Line);
  let s3List = [], s3Key = "", s3On = true, s3At = -1;
  function buildSam3() {
    const n = s3List.length, h = GEO.PH / 2 * SP, w = GEO.PW / 2 * SP;
    const fp = new Float32Array(n * 18), lp = [];
    s3List.forEach((f, i) => {
      const x = X(f);
      fp.set([x, h, w, x, h, -w, x, -h, -w, x, h, w, x, -h, -w, x, -h, w], i * 18);
      for (const s of [1, 1.06]) for (const p of rect(x, SP * s)) lp.push(...p);
    });
    s3Fill.geometry.dispose();
    s3Fill.geometry = new THREE.BufferGeometry();
    s3Fill.geometry.setAttribute("position", new THREE.BufferAttribute(fp, 3));
    s3Line.geometry.dispose();
    s3Line.geometry = new THREE.BufferGeometry();
    s3Line.geometry.setAttribute("position", new THREE.BufferAttribute(new Float32Array(lp), 3));
    // label: above the middle of the largest run of nearby frames (frame 0, the conditioning frame, apart)
    const rest = s3List.filter((f) => f > 0).sort((a, b) => a - b);
    let best = null, cur = null;
    for (const f of rest) {
      if (cur && f - cur[cur.length - 1] <= 12) cur.push(f); else { cur = [f]; }
      if (!best || cur.length > best.length || (cur.length === best.length && cur !== best && cur[0] < best[0])) best = cur;
    }
    s3At = best ? (best[0] + best[best.length - 1]) / 2 : s3List.length ? s3List[0] : -1;
  }
  function setSam3(list) {
    const key = list.join(",");
    if (key === s3Key) return;
    s3Key = key;
    s3List = list.slice();
    buildSam3();
    kick();
  }
  function showSam3() { s3Fill.visible = s3Line.visible = s3On; if (s3El) s3El.style.visibility = s3On ? "" : "hidden"; }

  // ----------------------------------------------------------------- nodes / edges / halos / anchors / links
  let run = null, nodes = null, N = 0;
  let sCur, sTgt, cCur, cTgt, nodePos, slotNode, nodeSlot;   // only visible nodes / edges are drawn (compacted each write)
  const edgeLayers = {};
  let layers = [];
  const dummy = new THREE.Object3D();
  const nodeGeo = new THREE.IcosahedronGeometry(1, 1);
  const nodeMat = new THREE.MeshLambertMaterial({ color: 0xffffff });
  // Hover dimming: a per-instance flag (1 = hovered node or neighbour) and one uniform fade every other node towards
  // the background, so hovering rewrites only the instances it enlarges, never the whole colour buffer.
  const dimU = { value: 0 }, bgU = { value: new THREE.Color(BG) };
  nodeMat.onBeforeCompile = (sh) => {
    sh.uniforms.uDim = dimU;
    sh.uniforms.uBg = bgU;
    sh.vertexShader = sh.vertexShader
      .replace("#include <common>", "#include <common>\nattribute float aHov;\nvarying float vHov;")
      .replace("#include <color_vertex>", "#include <color_vertex>\nvHov = aHov;");
    sh.fragmentShader = sh.fragmentShader
      .replace("#include <common>", "#include <common>\nuniform float uDim;\nuniform vec3 uBg;\nvarying float vHov;")
      .replace("#include <opaque_fragment>", "outgoingLight = mix(outgoingLight, uBg, uDim * (1.0 - vHov));\n#include <opaque_fragment>");
  };
  nodeMat.customProgramCacheKey = () => "sgm-hover";

  function clearRun() {
    if (nodes) { scene.remove(nodes); nodes.geometry.dispose(); nodes.dispose(); nodes = null; }
    for (const k of Object.keys(edgeLayers)) {
      const L = edgeLayers[k];
      scene.remove(L.obj); L.obj.geometry.dispose(); L.obj.material.dispose();
      scene.remove(L.hl); L.hl.geometry.dispose(); L.hl.material.dispose();
      delete edgeLayers[k];
    }
    layers = [];
    hov = -1; hovN = 0; dimU.value = 0;
  }
  function layoutNodes() {
    for (let i = 0; i < N; i++) {
      nodePos[i * 3] = X(run.nFrame[i]);
      nodePos[i * 3 + 1] = YofCy(run.cy[i]);
      nodePos[i * 3 + 2] = ZofCx(run.cx[i]);
    }
  }

  function setRun(r) {
    clearRun();
    run = r;
    N = r.N;
    nodes = new THREE.InstancedMesh(nodeGeo, nodeMat, N);
    nodes.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    nodes.instanceColor = new THREE.InstancedBufferAttribute(new Float32Array(N * 3), 3).setUsage(THREE.DynamicDrawUsage);
    nodes.frustumCulled = false;
    nodes.renderOrder = 3;
    sCur = new Float32Array(N); sTgt = new Float32Array(N);
    cCur = new Float32Array(N * 3).fill(0.8); cTgt = new Float32Array(N * 3).fill(0.8);
    nodePos = new Float32Array(N * 3);
    slotNode = new Int32Array(N);
    nodeSlot = new Int32Array(N).fill(-1);
    hovK = new Float32Array(N);
    hovMark = new Int32Array(N).fill(-1);
    hovList = new Int32Array(N); hovSpare = new Int32Array(N);
    nodes.geometry = nodeGeo.clone();     // own geometry: the per-instance hover flag lives on it
    nodes.geometry.setAttribute("aHov", new THREE.InstancedBufferAttribute(new Float32Array(N), 1).setUsage(THREE.DynamicDrawUsage));
    layoutNodes();
    writeNodes();
    scene.add(nodes);
    const mkLines = (style, n, col) => {
      const g = new THREE.BufferGeometry();
      g.setAttribute("position", new THREE.BufferAttribute(new Float32Array(n * 6), 3).setUsage(THREE.DynamicDrawUsage));
      g.setAttribute("color", new THREE.BufferAttribute(col, 4).setUsage(THREE.DynamicDrawUsage));
      // dashed layers: line distances kept in one preallocated attribute (computeLineDistances() would allocate
      // a new GPU buffer on every call)
      if (style !== "solid") g.setAttribute("lineDistance", new THREE.BufferAttribute(new Float32Array(n * 2), 1).setUsage(THREE.DynamicDrawUsage));
      const mat = style === "solid"
        ? new THREE.LineBasicMaterial({ vertexColors: true, transparent: true, depthWrite: false })
        : new THREE.LineDashedMaterial({ vertexColors: true, transparent: true, depthWrite: false,
                                         dashSize: style === "dash" ? 0.06 : 0.015, gapSize: style === "dash" ? 0.035 : 0.03 });
      const obj = new THREE.LineSegments(g, mat);
      obj.frustumCulled = false;
      obj.renderOrder = 2;
      scene.add(obj);
      return obj;
    };
    for (const [key, E] of Object.entries(r.edgeSets)) {
      const M = E.a.length;
      const col = new Float32Array(M * 8);
      const obj = mkLines(E.style, M, col);
      // per-node edge lists (CSR), so a hover finds its edges without scanning the layer
      const start = new Int32Array(N + 1), adj = new Int32Array(M * 2);
      for (let j = 0; j < M; j++) { start[E.a[j] + 1]++; start[E.b[j] + 1]++; }
      let maxDeg = 0;
      for (let i = 0; i < N; i++) { maxDeg = Math.max(maxDeg, start[i + 1]); start[i + 1] += start[i]; }
      const fillAt = start.slice(0, N);
      for (let j = 0; j < M; j++) { adj[fillAt[E.a[j]]++] = j; adj[fillAt[E.b[j]]++] = j; }
      // the hovered node's edges, redrawn on top at full strength; sized for the largest degree, never reallocated
      const hlCol = new Float32Array(Math.max(1, maxDeg) * 8);
      const hl = mkLines(E.style, Math.max(1, maxDeg), hlCol);
      hl.renderOrder = 2.5;
      hl.geometry.setDrawRange(0, 0);
      const L = { obj, col, M, a: E.a, b: E.b, style: E.style, aCur: new Float32Array(M), aTgt: new Float32Array(M),
                  rgb: new Float32Array(M * 3), recolor: true, key, start, adj, hl, hlCol, hlN: 0,
                  hlIdx: new Int32Array(Math.max(1, maxDeg)) };
      writeEdges(L);
      edgeLayers[key] = L;
      layers.push(L);
    }
    precompile();
    kick();
  }
  // compile every shader program once, up front (halos, Anchors and links appear only later; compiling them
  // on first use would stall playback on slow GPUs)
  function precompile() {
    halos.count = 1; anchorsMesh.count = 1;
    const tmp = new THREE.LineSegments(new THREE.BufferGeometry(), new THREE.LineBasicMaterial({ vertexColors: true, transparent: true, depthWrite: false }));
    scene.add(tmp);
    const done = () => { scene.remove(tmp); tmp.geometry.dispose(); tmp.material.dispose(); layoutHalos(); anchorsMesh.count = aN; kick(); };
    try {
      if (renderer.compileAsync) renderer.compileAsync(scene, camera).then(done, done);
      else { renderer.compile(scene, camera); done(); }
    } catch (e) { done(); }
  }

  // halos (seed rings): translucent shells around chosen nodes, [node, hex, size multiplier]
  const H_MAX = 256;
  const halos = new THREE.InstancedMesh(new THREE.IcosahedronGeometry(1, 2),
    new THREE.MeshBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.32, depthWrite: false }), H_MAX);
  halos.instanceColor = new THREE.InstancedBufferAttribute(new Float32Array(H_MAX * 3), 3);
  halos.count = 0;
  halos.frustumCulled = false;
  halos.renderOrder = 4;
  scene.add(halos);
  let haloList = [];
  const haloTmp = new THREE.Color();
  function layoutHalos() {
    const tmp = haloTmp;
    const nh = Math.min(hov >= 0 ? H_MAX - 1 : H_MAX, haloList.length);
    halos.count = nh + (hov >= 0 ? 1 : 0);
    for (let k = 0; k < nh; k++) {
      const [i, hex, mul] = haloList[k];
      dummy.position.set(nodePos[i * 3], nodePos[i * 3 + 1], nodePos[i * 3 + 2]);
      dummy.scale.setScalar(Math.max(0.06, sTgt[i] * (mul || 1.9)));
      dummy.updateMatrix();
      halos.setMatrixAt(k, dummy.matrix);
      halos.setColorAt(k, tmp.set(hex));
    }
    if (hov >= 0) {                 // a dark shell marks the hovered node itself among its enlarged neighbours
      dummy.position.set(nodePos[hov * 3], nodePos[hov * 3 + 1], nodePos[hov * 3 + 2]);
      dummy.scale.setScalar(Math.max(sTgt[hov] * HOV_K, 0.06) * 1.45);
      dummy.updateMatrix();
      halos.setMatrixAt(nh, dummy.matrix);
      halos.setColorAt(nh, tmp.set(0x23272d));
    }
    halos.instanceMatrix.needsUpdate = true;
    if (halos.instanceColor) halos.instanceColor.needsUpdate = true;
  }

  // Anchor markers: [cx, cy, scale] in image coordinates on the Anchor bank
  const A_MAX = 512;
  const anchorsMesh = new THREE.InstancedMesh(new THREE.OctahedronGeometry(1, 0), new THREE.MeshLambertMaterial({ color: 0x1f4ea8 }), A_MAX);
  anchorsMesh.count = 0;
  anchorsMesh.frustumCulled = false;
  anchorsMesh.renderOrder = 3;
  scene.add(anchorsMesh);
  let anchorList = [], aN = 0;
  const anchorPos = (i) => { const a = anchorList[i]; return [AX(), YofCy(a[1]), ZofCx(a[0])]; };
  function layoutAnchors() {
    aN = Math.min(A_MAX, anchorList.length);
    anchorsMesh.count = aN;
    for (let i = 0; i < aN; i++) {
      const [x, y, z] = anchorPos(i);
      dummy.position.set(x, y, z);
      dummy.scale.setScalar(anchorList[i][2]);
      dummy.updateMatrix();
      anchorsMesh.setMatrixAt(i, dummy.matrix);
    }
    anchorsMesh.instanceMatrix.needsUpdate = true;
    anchorsMesh.boundingSphere = null;
  }

  // links: [refA, refB, hex, alpha]; ref = node index, or {a: k} for the k-th Anchor marker
  let links = null, linkList = [];
  const refPos = (r) => (typeof r === "number" ? [nodePos[r * 3], nodePos[r * 3 + 1], nodePos[r * 3 + 2]] : anchorPos(r.a));
  function buildLinks() {
    if (links) { scene.remove(links); links.geometry.dispose(); links.material.dispose(); links = null; }
    const list = linkList.filter((l) => (typeof l[0] === "number" || l[0].a < aN) && (typeof l[1] === "number" || l[1].a < aN));
    if (!list.length || !nodePos) return;
    const pos = new Float32Array(list.length * 6), col = new Float32Array(list.length * 8);
    const tmp = new THREE.Color();
    list.forEach(([ra, rb, hex, a], i) => {
      pos.set(refPos(ra), i * 6);
      pos.set(refPos(rb), i * 6 + 3);
      tmp.set(hex);
      col.set([tmp.r, tmp.g, tmp.b, a, tmp.r, tmp.g, tmp.b, a], i * 8);
    });
    const g = new THREE.BufferGeometry();
    g.setAttribute("position", new THREE.BufferAttribute(pos, 3));
    g.setAttribute("color", new THREE.BufferAttribute(col, 4));
    links = new THREE.LineSegments(g, new THREE.LineBasicMaterial({ vertexColors: true, transparent: true, depthWrite: false }));
    links.renderOrder = 4;
    links.frustumCulled = false;
    scene.add(links);
  }

  // drawn size: hovered nodes are enlarged, with a floor so that dimmed (tiny) nodes still become visible
  const shown = (i) => { const s = sCur[i], k = hovK[i]; return k ? Math.max(s * k, k > 1.6 ? 0.06 : 0.04) : s; };
  function setSlot(n, i) {
    dummy.position.set(nodePos[i * 3], nodePos[i * 3 + 1], nodePos[i * 3 + 2]);
    dummy.scale.setScalar(shown(i));
    dummy.updateMatrix();
    nodes.setMatrixAt(n, dummy.matrix);
    nodes.geometry.attributes.aHov.array[n] = hovK[i] ? 1 : 0;
  }
  function writeNodes() {
    const ic = nodes.instanceColor.array;
    let n = 0;
    nodeSlot.fill(-1);
    for (let i = 0; i < N; i++) {
      if (sCur[i] < 1e-3) continue;
      setSlot(n, i);
      ic[n * 3] = cCur[i * 3]; ic[n * 3 + 1] = cCur[i * 3 + 1]; ic[n * 3 + 2] = cCur[i * 3 + 2];
      nodeSlot[i] = n;
      slotNode[n++] = i;
    }
    nodes.count = n;
    nodes.boundingSphere = null;        // recomputed lazily when picking
    upload(nodes.instanceMatrix, n);
    upload(nodes.instanceColor, n);
    upload(nodes.geometry.attributes.aHov, n);
  }
  function writeEdges(L) {           // only edges with visible alpha go into the draw range
    const { col, aCur: al, rgb, M, a, b } = L;
    const pos = L.obj.geometry.attributes.position.array;
    const ld = L.obj.geometry.attributes.lineDistance ? L.obj.geometry.attributes.lineDistance.array : null;
    let n = 0;
    for (let j = 0; j < M; j++) {
      const x = al[j];
      if (x < 0.004) continue;
      const p = a[j] * 3, q = b[j] * 3, o = n * 6, c = n * 8;
      pos[o] = nodePos[p]; pos[o + 1] = nodePos[p + 1]; pos[o + 2] = nodePos[p + 2];
      pos[o + 3] = nodePos[q]; pos[o + 4] = nodePos[q + 1]; pos[o + 5] = nodePos[q + 2];
      col[c] = col[c + 4] = rgb[j * 3];
      col[c + 1] = col[c + 5] = rgb[j * 3 + 1];
      col[c + 2] = col[c + 6] = rgb[j * 3 + 2];
      col[c + 3] = col[c + 7] = x;
      if (ld) { ld[n * 2] = 0; ld[n * 2 + 1] = Math.hypot(pos[o + 3] - pos[o], pos[o + 4] - pos[o + 1], pos[o + 5] - pos[o + 2]); }
      n++;
    }
    L.obj.geometry.setDrawRange(0, n * 2);
    upload(L.obj.geometry.attributes.position, n * 2);
    upload(L.obj.geometry.attributes.color, n * 2);
    if (ld) upload(L.obj.geometry.attributes.lineDistance, n * 2);
  }

  // ----------------------------------------------------------------- hover: the node and its graph neighbours
  // Enlarges the hovered node (and, less, the nodes it shares a drawn edge with), redraws those edges on top and
  // fades the rest. Only the instances of the old and new neighbourhoods are rewritten; restoring is the same path.
  let hov = -1, hovN = 0, hovK = null, hovMark = null, hovList = null, hovSpare = null, hovStamp = 0;
  const HOV_K = 1.9, NB_K = 1.45;
  const hovInfo = {};
  function writeHl(L) {
    const g = L.hl.geometry, pos = g.attributes.position.array, col = L.hlCol;
    const ld = g.attributes.lineDistance ? g.attributes.lineDistance.array : null;
    for (let n = 0; n < L.hlN; n++) {
      const j = L.hlIdx[n], p = L.a[j] * 3, q = L.b[j] * 3, o = n * 6, c = n * 8;
      pos[o] = nodePos[p]; pos[o + 1] = nodePos[p + 1]; pos[o + 2] = nodePos[p + 2];
      pos[o + 3] = nodePos[q]; pos[o + 4] = nodePos[q + 1]; pos[o + 5] = nodePos[q + 2];
      col[c] = col[c + 4] = L.rgb[j * 3];
      col[c + 1] = col[c + 5] = L.rgb[j * 3 + 1];
      col[c + 2] = col[c + 6] = L.rgb[j * 3 + 2];
      col[c + 3] = col[c + 7] = 0.95;
      if (ld) { ld[n * 2] = 0; ld[n * 2 + 1] = Math.hypot(pos[o + 3] - pos[o], pos[o + 4] - pos[o + 1], pos[o + 5] - pos[o + 2]); }
    }
    g.setDrawRange(0, L.hlN * 2);
    upload(g.attributes.position, L.hlN * 2);
    upload(g.attributes.color, L.hlN * 2);
    if (ld) upload(g.attributes.lineDistance, L.hlN * 2);
  }
  function setHover(i, force) {     // i = node index or -1; returns the neighbour counts per edge layer
    if (!nodes) return null;
    if (i == null || i < 0 || i >= N || !(sCur[i] > 1e-3 || sTgt[i] > 1e-3)) i = -1;   // hidden nodes are not highlighted
    if (i === hov && !force) return i >= 0 ? hovInfo : null;
    const old = hovList, oldN = hovN;
    for (let q = 0; q < oldN; q++) hovK[old[q]] = 0;
    hovList = hovSpare; hovSpare = old; hovN = 0;
    hov = i;
    for (const L of layers) {
      L.hlN = 0;
      if (i < 0 || !L.obj.visible) { hovInfo[L.key] = 0; continue; }
      const stamp = ++hovStamp;
      for (let p = L.start[i]; p < L.start[i + 1]; p++) {
        const j = L.adj[p];
        if (L.aTgt[j] < 0.004) continue;            // edge not drawn in this state
        const o = L.a[j] === i ? L.b[j] : L.a[j];
        if (!(sTgt[o] > 1e-3) || o === i) continue;
        L.hlIdx[L.hlN++] = j;
        if (hovMark[o] !== stamp) { hovMark[o] = stamp; if (!hovK[o]) { hovK[o] = NB_K; hovList[hovN++] = o; } }
      }
      hovInfo[L.key] = L.hlN;
    }
    if (i >= 0) { hovK[i] = HOV_K; hovList[hovN++] = i; }
    for (const L of layers) { writeHl(L); L.obj.material.opacity = i >= 0 ? 0.4 : 1; }
    dimU.value = i >= 0 ? 0.45 : 0;
    layoutHalos();
    const im = nodes.instanceMatrix, ah = nodes.geometry.attributes.aHov;
    let touched = 0;
    const touch = (node) => {
      const s = nodeSlot[node];
      if (s < 0) return;
      setSlot(s, node);
      im.addUpdateRange(s * 16, 16); ah.addUpdateRange(s, 1);
      touched++;
    };
    for (let q = 0; q < oldN; q++) touch(old[q]);
    for (let q = 0; q < hovN; q++) touch(hovList[q]);
    if (touched) { im.needsUpdate = true; ah.needsUpdate = true; nodes.boundingSphere = null; }
    dirty = true;
    if (!inStep) wake();
    return i >= 0 ? hovInfo : null;
  }

  // everything that depends on the layout parameters
  function relayout() {
    applyLay();
    layoutPlanes();
    layoutFocus();
    writePlaneAlpha();
    buildOutlines();
    layoutStatic();
    if (run) {
      layoutNodes();
      writeNodes();
      for (const L of layers) { writeEdges(L); if (L.hlN) writeHl(L); }
    }
    layoutHalos();
    layoutAnchors();
    buildLinks();
    buildSam3();
    buildLabels();
  }

  // state from the app ------------------------------------------------------------
  function setState(st, instant) {
    if (st.nodeScale) sTgt.set(st.nodeScale);
    if (st.nodeColor) cTgt.set(st.nodeColor);
    for (const [k, e] of Object.entries(st.edges || {})) {
      const L = edgeLayers[k];
      if (!L) continue;
      L.aTgt.set(e.alpha);
      L.rgb.set(e.rgb);
      L.recolor = true;
    }
    if (st.planeAlpha) planeAlphaTgt.set(st.planeAlpha);
    if (st.outlines) { outlineList = st.outlines; buildOutlines(); }
    anchorList = st.anchors || [];
    layoutAnchors();
    haloList = st.halos || [];
    layoutHalos();
    linkList = st.links || [];
    buildLinks();
    nowFrame = st.nowFrame ?? nowFrame;
    if (instant || reduce) snap();
    animating = true;
    // the neighbourhood follows the new state (edges and nodes may have appeared or gone); under a resting mouse
    // the node is picked again, so the tooltip follows playback too
    if (hov >= 0) {
      const gone = !(sTgt[hov] > 1e-3);
      setHover(gone ? -1 : hov, true);
      if (gone && !lastPtr) opts.onHover?.(null);
    }
    if (lastPtr) hoverReq = lastPtr;
    kick();
  }
  function snap() {               // the animation loop writes only what still moves, so a jump is written here
    sCur.set(sTgt); cCur.set(cTgt);
    for (const L of layers) { L.aCur.set(L.aTgt); L.recolor = true; }
    planeAlphaCur.set(planeAlphaTgt);
    if (nodes) writeNodes();
    writePlaneAlpha();
  }
  function setLayout(p, instant) {
    Object.assign(layT, p);
    if (instant || reduce) { Object.assign(lay, layT); relayout(); kick(); return; }
    layAnim = true;
    kick();
  }
  function setLayerVisible(key, on) {
    if (key === "sam3") { s3On = on; showSam3(); kick(); return; }
    const L = edgeLayers[key];
    if (L) { L.obj.visible = on; L.hl.visible = on; if (hov >= 0) setHover(hov, true); kick(); }
  }

  // ----------------------------------------------------------------- labels (HTML overlay)
  // label positions are functions of the layout, so a layout change only re-projects them;
  // the DOM is rebuilt only when the tick spacing changes
  let labelEls = [], labelStep = 0, nowFrame = null, nowEl = null, nowLabel = "", s3El = null;
  const H = () => (GEO.PH / 2) * SP, W = () => (GEO.PW / 2) * SP;
  function buildLabels() {
    const want = Math.max(4, Math.min(11, Math.round(((nFrames - 1) * DX) / 2.4)));
    const step = [5, 10, 15, 20, 25, 30, 50, 60, 100, 120, 150, 200, 250].find((s) => nFrames / s <= want) || 500;
    if (step === labelStep) return;
    labelStep = step;
    labelsEl.textContent = "";
    labelEls = [];
    const add = (txt, cls, pf) => {
      const el = document.createElement("span");
      el.className = "sgm-lab " + (cls || "");
      el.textContent = txt;
      labelsEl.appendChild(el);
      labelEls.push({ el, pf });
    };
    for (let f = 0; f < nFrames; f += step) add(String(f), "tick", () => v3.set(X(f), -H() - 0.12, W() + 0.02));
    add("frame", "tick axis", () => v3.set(X(nFrames - 1) + 0.45, -H() - 0.12, W()));
    add("Anchor", "anchor", () => v3.set(AX(), H() + 0.14, 0));
    nowEl = document.createElement("span");
    nowEl.className = "sgm-lab now";
    labelsEl.appendChild(nowEl);
    nowEl._tr = "";
    s3El = document.createElement("span");
    s3El.className = "sgm-lab s3";
    s3El.textContent = "SAM 3 reads";
    labelsEl.appendChild(s3El);
    s3El._tr = "";
    showSam3();
  }
  const v3 = new THREE.Vector3();
  function placeLabels(wPx, hPx) {
    for (const L of labelEls) {
      L.pf().project(camera);
      const vis = v3.z < 1 && v3.x > -1.1 && v3.x < 1.1 && v3.y > -1.1 && v3.y < 1.1;
      const d = vis ? "" : "none";
      if (L.d !== d) { L.el.style.display = d; L.d = d; }
      if (vis) {
        const tr = `translate(${Math.round(((v3.x + 1) / 2) * wPx)}px, ${Math.round(((1 - v3.y) / 2) * hPx)}px)`;
        if (L.tr !== tr) { L.el.style.transform = tr; L.tr = tr; }
      }
    }
    let nx = 0, ny = 0, nowOn = false;
    if (nowFrame != null && nowEl) {
      v3.set(X(nowFrame), (GEO.PH / 2) * SP + 0.16, 0).project(camera);
      if (nowEl.textContent !== nowLabel) { nowEl.textContent = nowLabel; nowEl._w = 0; }
      nx = Math.round(((v3.x + 1) / 2) * wPx); ny = Math.round(((1 - v3.y) / 2) * hPx);
      nowOn = !!nowLabel;
      const tr = `translate(${nx}px, ${ny}px)`;
      if (nowEl._tr !== tr) { nowEl.style.transform = tr; nowEl._tr = tr; }
    }
    if (s3El) {
      const d = s3At >= 0 && s3On ? "" : "none";
      if (s3El._d !== d) { s3El.style.display = d; s3El._d = d; }
      if (!d) {
        v3.set(X(s3At), (GEO.PH / 2) * SP * 1.06 + 0.16, 0).project(camera);
        let sx = Math.round(((v3.x + 1) / 2) * wPx), sy = Math.round(((1 - v3.y) / 2) * hPx);
        if (nowOn) {
          // the two pills collide on screen (SAM 3's window is right behind "now", or the view looks along the time
          // axis): "SAM 3 reads" moves above "now". Boxes follow the margins of .sgm-lab.now / .s3 in sgm.css.
          if (!nowEl._w) { nowEl._w = nowEl.offsetWidth; nowEl._h = nowEl.offsetHeight; }
          if (!s3El._w) { s3El._w = s3El.offsetWidth; s3El._h = s3El.offsetHeight; }
          const n0 = nx - 14, n1 = n0 + nowEl._w, s0 = sx - s3El._w / 2, s1 = s0 + s3El._w, pad = 4;
          const nt = ny - 18, st = sy - 18;
          if (s0 < n1 + pad && s1 > n0 - pad && st < nt + nowEl._h + pad && st + s3El._h > nt - pad) {
            sx = Math.round(n0 + nowEl._w / 2);
            sy = ny - nowEl._h - pad;
          }
        }
        const tr = `translate(${sx}px, ${sy}px)`;
        if (s3El._tr !== tr) { s3El.style.transform = tr; s3El._tr = tr; }
      }
    }
  }
  function setNowLabel(s) { if (s !== nowLabel) { nowLabel = s; kick(); } }

  // ----------------------------------------------------------------- camera
  // fitTo(f0, f1): frame the planes f0..f1 (and the Anchor bank when f0 is 0) in the free area of the canvas
  let fitKey = "", userMoved = false, camAnim = null;
  // the camera is the user's once a drag or pinch has moved it (a touch that turns into a page scroll has not)
  let grabbed = false;
  controls.addEventListener("start", () => { grabbed = true; });
  controls.addEventListener("end", () => { grabbed = false; });
  controls.addEventListener("change", () => {
    if (!grabbed || userMoved) return;
    userMoved = true; camAnim = null;
    opts.onUserMove?.();
  });
  function fitTo(f0, f1, instant) {
    f1 = Math.min(nFrames - 1, f1 ?? nFrames - 1);
    f0 = Math.max(0, Math.min(f0 ?? 0, f1));
    fitKey = f0 + ":" + f1 + ":" + lay.time + ":" + lay.spread;
    const from = { p: camera.position.clone(), t: controls.target.clone() };
    frame(f0, f1);
    if (instant || reduce) { kick(); return; }
    const to = { p: camera.position.clone(), t: controls.target.clone() };
    camera.position.copy(from.p); controls.target.copy(from.t);
    camAnim = { from, to, t0: performance.now(), dur: 650 / pace };
    kick();
  }
  function autoFit(f0, f1, instant) {
    if (userMoved) return;
    const k = f0 + ":" + f1 + ":" + layT.time + ":" + layT.spread;
    if (k === fitKey) return;
    fitTo(f0, f1, instant);
  }
  function frame(f0, f1) {
    const w = host.clientWidth || 800, hh = host.clientHeight || 450;
    const m = opts.margins ? opts.margins() : { top: 80, bottom: 90, side: 16 };
    const nx0 = -1 + (2 * m.side) / w, nx1 = 1 - (2 * m.side) / w;
    const ny0 = -1 + (2 * m.bottom) / hh, ny1 = 1 - (2 * m.top) / hh;
    const narrow = w / hh < 1.5;          // phones: look more along the time axis so the stack is shorter on screen
    const phi = ((narrow ? 30 : 44) * Math.PI) / 180, el = ((narrow ? 24 : 21) * Math.PI) / 180;
    const dir = new THREE.Vector3(Math.cos(el) * Math.cos(phi), Math.sin(el), Math.cos(el) * Math.sin(phi)).normalize();
    // positions with the target layout (the camera moves while the layout animates)
    const dx = baseDX * layT.time, sp = layT.spread, x0 = ((nFrames - 1) * dx) / 2;
    const Xt = (f) => f * dx - x0;
    const h = (GEO.PH / 2) * sp + 0.2, z = (GEO.PW / 2) * sp;
    const xs = [Xt(f0), Xt(f1)];
    if (f0 === 0) xs.push(Xt(0) - GEO.ANCHOR_GAP * Math.max(1, sp));
    const corners = [];
    for (const x of xs) for (const y of [-h, h]) for (const zz of [-z, z]) corners.push(new THREE.Vector3(x, y, zz));
    const target = new THREE.Vector3((Xt(f0) + Xt(f1)) / 2, 0, 0);
    let d = 20;
    const p = new THREE.Vector3(), right = new THREE.Vector3(), up = new THREE.Vector3();
    camera.aspect = w / hh;
    camera.updateProjectionMatrix();
    for (let it = 0; it < 40; it++) {
      camera.position.copy(target).addScaledVector(dir, d);
      camera.up.set(0, 1, 0);
      camera.lookAt(target);
      camera.updateMatrixWorld(true);
      let x0n = 9, x1n = -9, y0n = 9, y1n = -9;
      for (const c of corners) {
        p.copy(c).project(camera);
        x0n = Math.min(x0n, p.x); x1n = Math.max(x1n, p.x); y0n = Math.min(y0n, p.y); y1n = Math.max(y1n, p.y);
      }
      const sx = (x1n - x0n) / (nx1 - nx0), sy = (y1n - y0n) / (ny1 - ny0);
      const dcx = (x0n + x1n) / 2 - (nx0 + nx1) / 2, dcy = (y0n + y1n) / 2 - (ny0 + ny1) / 2;
      const tv = Math.tan((camera.fov * Math.PI) / 360);
      right.setFromMatrixColumn(camera.matrixWorld, 0);
      up.setFromMatrixColumn(camera.matrixWorld, 1);
      target.addScaledVector(right, dcx * d * tv * camera.aspect * 0.8).addScaledVector(up, dcy * d * tv * 0.8);
      d *= Math.pow(Math.max(sx, sy), 0.8);
    }
    camera.position.copy(target).addScaledVector(dir, d);
    controls.target.copy(target);
    camera.lookAt(target);
    controls.update();
  }

  // ----------------------------------------------------------------- picking
  const ray = new THREE.Raycaster();
  const ndc = new THREE.Vector2();
  function pick(clientX, clientY) {
    const r = renderer.domElement.getBoundingClientRect();
    ndc.set(((clientX - r.left) / r.width) * 2 - 1, -((clientY - r.top) / r.height) * 2 + 1);
    ray.setFromCamera(ndc, camera);
    if (nodes) {
      const hits = ray.intersectObject(nodes, false);
      for (const h of hits) { const i = slotNode[h.instanceId]; if (sCur[i] > 0.01) return { kind: "node", i }; }
    }
    if (aN) {
      const hits = ray.intersectObject(anchorsMesh, false);
      for (const h of hits) if (h.instanceId < aN) return { kind: "anchor", i: h.instanceId };
    }
    const hits = ray.intersectObject(planes, false);
    for (const h of hits) {
      const f = Math.floor(h.faceIndex / 2);
      if (planeAlphaCur[f] > 0.04) return { kind: "plane", i: f };
    }
    return null;
  }
  // Touch has no hover: a tap on a node highlights it (until the next tap) and the app shows its tooltip.
  let downAt = null;
  renderer.domElement.addEventListener("pointerdown", (e) => {
    downAt = [e.clientX, e.clientY];
    if (e.pointerType === "touch") opts.onHover?.(null);      // the tooltip would not follow an orbit
  });
  renderer.domElement.addEventListener("pointerup", (e) => {
    if (!downAt) return;
    const moved = Math.hypot(e.clientX - downAt[0], e.clientY - downAt[1]);
    downAt = null;
    if (moved >= 5) return;
    const h = pick(e.clientX, e.clientY);
    if (e.pointerType === "touch") {
      const nb = setHover(h && h.kind === "node" ? h.i : -1);
      if (nb) h.nb = nb;
    }
    opts.onPick?.(h, e);
  });
  let hoverReq = null, lastPtr = null;
  renderer.domElement.addEventListener("pointermove", (e) => {
    if (e.pointerType === "touch") return;
    hoverReq = lastPtr = [e.clientX, e.clientY];
    wake();
  });
  renderer.domElement.addEventListener("pointerleave", (e) => {
    if (e.pointerType === "touch") return;
    hoverReq = lastPtr = null;
    setHover(-1);
    opts.onHover?.(null);
  });

  // ----------------------------------------------------------------- loop (on demand)
  let dirty = true, animating = false, layAnim = false, active = false, raf = 0, last = 0, cursor = "", inStep = false;
  let pace = 1;                     // playback speed above 1x shortens transitions and camera moves to match
  function wake() { if (active && !raf) raf = requestAnimationFrame(step); }
  function kick() { dirty = true; wake(); }
  controls.addEventListener("change", kick);
  function resize() {
    const w = host.clientWidth, h = host.clientHeight;
    if (!w || !h) return;
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    renderer.setSize(w, h, false);
    renderer.domElement.style.width = w + "px";
    renderer.domElement.style.height = h + "px";
    camera.aspect = w / h;
    camera.updateProjectionMatrix();
    kick();
  }
  new ResizeObserver(resize).observe(host);

  function step(now) {
    raf = 0;
    inStep = true;
    try { stepBody(now); } finally { inStep = false; }
  }
  function stepBody(now) {
    if (!active) { last = 0; return; }
    const dt = last ? Math.min(0.1, (now - last) / 1000) : 1 / 60;
    last = now;
    let more = false;
    const a = 1 - Math.exp(-dt / (0.085 / pace));     // transitions keep up with fast playback
    if (layAnim) {
      let mv = false;
      for (const k of ["time", "spread", "images"]) {
        const d = layT[k] - lay[k];
        if (Math.abs(d) > 2e-3) { lay[k] += d * (1 - Math.exp(-dt / 0.12)); mv = true; } else lay[k] = layT[k];
      }
      relayout();
      layAnim = mv;
      more = more || mv;
      dirty = true;
    }
    if (camAnim) {
      const u = Math.min(1, (now - camAnim.t0) / camAnim.dur), e = u < 0.5 ? 2 * u * u : 1 - Math.pow(-2 * u + 2, 2) / 2;
      camera.position.lerpVectors(camAnim.from.p, camAnim.to.p, e);
      controls.target.lerpVectors(camAnim.from.t, camAnim.to.t, e);
      camera.lookAt(controls.target);
      if (u >= 1) camAnim = null; else more = true;
      dirty = true;
    }
    if (controls.enableDamping && controls.update()) { more = true; dirty = true; }
    if (animating) {
      let nm = false, em = false, pm = false;
      for (let i = 0; i < N; i++) {
        const d = sTgt[i] - sCur[i];
        if (d > 1e-4 || d < -1e-4) { sCur[i] += d * a; nm = true; } else if (d) { sCur[i] = sTgt[i]; nm = true; }
      }
      for (let i = 0; i < N * 3; i++) {
        const d = cTgt[i] - cCur[i];
        if (d > 1e-3 || d < -1e-3) { cCur[i] += d * a; nm = true; } else if (d) { cCur[i] = cTgt[i]; nm = true; }
      }
      if (nodes && nm) writeNodes();
      for (const L of layers) {
        let mv = false;
        for (let j = 0; j < L.M; j++) {
          const d = L.aTgt[j] - L.aCur[j];
          if (d > 2e-3 || d < -2e-3) { L.aCur[j] += d * a; mv = true; } else if (d) { L.aCur[j] = L.aTgt[j]; mv = true; }
        }
        if (mv || L.recolor) { writeEdges(L); L.recolor = false; }
        em = em || mv;
      }
      for (let f = 0; f < nFrames; f++) {
        const d = planeAlphaTgt[f] - planeAlphaCur[f];
        if (d > 2e-3 || d < -2e-3) { planeAlphaCur[f] += d * a; pm = true; } else if (d) { planeAlphaCur[f] = planeAlphaTgt[f]; pm = true; }
      }
      if (pm) writePlaneAlpha();
      animating = nm || em || pm;
      if (animating) more = true;
      dirty = true;
    }
    if (hoverReq) {
      const h = pick(hoverReq[0], hoverReq[1]);
      const nb = setHover(h && h.kind === "node" ? h.i : -1);
      if (nb) h.nb = nb;
      opts.onHover?.(h, hoverReq[0], hoverReq[1]);
      const c = h ? "pointer" : "grab";
      if (c !== cursor) { renderer.domElement.style.cursor = c; cursor = c; }
      hoverReq = null;
    }
    if (dirty) {
      renderer.render(scene, camera);
      placeLabels(host.clientWidth, host.clientHeight);
      dirty = false;
    }
    if (more && !raf) raf = requestAnimationFrame(step);
  }
  function setActive(on) {
    if (on === active) return;
    active = on;
    if (on) kick();
    else if (raf) { cancelAnimationFrame(raf); raf = 0; }
  }

  relayout();
  resize();
  fitTo(0, nFrames - 1, true);

  return {
    setRun, setState, setLayout, setLayerVisible, setActive, resize, setNowLabel, autoFit, setFocusImage, setSam3,
    highlight: (i) => setHover(i ?? -1),
    setSpeed: (x) => { pace = Math.min(8, Math.max(1, x || 1)); },
    resetView: (f0, f1) => { userMoved = false; fitTo(f0, f1); },
    renderOnce: kick,
    get userMoved() { return userMoved; },
    hasTex: (f) => !!hasTex[f],
    get domElement() { return renderer.domElement; },
  };
}
