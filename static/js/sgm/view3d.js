// 3D view of the Semantic Graph Memory: frames stacked along a time axis, nodes at region centroids.
// The app sets target sizes / colours / opacities; this module only draws and animates towards them.
import * as THREE from "../vendor/three.module.min.js";
import { OrbitControls } from "../vendor/OrbitControls.js";

export const GEO = { DX: 0.2, PW: 3.2, PH: 1.8, ANCHOR_GAP: 1.4 };
const BG = 0xfaf8f4;

const lin = (hex) => new THREE.Color(hex);           // sRGB hex -> linear working colour

export function createView(host, opts) {
  const reduce = opts.reducedMotion;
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
  const camera = new THREE.PerspectiveCamera(32, 1, 0.05, 400);
  scene.add(new THREE.HemisphereLight(0xffffff, 0xd9d2c6, 2.1));
  const sun = new THREE.DirectionalLight(0xffffff, 1.3);
  sun.position.set(4, 8, 6);
  scene.add(sun);

  const controls = new OrbitControls(camera, renderer.domElement);
  controls.enableDamping = !reduce;
  controls.dampingFactor = 0.12;
  controls.screenSpacePanning = true;
  controls.minDistance = 1.2;
  controls.maxDistance = 90;
  controls.zoomSpeed = 0.9;

  let nFrames = 0, X0 = 0;
  const X = (f) => f * GEO.DX - X0;              // time axis, centred
  const YofCy = (cy) => (0.5 - cy) * GEO.PH;      // image rows grow downwards
  const ZofCx = (cx) => (0.5 - cx) * GEO.PW;      // seen from +X, screen-right is -Z

  // ----------------------------------------------------------------- frame planes (one mesh)
  let planes = null, planeCol = null, planeAlphaCur = null, planeAlphaTgt = null;
  let outlines = null;
  let atlasTex = null;

  function buildPlanes(index) {
    nFrames = index.num_frames;
    X0 = ((nFrames - 1) * GEO.DX) / 2;
    const A = index.atlas;
    const pos = new Float32Array(nFrames * 4 * 3), uv = new Float32Array(nFrames * 4 * 2);
    const idx = new Uint32Array(nFrames * 6);
    planeCol = new Float32Array(nFrames * 4 * 4).fill(1);
    planeAlphaCur = new Float32Array(nFrames);
    planeAlphaTgt = new Float32Array(nFrames);
    const h = GEO.PH / 2, w = GEO.PW / 2;
    for (let f = 0; f < nFrames; f++) {
      const x = X(f);
      const c = f % A.cols, r = Math.floor(f / A.cols);
      const u0 = (c * A.tw + 0.5) / A.w, u1 = ((c + 1) * A.tw - 0.5) / A.w;
      const v0 = 1 - (r * A.th + 0.5) / A.h, v1 = 1 - ((r + 1) * A.th - 0.5) / A.h;
      // image corners: left-top, right-top, right-bottom, left-bottom
      const P = [[x, h, w], [x, h, -w], [x, -h, -w], [x, -h, w]];
      const U = [[u0, v0], [u1, v0], [u1, v1], [u0, v1]];
      for (let k = 0; k < 4; k++) {
        pos.set(P[k], (f * 4 + k) * 3);
        uv.set(U[k], (f * 4 + k) * 2);
        planeCol[(f * 4 + k) * 4 + 3] = 0;
      }
      idx.set([f * 4, f * 4 + 1, f * 4 + 2, f * 4, f * 4 + 2, f * 4 + 3], f * 6);
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute("position", new THREE.BufferAttribute(pos, 3));
    g.setAttribute("uv", new THREE.BufferAttribute(uv, 2));
    g.setAttribute("color", new THREE.BufferAttribute(planeCol, 4).setUsage(THREE.DynamicDrawUsage));
    g.setIndex(new THREE.BufferAttribute(idx, 1));
    const m = new THREE.MeshBasicMaterial({ vertexColors: true, transparent: true, side: THREE.DoubleSide,
                                            depthWrite: false, color: 0xffffff });
    planes = new THREE.Mesh(g, m);
    planes.renderOrder = 0;
    scene.add(planes);
    new THREE.TextureLoader().load(opts.atlasUrl, (tex) => {
      tex.colorSpace = THREE.SRGBColorSpace;
      tex.anisotropy = Math.min(4, renderer.capabilities.getMaxAnisotropy());
      atlasTex = tex;
      m.map = tex;
      m.needsUpdate = true;
      kick();
    });
    // outlines (rebuilt on demand)
    const og = new THREE.BufferGeometry();
    outlines = new THREE.LineSegments(og, new THREE.LineBasicMaterial({ vertexColors: true, transparent: true, depthWrite: false }));
    outlines.renderOrder = 1;
    scene.add(outlines);
    // anchor bank outline (static)
    const ax = X(0) - GEO.ANCHOR_GAP;
    const ag = new THREE.BufferGeometry().setFromPoints([
      [ax, h, w], [ax, h, -w], [ax, h, -w], [ax, -h, -w], [ax, -h, -w], [ax, -h, w], [ax, -h, w], [ax, h, w],
    ].map((p) => new THREE.Vector3(...p)));
    const al = new THREE.LineSegments(ag, new THREE.LineDashedMaterial({ color: 0x1f4ea8, dashSize: 0.08, gapSize: 0.06, transparent: true, opacity: 0.45 }));
    al.computeLineDistances();
    scene.add(al);
    // time axis
    const tg = new THREE.BufferGeometry().setFromPoints([new THREE.Vector3(X(0) - 0.1, -h - 0.12, w), new THREE.Vector3(X(nFrames - 1) + 0.25, -h - 0.12, w)]);
    scene.add(new THREE.Line(tg, new THREE.LineBasicMaterial({ color: 0x9a948a })));
    buildLabels();
  }

  function setOutlines(list) {          // [[frame, hex, alpha, inset?]]
    const n = list.length;
    const pos = new Float32Array(n * 8 * 3), col = new Float32Array(n * 8 * 4);
    const h = GEO.PH / 2, w = GEO.PW / 2;
    const tmp = new THREE.Color();
    list.forEach(([f, hex, a], i) => {
      const x = f === "anchor" ? X(0) - GEO.ANCHOR_GAP : X(f);
      const P = [[x, h, w], [x, h, -w], [x, h, -w], [x, -h, -w], [x, -h, -w], [x, -h, w], [x, -h, w], [x, h, w]];
      tmp.set(hex);
      for (let k = 0; k < 8; k++) {
        pos.set(P[k], (i * 8 + k) * 3);
        col.set([tmp.r, tmp.g, tmp.b, a], (i * 8 + k) * 4);
      }
    });
    outlines.geometry.dispose();
    const g = new THREE.BufferGeometry();
    g.setAttribute("position", new THREE.BufferAttribute(pos, 3));
    g.setAttribute("color", new THREE.BufferAttribute(col, 4));
    outlines.geometry = g;
    kick();
  }

  // ----------------------------------------------------------------- nodes / edges / anchors (per run)
  let run = null, nodes = null, N = 0;
  let sCur, sTgt, cCur, cTgt, nodePos;
  const edgeLayers = {};
  let anchorsMesh = null, aN = 0;
  let links = null;
  const dummy = new THREE.Object3D();
  const nodeGeo = new THREE.IcosahedronGeometry(1, 1);
  const nodeMat = new THREE.MeshLambertMaterial({ color: 0xffffff });

  function clearRun() {
    if (nodes) { scene.remove(nodes); nodes.dispose(); nodes = null; }
    for (const k of Object.keys(edgeLayers)) { const L = edgeLayers[k]; scene.remove(L.obj); L.obj.geometry.dispose(); L.obj.material.dispose(); delete edgeLayers[k]; }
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
    for (let i = 0; i < N; i++) {
      nodePos[i * 3] = X(r.nFrame[i]);
      nodePos[i * 3 + 1] = YofCy(r.cy[i]);
      nodePos[i * 3 + 2] = ZofCx(r.cx[i]);
    }
    writeNodes(true);
    scene.add(nodes);
    layers = [];

    for (const [key, E] of Object.entries(r.edgeSets)) {
      const M = E.a.length;
      const pos = new Float32Array(M * 6);
      for (let j = 0; j < M; j++) {
        pos.set(nodePos.subarray(E.a[j] * 3, E.a[j] * 3 + 3), j * 6);
        pos.set(nodePos.subarray(E.b[j] * 3, E.b[j] * 3 + 3), j * 6 + 3);
      }
      const col = new Float32Array(M * 8);
      const g = new THREE.BufferGeometry();
      g.setAttribute("position", new THREE.BufferAttribute(pos, 3));
      g.setAttribute("color", new THREE.BufferAttribute(col, 4).setUsage(THREE.DynamicDrawUsage));
      const mat = E.style === "solid"
        ? new THREE.LineBasicMaterial({ vertexColors: true, transparent: true, depthWrite: false })
        : new THREE.LineDashedMaterial({ vertexColors: true, transparent: true, depthWrite: false,
                                         dashSize: E.style === "dash" ? 0.06 : 0.015, gapSize: E.style === "dash" ? 0.035 : 0.03 });
      const obj = new THREE.LineSegments(g, mat);
      if (E.style !== "solid") obj.computeLineDistances();
      obj.frustumCulled = false;
      obj.renderOrder = 2;
      scene.add(obj);
      edgeLayers[key] = { obj, col, M, aCur: new Float32Array(M), aTgt: new Float32Array(M), rgb: new Float32Array(M * 3), visible: true, recolor: true };
      layers.push(edgeLayers[key]);
    }

    kick();
  }

  // Anchor markers: a short list set by the app (anchors touched at the current step)
  const A_MAX = 512;
  anchorsMesh = new THREE.InstancedMesh(new THREE.OctahedronGeometry(1, 0), new THREE.MeshLambertMaterial({ color: 0x1f4ea8 }), A_MAX);
  anchorsMesh.count = 0;
  anchorsMesh.frustumCulled = false;
  anchorsMesh.renderOrder = 3;
  scene.add(anchorsMesh);
  let anchorList = [];
  function anchorPos(i) {
    const a = anchorList[i];
    return [X(0) - GEO.ANCHOR_GAP, YofCy(a[1]), ZofCx(a[0])];
  }
  function setAnchors(list) {
    anchorList = list.slice(0, A_MAX);
    aN = anchorList.length;
    anchorsMesh.count = aN;
    for (let i = 0; i < aN; i++) {
      const [x, y, z] = anchorPos(i);
      dummy.position.set(x, y, z);
      dummy.rotation.set(0, 0, 0);
      dummy.scale.setScalar(anchorList[i][2]);
      dummy.updateMatrix();
      anchorsMesh.setMatrixAt(i, dummy.matrix);
    }
    anchorsMesh.instanceMatrix.needsUpdate = true;
    anchorsMesh.computeBoundingSphere();
  }

  function writeNodes(all) {
    for (let i = 0; i < N; i++) {
      const s = Math.max(sCur[i], 1e-4);
      dummy.position.set(nodePos[i * 3], nodePos[i * 3 + 1], nodePos[i * 3 + 2]);
      dummy.scale.setScalar(s);
      dummy.updateMatrix();
      nodes.setMatrixAt(i, dummy.matrix);
    }
    nodes.instanceColor.array.set(cCur);
    nodes.instanceMatrix.needsUpdate = true;
    nodes.instanceColor.needsUpdate = true;
    if (all) nodes.computeBoundingSphere?.();
  }

  function writeEdges(L) {
    const { col, aCur: a, rgb, M } = L;
    for (let j = 0; j < M; j++) {
      const o = j * 8, al = a[j];
      col[o] = col[o + 4] = rgb[j * 3];
      col[o + 1] = col[o + 5] = rgb[j * 3 + 1];
      col[o + 2] = col[o + 6] = rgb[j * 3 + 2];
      col[o + 3] = col[o + 7] = al;
    }
    L.obj.geometry.attributes.color.needsUpdate = true;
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
    setAnchors(st.anchors || []);
    if (st.planeAlpha) planeAlphaTgt.set(st.planeAlpha);
    if (st.outlines) setOutlines(st.outlines);
    setLinks(st.links || []);
    nowFrame = st.nowFrame ?? nowFrame;
    if (instant || reduce) snap();
    animating = true;
    kick();
  }

  function snap() {
    sCur.set(sTgt); cCur.set(cTgt);
    for (const L of Object.values(edgeLayers)) L.aCur.set(L.aTgt);
    planeAlphaCur.set(planeAlphaTgt);
  }

  function setLinks(list) {       // [[x1,y1,z1,x2,y2,z2], hex, alpha]
    if (links) { scene.remove(links); links.geometry.dispose(); links.material.dispose(); links = null; }
    if (!list.length) return;
    const pos = new Float32Array(list.length * 6), col = new Float32Array(list.length * 8);
    const tmp = new THREE.Color();
    list.forEach(([p, hex, a], i) => {
      pos.set(p, i * 6);
      tmp.set(hex);
      col.set([tmp.r, tmp.g, tmp.b, a, tmp.r, tmp.g, tmp.b, a], i * 8);
    });
    const g = new THREE.BufferGeometry();
    g.setAttribute("position", new THREE.BufferAttribute(pos, 3));
    g.setAttribute("color", new THREE.BufferAttribute(col, 4));
    links = new THREE.LineSegments(g, new THREE.LineBasicMaterial({ vertexColors: true, transparent: true, depthWrite: false }));
    links.renderOrder = 4;
    scene.add(links);
  }

  function setLayerVisible(key, on) {
    const L = edgeLayers[key];
    if (L) { L.obj.visible = on; kick(); }
  }

  // ----------------------------------------------------------------- labels (HTML overlay)
  let labelEls = [], nowFrame = null, nowEl = null;
  function buildLabels() {
    labelsEl.innerHTML = "";
    labelEls = [];
    const add = (txt, cls, p) => {
      const el = document.createElement("span");
      el.className = "sgm-lab " + (cls || "");
      el.textContent = txt;
      labelsEl.appendChild(el);
      labelEls.push({ el, p: new THREE.Vector3(...p) });
      return el;
    };
    const h = GEO.PH / 2, w = GEO.PW / 2;
    for (let f = 0; f < nFrames; f += 15) add(String(f), "tick", [X(f), -h - 0.12, w + 0.02]);
    add("frame", "tick axis", [X(nFrames - 1) + 0.45, -h - 0.12, w]);
    add("Anchor", "anchor", [X(0) - GEO.ANCHOR_GAP, h + 0.14, 0]);
    nowEl = document.createElement("span");
    nowEl.className = "sgm-lab now";
    labelsEl.appendChild(nowEl);
  }
  const v3 = new THREE.Vector3();
  function placeLabels(wPx, hPx) {
    for (const L of labelEls) {
      v3.copy(L.p).project(camera);
      const vis = v3.z < 1 && v3.x > -1.1 && v3.x < 1.1 && v3.y > -1.1 && v3.y < 1.1;
      const d = vis ? "" : "none";
      if (L.d !== d) { L.el.style.display = d; L.d = d; }
      if (vis) {
        const tr = `translate(${Math.round(((v3.x + 1) / 2) * wPx)}px, ${Math.round(((1 - v3.y) / 2) * hPx)}px)`;
        if (L.tr !== tr) { L.el.style.transform = tr; L.tr = tr; }
      }
    }
    if (nowFrame != null && nowEl) {
      v3.set(X(nowFrame), GEO.PH / 2 + 0.16, 0).project(camera);
      if (nowEl.textContent !== nowLabel) nowEl.textContent = nowLabel;
      const tr = `translate(${Math.round(((v3.x + 1) / 2) * wPx)}px, ${Math.round(((1 - v3.y) / 2) * hPx)}px)`;
      if (nowEl._tr !== tr) { nowEl.style.transform = tr; nowEl._tr = tr; }
    }
  }
  let nowLabel = "";
  function setNowLabel(s) { nowLabel = s; kick(); }

  // ----------------------------------------------------------------- camera
  // Fit the whole stack (Anchor bank to newest frame) into the canvas, leaving room for the overlays.
  let viewAngles = { phi: 44, el: 21 };
  let fitLast = -1, userMoved = false, camAnim = null;
  controls.addEventListener("start", () => { userMoved = true; camAnim = null; });
  // fit [Anchor bank .. frame lastF]; animate unless instant / reduced motion
  function fitTo(lastF, instant) {
    lastF = Math.max(20, Math.min(nFrames - 1, lastF ?? nFrames - 1));
    fitLast = lastF;
    const from = { p: camera.position.clone(), t: controls.target.clone() };
    resetView(lastF);
    if (instant || reduce) return;
    const to = { p: camera.position.clone(), t: controls.target.clone() };
    camera.position.copy(from.p); controls.target.copy(from.t);
    camAnim = { from, to, t0: performance.now(), dur: 650 };
  }
  function autoFit(lastF, instant) {
    if (userMoved) return;
    if (Math.abs((lastF ?? nFrames - 1) - fitLast) < 1) return;
    fitTo(lastF, instant);
  }
  function resetView(lastF) {
    const w = host.clientWidth || 800, hh = host.clientHeight || 450;
    const m = opts.margins ? opts.margins() : { top: 80, bottom: 90, side: 16 };
    const nx0 = -1 + (2 * m.side) / w, nx1 = 1 - (2 * m.side) / w;
    const ny0 = -1 + (2 * m.bottom) / hh, ny1 = 1 - (2 * m.top) / hh;
    const narrow = w / hh < 1.5;          // phones: look more along the time axis so the stack is shorter on screen
    const phi = ((narrow ? 30 : viewAngles.phi) * Math.PI) / 180, el = ((narrow ? 24 : viewAngles.el) * Math.PI) / 180;
    const dir = new THREE.Vector3(Math.cos(el) * Math.cos(phi), Math.sin(el), Math.cos(el) * Math.sin(phi)).normalize();
    const h = GEO.PH / 2 + 0.2, z = GEO.PW / 2;
    const xs = [X(0) - GEO.ANCHOR_GAP, X(lastF ?? nFrames - 1)];
    const corners = [];
    for (const x of xs) for (const y of [-h, h]) for (const zz of [-z, z]) corners.push(new THREE.Vector3(x, y, zz));
    const target = new THREE.Vector3(0, 0, 0);
    let d = 20;
    const p = new THREE.Vector3(), right = new THREE.Vector3(), up = new THREE.Vector3();
    camera.aspect = w / hh;
    camera.updateProjectionMatrix();
    for (let it = 0; it < 40; it++) {
      camera.position.copy(target).addScaledVector(dir, d);
      camera.up.set(0, 1, 0);
      camera.lookAt(target);
      camera.updateMatrixWorld(true);
      let x0 = 9, x1 = -9, y0 = 9, y1 = -9;
      for (const c of corners) {
        p.copy(c).project(camera);
        x0 = Math.min(x0, p.x); x1 = Math.max(x1, p.x); y0 = Math.min(y0, p.y); y1 = Math.max(y1, p.y);
      }
      const sx = (x1 - x0) / (nx1 - nx0), sy = (y1 - y0) / (ny1 - ny0);
      const dcx = (x0 + x1) / 2 - (nx0 + nx1) / 2, dcy = (y0 + y1) / 2 - (ny0 + ny1) / 2;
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
    kick();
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
      for (const h of hits) if (sCur[h.instanceId] > 0.01) return { kind: "node", i: h.instanceId };
    }
    if (anchorsMesh) {
      const hits = ray.intersectObject(anchorsMesh, false);
      for (const h of hits) if (h.instanceId < aN) return { kind: "anchor", i: h.instanceId };
    }
    if (planes) {
      const hits = ray.intersectObject(planes, false);
      for (const h of hits) {
        const f = Math.floor(h.faceIndex / 2);
        if (planeAlphaCur[f] > 0.04) return { kind: "plane", i: f };
      }
    }
    return null;
  }
  let downAt = null;
  renderer.domElement.addEventListener("pointerdown", (e) => { downAt = [e.clientX, e.clientY]; });
  renderer.domElement.addEventListener("pointerup", (e) => {
    if (!downAt) return;
    const moved = Math.hypot(e.clientX - downAt[0], e.clientY - downAt[1]);
    downAt = null;
    if (moved < 5) opts.onPick?.(pick(e.clientX, e.clientY), e);
  });
  let hoverReq = null;
  renderer.domElement.addEventListener("pointermove", (e) => {
    if (e.pointerType === "touch") return;
    hoverReq = [e.clientX, e.clientY];
    wake();
  });
  renderer.domElement.addEventListener("pointerleave", () => { hoverReq = null; opts.onHover?.(null); });

  // ----------------------------------------------------------------- loop
  // Render on demand: a frame is requested only when something changed (state, camera, hover, resize),
  // and frames keep coming only while a transition, a camera animation or orbit damping is in progress.
  let dirty = true, animating = false, active = false, raf = 0, last = 0, cursor = "";
  function wake() { if (active && !raf) { raf = requestAnimationFrame(step); } }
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

  let layers = [];
  function step(now) {
    raf = 0;
    if (!active) { last = 0; return; }
    const dt = last ? Math.min(0.1, (now - last) / 1000) : 1 / 60;
    last = now;
    let more = false;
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
      const a = 1 - Math.exp(-dt / 0.085);
      let moving = false, nm = false;
      for (let i = 0; i < N; i++) {
        const d = sTgt[i] - sCur[i];
        if (d > 1e-4 || d < -1e-4) { sCur[i] += d * a; nm = true; } else if (d) { sCur[i] = sTgt[i]; nm = true; }
      }
      for (let i = 0; i < N * 3; i++) {
        const d = cTgt[i] - cCur[i];
        if (d > 1e-3 || d < -1e-3) { cCur[i] += d * a; nm = true; } else if (d) { cCur[i] = cTgt[i]; nm = true; }
      }
      if (nodes && nm) writeNodes(false);
      for (const L of layers) {
        let mv = false;
        for (let j = 0; j < L.M; j++) {
          const d = L.aTgt[j] - L.aCur[j];
          if (d > 2e-3 || d < -2e-3) { L.aCur[j] += d * a; mv = true; } else if (d) { L.aCur[j] = L.aTgt[j]; mv = true; }
        }
        if (mv || L.recolor) { writeEdges(L); L.recolor = false; }
        moving = moving || mv;
      }
      let pm = false;
      for (let f = 0; f < nFrames; f++) {
        const d = planeAlphaTgt[f] - planeAlphaCur[f];
        if (d > 2e-3 || d < -2e-3) { planeAlphaCur[f] += d * a; pm = true; } else if (d) { planeAlphaCur[f] = planeAlphaTgt[f]; pm = true; }
        if (pm) for (let k = 0; k < 4; k++) planeCol[(f * 4 + k) * 4 + 3] = planeAlphaCur[f];
      }
      if (pm) planes.geometry.attributes.color.needsUpdate = true;
      animating = moving || nm || pm;
      if (animating) more = true;
      dirty = true;
    }
    if (hoverReq) {
      const h = pick(hoverReq[0], hoverReq[1]);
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

  buildPlanes(opts.index);
  resize();
  fitTo(nFrames - 1, true);

  return {
    setRun, setState, setLayerVisible, setActive, resize, setNowLabel,
    resetView: (lastF) => { userMoved = false; fitTo(lastF); },
    autoFit,
    nodeWorld: (i) => [nodePos[i * 3], nodePos[i * 3 + 1], nodePos[i * 3 + 2]],
    anchorWorld: anchorPos,
    anchorWorldOf: (a) => [X(0) - GEO.ANCHOR_GAP, YofCy(a[1]), ZofCx(a[0])],
    planeCenter: (f) => [X(f), 0, 0],
    renderOnce: kick,
    get domElement() { return renderer.domElement; },
    hasTexture: () => !!atlasTex,
  };
}
