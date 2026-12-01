// CM-1025 / Sway 11-30: in a sunlit classroom world (white box), the strip where the window wall meets the floor (and the wall just
// below the windows) flickers while the camera moves, like z-fighting. This opens a classroom world in the CineMap editor on the Mac,
// puts the camera low near the window wall looking along it, moves it in small steps and screenshots every step; per step the
// per-pixel flip rate (a pixel whose luma goes up then down, or down then up, by >= T over two steps) against a static baseline.
// Then names the surfaces: rays through the flipping pixels (and a grid over the view) list every surface within 1 cm of the first
// hit (own ray / triangle code over the scene's meshes): mesh label (kind, part tag, material type, side, depthWrite, polygonOffset,
// renderOrder, visible), gap and normal agreement. Variants: as is; shadow maps frozen; FIX (MODE=fix:<name>) monkeypatched in-page.
// No generation, no credits, nothing saved (the world is not edited: camera only; patches are in-page and dropped with the page).
// Public repo: the log prints numbers and code labels only (no ids, no names, no URLs). Screenshots stay on this Mac (OUT).
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { OUT, launch, dismiss, sleep, log, result, save } from './lib.mjs';

const CM = process.env.CM_HOST || 'pr-11305.cinemap.space';
const KEEP = path.join(os.homedir(), '.film-set-e2e', 'zfight-scene.txt'); // the chosen world, kept on this Mac only
const MODE = process.env.MODE && process.env.MODE !== 'frame' ? process.env.MODE : 'node';
const STUDIO = /studio/.test(MODE);
const STEPS = Math.max(8, Math.min(60, Number(process.env.CYCLES) || 24));
const scrub = (s) => String(s ?? '').replace(/https?:\/\/\S+/g, '<url>').replace(/[0-9a-f]{8}-[0-9a-f-]{27,}/gi, '<id>').replace(/\b[0-9a-f]{16,}\b/gi, '<hex>').slice(0, 240);

const { ctx, page } = await launch();
const pageErr = []; page.on('pageerror', (e) => { if (pageErr.length < 20) pageErr.push(scrub(e?.message)); });
const dec = await ctx.newPage(); // decodes screenshots and keeps the frames (about:blank, no network)

/** In the editor frame: helpers on window.__zf */
function install() {
  if (window.__zf) return 'already';
  const W = window.__workshop, R = W.renderer, cam = W.camera;
  const V3 = cam.position.constructor, M4 = cam.matrixWorld.constructor;
  const Z = (window.__zf = {});
  const effVis = (o) => { for (let p = o; p; p = p.parent) if (p.visible === false) return false; return true; };
  const kitSafe = (s) => String(s ?? '').replace(/^kit:.*/, 'kit').replace(/[0-9a-f]{8}-[0-9a-f-]{27,}/gi, '<id>').slice(0, 40);
  const ownerOf = (m) => { for (let a = m; a; a = a.parent) { const o = a.userData?.obj; if (o) return o; } return null; };
  const partOf = (m, fi) => { const P = m.geometry?.userData?.parts; if (!P || fi == null) return m.userData?.part ?? ''; for (let q = 0; q * 2 < P.ranges.length; q++) { const s = P.ranges[q * 2], c = P.ranges[q * 2 + 1]; if (fi >= s && fi < s + c) return P.names[q]; } return ''; };
  const roomOf = (m) => { for (let a = m; a; a = a.parent) if (a.userData?.indoorRoom) return a; return null; };
  const wallOf = (m) => { for (let a = m; a; a = a.parent) { if (a.userData?.indoorCut) return `${a.parent?.userData?.indoorWall ?? '?'}:${a.userData.indoorCut}`; if (a.userData?.indoorRoom) break; } return ''; };
  Z.label = (m, fi) => {
    const o = ownerOf(m), mt = [].concat(m.material)[0] ?? {};
    const kind = kitSafe(o?.kind?.id ?? o?.kind ?? (m.name?.startsWith('director') || m.name?.startsWith('ambience') ? m.name : ''));
    const part = kitSafe(partOf(m, fi));
    return `${kind || '-'}|${kitSafe(m.name) || '-'}|${part || '-'}|${wallOf(m) || '-'}|${m.isInstancedMesh ? 'inst|' : ''}${mt.type ?? '?'}|s${mt.side ?? '?'}|dw${mt.depthWrite ? 1 : 0}|dt${mt.depthTest === false ? 0 : 1}|po${mt.polygonOffset ? `${mt.polygonOffsetFactor},${mt.polygonOffsetUnits}` : 0}|ro${m.renderOrder}|tr${mt.transparent ? 1 : 0}|v${effVis(m) ? 1 : 0}`;
  };
  // ---- the scene's meshes and a ray / triangle intersector (no THREE.Raycaster reachable here) ----
  const meshes = () => { const out = []; W.scene.traverse((m) => { if ((m.isMesh || m.isInstancedMesh) && m.geometry?.attributes?.position && !m.isSkinnedMesh) out.push(m); }); return out; };
  const _o = new V3(), _d = new V3(), _lo = new V3(), _ld = new V3(), _p = new V3(), _inv = new M4(), _mi = new M4(), _mw = new M4(), _a = new V3(), _b = new V3(), _c = new V3(), _e1 = new V3(), _e2 = new V3(), _h = new V3(), _s = new V3(), _q = new V3(), _n = new V3();
  const sph = (m) => { const g = m.geometry; if (!g.boundingSphere) g.computeBoundingSphere(); return g.boundingSphere; };
  function hitMesh(m, M, out, maxD) {
    const bs = sph(m); if (!bs) return;
    // world bounding sphere vs ray
    _c.copy(bs.center).applyMatrix4(M); const sc = Math.max(Math.hypot(M.elements[0], M.elements[1], M.elements[2]), Math.hypot(M.elements[4], M.elements[5], M.elements[6]), Math.hypot(M.elements[8], M.elements[9], M.elements[10]));
    const r = bs.radius * sc; _s.copy(_c).sub(_o); const tc = _s.dot(_d); const d2 = _s.lengthSq() - tc * tc; if (d2 > r * r || tc + r < 0 || tc - r > maxD) return;
    _inv.copy(M).invert(); _lo.copy(_o).applyMatrix4(_inv); _ld.copy(_o).add(_d).applyMatrix4(_inv).sub(_lo);
    const pos = m.geometry.attributes.position, idx = m.geometry.index, nT = (idx ? idx.count : pos.count) / 3;
    const dr = m.geometry.drawRange; const t0 = Math.floor((dr?.start ?? 0) / 3), t1 = Math.min(nT, dr && Number.isFinite(dr.count) ? Math.floor((dr.start + dr.count) / 3) : nT);
    for (let t = t0; t < t1; t++) {
      const i0 = idx ? idx.getX(3 * t) : 3 * t, i1 = idx ? idx.getX(3 * t + 1) : 3 * t + 1, i2 = idx ? idx.getX(3 * t + 2) : 3 * t + 2;
      _a.fromBufferAttribute(pos, i0); _b.fromBufferAttribute(pos, i1); _c.fromBufferAttribute(pos, i2);
      _e1.subVectors(_b, _a); _e2.subVectors(_c, _a); _h.crossVectors(_ld, _e2); const det = _e1.dot(_h); if (Math.abs(det) < 1e-12) continue;
      const f = 1 / det; _s.subVectors(_lo, _a); const u = f * _s.dot(_h); if (u < 0 || u > 1) continue; _q.crossVectors(_s, _e1); const v = f * _ld.dot(_q); if (v < 0 || u + v > 1) continue; const tt = f * _e2.dot(_q); if (tt <= 0) continue;
      _p.copy(_ld).multiplyScalar(tt).add(_lo).applyMatrix4(M); const dist = _p.distanceTo(_o); if (dist > maxD) continue;
      _n.crossVectors(_e1, _e2).normalize(); _mi.copy(M); _n.transformDirection(_mi); // world normal (scale ignored: fine for direction)
      out.push({ m, t, dist, nx: _n.x, ny: _n.y, nz: _n.z, facing: Math.sign(det) });
    }
  }
  Z.castRay = (o, d, list, maxD = 200) => {
    _o.set(o[0], o[1], o[2]); _d.set(d[0], d[1], d[2]).normalize(); const out = [];
    for (const m of list) {
      if (m.isInstancedMesh) { const n = Math.min(m.count, 512); for (let k = 0; k < n; k++) { m.getMatrixAt(k, _mw); _mw.premultiply(m.matrixWorld); hitMesh(m, _mw, out, maxD); } }
      else hitMesh(m, m.matrixWorld, out, maxD);
    }
    out.sort((p, q) => p.dist - q.dist); return out;
  };
  Z.cast = (px, py, list, maxD = 200) => {
    const rect = R.domElement.getBoundingClientRect();
    cam.updateMatrixWorld(); const o = new V3().setFromMatrixPosition(cam.matrixWorld);
    const d = new V3(((px - rect.left) / rect.width) * 2 - 1, -((py - rect.top) / rect.height) * 2 + 1, 0.5).unproject(cam).sub(o).normalize();
    return Z.castRay(o.toArray(), d.toArray(), list, maxD);
  };
  /** what is under a pixel: the first visible surface and every surface (visible or not) within `band` metres behind it */
  Z.stack = (px, py, list, band = 0.01, ray = null) => {
    const hs = ray ? Z.castRay(ray[0], ray[1], list, 5) : Z.cast(px, py, list); const seen = (m) => { const mt = [].concat(m.material)[0]; return effVis(m) && !(mt?.transparent && !(mt.opacity > 0.01)); }; const vis = hs.filter((h) => seen(h.m)); if (!vis.length) return null;
    const h0 = vis[0]; const near = hs.filter((h) => h !== h0 && h.dist - h0.dist < band && h.dist >= h0.dist - band);
    return { d: h0.dist, l0: Z.label(h0.m, h0.t), n0: [h0.nx, h0.ny, h0.nz], others: near.map((h) => ({ l: Z.label(h.m, h.t), gap: +(h.dist - h0.dist).toFixed(5), dot: +(h.nx * h0.nx + h.ny * h0.ny + h.nz * h0.nz).toFixed(3), same: h.m === h0.m, vis: effVis(h.m) })) };
  };
  Z.meshes = meshes; Z.effVis = effVis;
  // ---- rooms and the window wall ----
  Z.rooms = () => { const out = []; W.scene.traverse((a) => { if (a.userData?.indoorRoom) out.push(a); }); return out; };
  Z.windowWall = () => {
    let best = null;
    for (const Rm of Z.rooms()) {
      let o = ownerOf(Rm); if (!o) Rm.traverse((m) => { if (!o && m.userData?.obj) o = m.userData.obj; });
      const aps = Array.isArray(o?.p?.apertures) ? o.p.apertures : null;
      for (const WG of Rm.children) {
        const u = WG.userData; if (!u?.indoorWall) continue;
        let win = 0;
        if (aps) win = aps.filter((x) => x.wall === u.indoorWall && (x.type ?? 'window') === 'window').length;
        else { const names = new Set(); WG.traverse((m) => { const P = m.geometry?.userData?.parts; if (P) for (const nm of P.names) if (/^(open:|sill|lining|sash|pane|glass)/.test(nm)) names.add(nm); }); win = names.size ? 1 : 0; }
        if (!best || win > best.win || (win === best.win && u.len > best.len)) best = { Rm, WG, win, len: u.len, wall: u.indoorWall, aps: !!aps, kind: kitSafe(o?.kind?.id ?? ''), allWins: aps ? aps.filter((x) => (x.type ?? 'window') === 'window').map((x) => x.wall).join('') : null };
      }
    }
    return best;
  };
  /** camera pose next to the window wall: low, `inw` metres in from it, `along` from one end, looking along it toward the other end */
  Z.pose = ({ end = 0, eye = 0.9, inw = 0.8, along = 0.7, lookY = 0.3, lookIn = 0.3 } = {}) => {
    const B = Z.windowWall(); if (!B) return null; const u = B.WG.userData, info = B.Rm.userData.indoorRoom, M = B.Rm.matrixWorld;
    const a = end ? u.b : u.a, b = end ? u.a : u.b, L = Math.hypot(b[0] - a[0], b[1] - a[1]), ux = (b[0] - a[0]) / L, uz = (b[1] - a[1]) / L, ix = -u.normal[0], iz = -u.normal[1];
    const P = new V3(a[0] + ux * along + ix * inw, info.floorY + eye, a[1] + uz * along + iz * inw).applyMatrix4(M);
    const T = new V3(b[0] - ux * 0.3 + ix * lookIn, info.floorY + lookY, b[1] - uz * 0.3 + iz * lookIn).applyMatrix4(M);
    const U = new V3(ux, 0, uz).transformDirection(M);
    return { P: P.toArray(), T: T.toArray(), U: U.toArray(), win: B.win, wall: B.wall, len: +B.len.toFixed(2), kind: B.kind, aps: B.aps, allWins: B.allWins, floorY: +info.floorY.toFixed(3), cutH: info.cutH, h: info.h, t: info.t };
  };
  const isGround = (m) => { const G = W.ground?.group ?? W.ground?.mesh; for (let a = m; a; a = a.parent) if (a === G) return true; return false; };
  /** meshes whose world box meets the strip by the window wall (room-local: along 0..len, inward -0.25..0.7 m, floor -0.3..+1.4 m); terrain excluded (heightAt) */
  Z.near = () => {
    const B = Z.windowWall(); if (!B) return { list: [] }; const u = B.WG.userData, info = B.Rm.userData.indoorRoom, M = B.Rm.matrixWorld;
    const a = u.a, b = u.b, L = Math.hypot(b[0] - a[0], b[1] - a[1]), ux = (b[0] - a[0]) / L, uz = (b[1] - a[1]) / L, ix = -u.normal[0], iz = -u.normal[1];
    const loc = (al, inw, y) => new V3(a[0] + ux * al + ix * inw, info.floorY + y, a[1] + uz * al + iz * inw).applyMatrix4(M);
    let mn = [1e9, 1e9, 1e9], mx = [-1e9, -1e9, -1e9];
    for (const al of [-0.2, L + 0.2]) for (const inw of [-0.25, 0.7]) for (const y of [-0.3, 1.4]) { const p = loc(al, inw, y).toArray(); mn = mn.map((v, k) => Math.min(v, p[k])); mx = mx.map((v, k) => Math.max(v, p[k])); }
    const list = [], c = new V3();
    for (const m of meshes()) {
      if (isGround(m) || !effVis(m)) continue; const g = m.geometry; if (!g.boundingBox) g.computeBoundingBox(); const bb = g.boundingBox; if (!bb) continue;
      const Ms = m.isInstancedMesh ? null : m.matrixWorld; let lo = [1e9, 1e9, 1e9], hi = [-1e9, -1e9, -1e9];
      if (!Ms) { if (!m.boundingBox) m.computeBoundingBox?.(); const wb = m.boundingBox?.clone?.().applyMatrix4(m.matrixWorld); if (!wb) continue; lo = wb.min.toArray(); hi = wb.max.toArray(); }
      else for (const x of [bb.min.x, bb.max.x]) for (const y of [bb.min.y, bb.max.y]) for (const z of [bb.min.z, bb.max.z]) { c.set(x, y, z).applyMatrix4(Ms); lo = [Math.min(lo[0], c.x), Math.min(lo[1], c.y), Math.min(lo[2], c.z)]; hi = [Math.max(hi[0], c.x), Math.max(hi[1], c.y), Math.max(hi[2], c.z)]; }
      if (hi[0] < mn[0] || lo[0] > mx[0] || hi[1] < mn[1] || lo[1] > mx[1] || hi[2] < mn[2] || lo[2] > mx[2]) continue;
      list.push(m);
    }
    return { list, B, loc, L, ux, uz, ix, iz, info, M };
  };
  /** rays straight down onto the floor strip and straight at the wall face: every surface within 4 mm of the first one; terrain height vs the floor */
  Z.strip = () => {
    const N = Z.near(); if (!N.list.length) return null; const { list, loc, L, info, M } = N; const t0 = performance.now();
    const down = new V3(0, -1, 0).transformDirection(M).toArray(), toWall = new V3(N.B.WG.userData.normal[0], 0, N.B.WG.userData.normal[1]).transformDirection(M).toArray();
    const agg = { floor: new Map(), wall: new Map() }, top = { floor: new Map(), wall: new Map() };
    const add = (Mp, k, d) => { const e = Mp.get(k) ?? { n: 0, gaps: [], dots: [], at: [] }; e.n++; if (d) { if (e.gaps.length < 5) e.gaps.push(d.gap); if (e.dots.length < 5) e.dots.push(d.dot); if (d.at && e.at.length < 5) e.at.push(d.at); } Mp.set(k, e); };
    const probe = (which, o, d, at) => { const s = Z.stack(0, 0, list, 0.004, [o, d]); if (!s) return; add(top[which], s.l0); for (const x of s.others) if (Math.abs(x.dot) > 0.9) add(agg[which], `${s.l0}  ||  ${x.l}${x.same ? ' [same mesh]' : ''}${x.vis ? '' : ' [hidden]'}`, { ...x, at }); };
    const n = 48;
    for (let i = 0; i < n; i++) {
      const al = 0.05 + (L - 0.1) * (i + 0.5) / n;
      for (const inw of [0.005, 0.012, 0.02, 0.035, 0.06, 0.1, 0.2, 0.4]) probe('floor', loc(al, inw, 0.6).toArray(), down, `${(al / L).toFixed(2)}/${inw}`);
      for (const y of [0.01, 0.03, 0.05, 0.08, 0.095, 0.11, 0.2, 0.4, 0.7, 0.85, 0.95]) probe('wall', loc(al, 0.5, y).toArray(), toWall, `${(al / L).toFixed(2)}/${y}`);
    }
    // terrain under the room: heightAt vs the floor's top (world), on the strip and on a grid over the room
    const fy = new V3(0, info.floorY, 0).applyMatrix4(M).y; let tmin = 1e9, tmax = -1e9, close = 0, above = 0, cnt = 0;
    const poly = info.poly; const xs = poly.map((p) => p[0]), zs = poly.map((p) => p[1]);
    for (let gx = 0; gx <= 30; gx++) for (let gz = 0; gz <= 30; gz++) {
      const lx = Math.min(...xs) + (Math.max(...xs) - Math.min(...xs)) * gx / 30, lz = Math.min(...zs) + (Math.max(...zs) - Math.min(...zs)) * gz / 30;
      const p = new V3(lx, 0, lz).applyMatrix4(M); let h = NaN; try { h = W.ground?.heightAt?.(p.x, p.z); } catch {} if (!Number.isFinite(h)) continue;
      const dd = h - fy; cnt++; tmin = Math.min(tmin, dd); tmax = Math.max(tmax, dd); if (Math.abs(dd) < 0.003) close++; if (dd > 0.003) above++;
    }
    const out = (Mp) => [...Mp.entries()].sort((p, q) => q[1].n - p[1].n).slice(0, 12).map(([k, e]) => ({ k, n: e.n, gaps: e.gaps, dots: e.dots, at: e.at }));
    return { meshes: list.length, ms: Math.round(performance.now() - t0), floorTopY: +fy.toFixed(4), floorPairs: out(agg.floor), floorTop: out(top.floor), wallPairs: out(agg.wall), wallTop: out(top.wall), terrain: { n: cnt, minBelowFloor: +tmin.toFixed(4), max: +tmax.toFixed(4), within3mm: close, above3mm: above }, underlay: (() => { let u = null; W.scene.traverse((m) => { if (m.name === 'director-look-underlay') u = { y: +m.position.y.toFixed(4), vis: effVis(m) }; }); return u; })() };
  };
  Z.setCam = (P, T) => {
    try { window.__nodeIdle?.wake?.('zf'); } catch {}
    // the interior's own first-person camera owns the view when it is on (interior/cam.js): set its pose (S.p, yaw, pitch) and push
    const IC = (() => { try { return window.__interior?.cam ?? null; } catch { return null; } })();
    if (IC?.S?.on) {
      const S = IC.S, dx = T[0] - P[0], dy = T[1] - P[1], dz = T[2] - P[2], L = Math.hypot(dx, dy, dz) || 1;
      S.p.set(P[0], P[1], P[2]); S.yaw = S.yawT = Math.atan2(-dx / L, -dz / L); S.pitch = S.pitchT = Math.asin(Math.max(-1, Math.min(1, dy / L)));
      S.vel.set(0, 0, 0); S.goal = null; S.keys?.clear?.(); try { IC.cancelTween?.(); } catch {} IC.push(); Z.via = 'interior'; cam.updateMatrixWorld(); return;
    }
    Z.via = 'controls';
    const C = W.controls;
    // MODE lit: the orbit controls clamp the polar angle (maxPolarAngle) and the distance (minDistance), so a flat look along a wall from 1 m was
    // lifted by cos(maxPolar) x distance to the target (runs 153-165: 5.6 m in W1, 3.9 m in W2 / W3). Z.free lifts both limits in this page only.
    if (C && Z.free && !Z._ctl) { Z._ctl = { mp: C.maxPolarAngle, md: C.minDistance }; C.maxPolarAngle = Math.PI - 0.02; C.minDistance = 0.05; }
    if (C && !Z.free && Z._ctl) { C.maxPolarAngle = Z._ctl.mp; C.minDistance = Z._ctl.md; Z._ctl = null; }
    if (C?.target) C.target.set(T[0], T[1], T[2]);
    cam.position.set(P[0], P[1], P[2]); cam.lookAt(T[0], T[1], T[2]);
    if (C?.update) { const dmp = C.enableDamping; C.enableDamping = false; C.update(); C.enableDamping = dmp; }
    cam.updateMatrixWorld();
  };
  Z.camAt = () => cam.position.toArray();
  // the share page bridge's soft world edge (apps/web/static/editor-bridge.js softEdge: a world-size plane at y = 0.15, background colour, alpha map
  // opaque only in the outer band of the ground field): where it is, what alpha it has over the window-wall strip, and per render its opacity
  Z.edgeMesh = () => { let e = null; W.scene.traverse((m) => { if (!e && m.name === 'edge-soft') e = m; }); return e; };
  Z.edge = () => {
    const e = Z.edgeMesh(); if (!e) return null; const mt = e.material, img = mt.alphaMap?.image; let g = null; try { g = img?.getContext?.('2d'); } catch {}
    const N = img?.width ?? 0, D = g && N ? g.getImageData(0, 0, N, N).data : null; const s = e.scale.x;
    const alphaAt = (x, z) => { if (!D) return null; const i = Math.min(N - 1, Math.max(0, Math.floor(((x - e.position.x) / s + 0.5) * N))), j = Math.min(N - 1, Math.max(0, Math.floor(((z - e.position.z) / s + 0.5) * N))); return D[(j * N + i) * 4]; };
    const NB = Z.near(); const pts = [];
    if (NB.list) for (let i = 0; i <= 8; i++) for (const inw of [0.02, 0.2, 1.0, 3.0]) { const p = NB.loc(NB.L * i / 8, inw, 0); pts.push(alphaAt(p.x, p.z)); }
    const rc = new V3(); NB.B?.Rm.getWorldPosition(rc);
    let ring = null; try { ring = !!W.ambience?.modules?.get?.('horizon')?.stats?.().shown; } catch {}
    return { vis: effVis(e), opacity: mt.opacity, y: +e.position.y.toFixed(3), scale: +s.toFixed(1), half: W.ground?.field?.half ?? null, ring, ambRingOn: !!W.ambience?.ringOn, roomAt: rc.toArray().map((v) => +v.toFixed(2)), stripAlpha: pts, po: [mt.polygonOffsetFactor, mt.polygonOffsetUnits], dw: mt.depthWrite };
  };
  Z.recEdge = (on) => {
    const e = Z.edgeMesh(); if (!e) return null;
    if (on) { Z.eOps = []; if (!e.__zf) { const f = e.onBeforeRender; e.onBeforeRender = function (...a) { const r = f?.apply(this, a); if (Z.eOps) Z.eOps.push(this.material.opacity); return r; }; e.__zf = true; } return 'on'; }
    const o = Z.eOps ?? []; Z.eOps = null; let flips = 0; for (let i = 1; i < o.length; i++) if (o[i] !== o[i - 1]) flips++;
    return { renders: o.length, flips, ones: o.filter((v) => v > 0.5).length };
  };
  Z.canvasRect = () => { const r = R.domElement.getBoundingClientRect(); return { x: r.left, y: r.top, w: r.width, h: r.height }; };
  // projection actually used (near-lift may push near out): read back from the projection matrix
  Z.depth = () => { const e = cam.projectionMatrix.elements; const persp = e[11] === -1; const near = persp ? e[14] / (e[10] - 1) : null, far = persp ? e[14] / (e[10] + 1) : null; return { camNear: cam.near, camFar: cam.far, near: near && +near.toFixed(4), far: far && +far.toFixed(1), fov: cam.fov, log: !!R.capabilities?.logarithmicDepthBuffer, rev: !!R.capabilities?.reversedDepthBuffer, webgpu: !!R.isWebGPURenderer, backend: String(W.renderBackend?.name ?? W.renderBackend?.kind ?? '') .slice(0, 20), dpr: devicePixelRatio, interior: (() => { try { return window.__interior?.mode ?? null; } catch { return null; } })(), nodeLite: !!window.__nodeLite, nearLift: (() => { try { const s = W.nearLift?.stats?.(); return s ? JSON.stringify(s).slice(0, 160) : null; } catch { return null; } })() }; };
  // shadow maps frozen / thawed
  Z.freezeShadows = (on) => { const SM = R.shadowMap; if (!SM) return 'nosm'; if (on) { Z._sm = { a: SM.autoUpdate }; SM.autoUpdate = false; SM.needsUpdate = false; W.scene.traverse((l) => { if (l.isLight && l.shadow) { l.shadow.__za = l.shadow.autoUpdate; l.shadow.autoUpdate = false; } }); } else if (Z._sm) { SM.autoUpdate = Z._sm.a; SM.needsUpdate = true; W.scene.traverse((l) => { if (l.isLight && l.shadow && '__za' in l.shadow) { l.shadow.autoUpdate = l.shadow.__za; delete l.shadow.__za; } }); } return 'ok'; };
  return { webgpu: !!R.isWebGPURenderer, meshes: meshes().length, rooms: Z.rooms().length };
}

/** in-page fix candidates (MODE=...,fix:<name>): each (on) applies, (false) undoes */
function installFixes() {
  const W = window.__workshop, Z = window.__zf; const F = (window.__zfFix = {});
  F.edgeoff = (on) => { const e = Z.edgeMesh(); if (!e) return 'noedge'; if (on) { F._v = e.visible; e.visible = false; return 'hidden'; } e.visible = F._v ?? true; return 'restored'; };
  // the window's inner sill board (part 'sill:in') 3 mm up: its top sits exactly on the top of the opening's bottom lining board (both s + LT)
  F.sillup = (on) => {
    const dy = on ? 0.003 : -0.003; let tris = 0, meshes = 0;
    W.scene.traverse((m) => { const P = m.geometry?.userData?.parts; if (!m.isMesh || !P) return; const pos = m.geometry.attributes.position; let hit = false;
      for (let q = 0; q * 2 < P.ranges.length; q++) { if (P.names[q] !== 'sill:in') continue; const a = P.ranges[q * 2], c = P.ranges[q * 2 + 1]; for (let v = 3 * a; v < 3 * (a + c); v++) pos.setY(v, pos.getY(v) + dy); tris += c; hit = true; }
      if (hit) { pos.needsUpdate = true; m.geometry.computeBoundingSphere(); m.geometry.computeBoundingBox(); meshes++; } });
    return `${on ? 'up' : 'down'} ${meshes} meshes ${tris} tris`;
  };
  F.edgelow = (on) => { const e = Z.edgeMesh(); if (!e) return 'noedge'; if (on) { F._y = e.position.y; e.position.y = -0.5; return 'y-0.5'; } e.position.y = F._y ?? 0.15; return 'restored'; };
  return Object.keys(F);
}

/** decode page: keeps luma frames, computes flips */
function decInstall() {
  const D = (window.__dz = { frames: [], w: 0, h: 0 });
  D.push = async (b64, scale) => {
    const bm = await createImageBitmap(await (await fetch(`data:image/png;base64,${b64}`)).blob());
    const w = Math.round(bm.width / scale), h = Math.round(bm.height / scale); const c = new OffscreenCanvas(w, h), g = c.getContext('2d', { willReadFrequently: true }); g.drawImage(bm, 0, 0, w, h);
    const d = g.getImageData(0, 0, w, h).data, L = new Uint8Array(w * h); for (let i = 0; i < w * h; i++) L[i] = (0.2126 * d[4 * i] + 0.7152 * d[4 * i + 1] + 0.0722 * d[4 * i + 2]) | 0;
    D.w = w; D.h = h; D.frames.push(L); return { w, h };
  };
  D.reset = () => { D.frames = []; };
  D.series = (pts) => pts.map((p) => D.frames.map((f) => f[p.y * D.w + p.x]));
  /** flips over the kept frames: per pixel count, rate, a 16 x 10 cell map (per mille), the top pixels (frame coords) */
  D.mean = () => { const f = D.frames[D.frames.length - 1]; if (!f) return null; let t = 0; for (let i = 0; i < f.length; i++) t += f[i]; return +(t / f.length).toFixed(1); };
  D.flips = (T = 10, topN = 160, minC = 2) => {
    const F = D.frames, n = F.length, N = D.w * D.h, cnt = new Uint16Array(N), chg = new Uint16Array(N);
    for (let i = 2; i < n; i++) { const a = F[i - 2], b = F[i - 1], c = F[i]; for (let p = 0; p < N; p++) { const d1 = b[p] - a[p], d2 = c[p] - b[p]; if (d2 >= T || d2 <= -T) chg[p]++; if ((d1 >= T && d2 <= -T) || (d1 <= -T && d2 >= T)) cnt[p]++; } }
    let tot = 0, px1 = 0, px3 = 0, ch = 0; for (let p = 0; p < N; p++) { tot += cnt[p]; ch += chg[p]; if (cnt[p] >= 1) px1++; if (cnt[p] >= 3) px3++; }
    const GW = 16, GH = 10, cells = new Array(GW * GH).fill(0), cn = new Array(GW * GH).fill(0);
    for (let y = 0; y < D.h; y++) for (let x = 0; x < D.w; x++) { const k = Math.min(GH - 1, (y * GH / D.h) | 0) * GW + Math.min(GW - 1, (x * GW / D.w) | 0); cells[k] += cnt[y * D.w + x]; cn[k]++; }
    const steps = Math.max(1, n - 2);
    const map = cells.map((v, k) => Math.round((1000 * v) / (cn[k] * steps)));
    // top pixels: the most flips, spread out (one per 6 x 6 block)
    const blk = new Map(); for (let p = 0; p < N; p++) { if (cnt[p] < minC) continue; const x = p % D.w, y = (p / D.w) | 0, key = `${(x / 6) | 0},${(y / 6) | 0}`; const b = blk.get(key); if (!b || cnt[p] > b.c) blk.set(key, { x, y, c: cnt[p] }); }
    const top = [...blk.values()].sort((p, q) => q.c - p.c).slice(0, topN);
    return { frames: n, w: D.w, h: D.h, rate: +((1e6 * tot) / (N * steps)).toFixed(1) /* flips per million pixel-steps */, changeRate: +((1e3 * ch) / (N * steps)).toFixed(2) /* per mille */, px1, px3, map, top };
  };
}

async function editorFrame(timeoutMs) {
  const until = Date.now() + timeoutMs;
  while (Date.now() < until) {
    for (const f of page.frames()) { const ok = await f.evaluate(() => !!(window.__workshop?.renderer && window.__workshop?.objects)).catch(() => false); if (ok) return f; }
    await sleep(2000);
  }
  return null;
}

/** the editor canvas' rect in page coordinates */
async function canvasClip(F) {
  const r = await F.evaluate(() => window.__zf.canvasRect());
  let ox = 0, oy = 0; const el = await F.frameElement().catch(() => null); if (el) { const b = await el.boundingBox(); if (b) { ox = b.x; oy = b.y; } }
  return { x: Math.max(0, ox + r.x), y: Math.max(0, oy + r.y), width: Math.floor(r.w), height: Math.floor(r.h) };
}

const SCALE = 2; // analyse at half the CSS resolution
async function grab(clip) { const b = await page.screenshot({ clip, scale: 'css', type: 'png', timeout: 30000 }); return dec.evaluate(({ b64, s }) => window.__dz.push(b64, s), { b64: b.toString('base64'), s: SCALE }); }

/** one measurement: static frames (baseline), then STEPS small moves along the wall; flips of each */
async function measure(F, pose, clip, { step = 0.004, name = '' } = {}) {
  const P0 = pose.P, T0 = pose.T, U = pose.U;
  await F.evaluate(({ P, T }) => window.__zf.setCam(P, T), { P: P0, T: T0 }); await sleep(1500);
  await dec.evaluate(() => window.__dz.reset());
  for (let i = 0; i < 8; i++) { await F.evaluate(({ P, T }) => window.__zf.setCam(P, T), { P: P0, T: T0 }); await sleep(140); await grab(clip); }
  const still = await dec.evaluate(() => window.__dz.flips(10, 0));
  await dec.evaluate(() => window.__dz.reset());
  let drift = 0, dv = null;
  for (let i = 0; i < STEPS; i++) {
    const k = i * step, P = P0.map((v, j) => v + U[j] * k), T = T0.map((v, j) => v + U[j] * k);
    await F.evaluate(({ P, T }) => window.__zf.setCam(P, T), { P, T }); await sleep(140);
    const at = await F.evaluate(() => window.__zf.camAt()); drift = Math.max(drift, Math.hypot(at[0] - P[0], at[1] - P[1], at[2] - P[2])); if (i === 0) dv = at.map((v, j) => +(v - P[j]).toFixed(2));
    await grab(clip);
    if (i === 0 && name) await page.screenshot({ path: path.join(OUT, `${name}.png`), clip }).catch(() => {});
  }
  const moving = await dec.evaluate(() => window.__dz.flips(10, 160));
  await F.evaluate(({ P, T }) => window.__zf.setCam(P, T), { P: P0, T: T0 });
  return { still: { rate: still.rate, changeRate: still.changeRate, px3: still.px3 }, moving, drift: +drift.toFixed(4), dv };
}

/** names the surfaces under the flipping pixels (and a grid): label sets within 1 cm of the first visible hit */
async function surfaces(F, pose, top) {
  await F.evaluate(({ P, T }) => window.__zf.setCam(P, T), { P: pose.P, T: pose.T }); await sleep(600);
  return F.evaluate(({ pts, scale }) => {
    const Z = window.__zf, list = Z.near().list, rect = Z.canvasRect(), t0 = performance.now();
    const agg = new Map(), first = new Map();
    const add = (M, k, d) => { const e = M.get(k) ?? { n: 0, gaps: [], dots: [] }; e.n++; if (d) { if (e.gaps.length < 6) e.gaps.push(d.gap); if (e.dots.length < 6) e.dots.push(d.dot); } M.set(k, e); };
    let none = 0;
    for (const p of pts) {
      if (performance.now() - t0 > 60000) break;
      const s = Z.stack(rect.x + p.x * scale + scale / 2, rect.y + p.y * scale + scale / 2, list); if (!s) { none++; continue; }
      add(first, s.l0);
      const co = s.others.filter((o) => Math.abs(o.dot) > 0.9);
      if (!co.length) add(agg, `${s.l0}  ||  (alone)`); else for (const o of co) add(agg, `${s.l0}  ||  ${o.l}${o.same ? ' [same mesh]' : ''}${o.vis ? '' : ' [hidden]'}`, o);
    }
    const out = (M) => [...M.entries()].sort((a, b) => b[1].n - a[1].n).slice(0, 12).map(([k, e]) => ({ k, n: e.n, gaps: e.gaps, dots: e.dots }));
    return { pts: pts.length, none, ms: Math.round(performance.now() - t0), meshes: list.length, under: out(agg), firstHit: out(first) };
  }, { pts: top.map((t) => ({ x: t.x, y: t.y })), scale: SCALE });
}

// ---- CM-1025 #2301 check (11-30): MODE tokens: kinds = the worlds holding the kinds the coplanar scan flagged worst; both = classroom + those;
// zfixoff = open worlds with ?zfix=off (only kinds built in this page are left untreated: server-built kinds stay treated); var:<name> = the
// label of this run's variant (before | on | off), used to keep close-ups and geometry sums on this Mac and compare them with other variants'.
const EDGEV = /\bedgeview\b/.test(MODE); // world-edge soft fade check (?amb=off), see edgeFlow
const NIGHT = /\bnight\b/.test(MODE); // the night reproduced by day, see nightFlow
const LIT = !NIGHT && /\blit\b/.test(MODE); // lighting pinned + one toggle at a time, see litFlow
const KINDS = !LIT && !NIGHT && /\bkinds\b|\bboth\b/.test(MODE), CLASS = !LIT && !NIGHT && ((!/\bkinds\b/.test(MODE) && !EDGEV) || /\bboth\b/.test(MODE));
const ZOFF = /zfixoff/.test(MODE);
const VAR = /var:([a-z0-9]+)/i.exec(MODE)?.[1] ?? (ZOFF ? 'off' : 'on');
const VARS = ['before', 'on', 'off', 'edge', 'edge2']; // variants compared on this Mac (edge = Cinemap #2302 edge-soft fix build, 12-01)
const CLOSE = path.join(os.homedir(), '.film-set-e2e', 'zfight-close'); fs.mkdirSync(CLOSE, { recursive: true }); // close-ups and sums, Mac only
const KEEPK = path.join(os.homedir(), '.film-set-e2e', 'zfight-kinds.json');
const TARGETS = ['in_hall', 'in_mezzanine', 'in_colonnade', 'in_grand_stair', 'p_eu_haussmann'];
const worldUrl = (id, zoff = ZOFF) => `https://${CM}/p/${id}${STUDIO ? (zoff ? '?zfix=off' : '') : `?embed=node&theme=dark&node_contract=1${zoff ? '&zfix=off' : ''}`}`;

/** in the editor frame: object helpers for a kind (poses next to its longest walls, a geometry sum, close-up poses), remote / local builds */
function installKinds() {
  const W = window.__workshop, Z = window.__zf, cam = W.camera; const V3 = cam.position.constructor, M4 = cam.matrixWorld.constructor;
  const ownerOf = (m) => { for (let a = m; a; a = a.parent) { const o = a.userData?.obj; if (o) return [o, o.g?.isObject3D ? o.g : a]; } return [null, null]; }; // root = the object's group (meshes carry userData.obj)
  const kidOf = (o) => String(o?.kind?.id ?? o?.kind ?? '');
  Z.builds = () => { // objects in the world by where their kind builds (remote = server, already treated; local = this page, ?zfix=off applies)
    const seen = new Set(); let remote = 0, local = 0, pending = 0; const per = {};
    W.scene.traverse((m) => { if (m.userData?.remotePending) pending++; const o = m.userData?.obj; if (!o || seen.has(o)) return; seen.add(o); const k = o.kind; const r = !!(k?.build?.__remote); if (r) remote++; else local++; const id = kidOf(o); if (/^(in_|p_eu_haussmann)/.test(id)) per[id] = r ? 'remote' : 'local'; });
    return { objects: seen.size, remote, local, pending, targets: per };
  };
  Z.inst = (kid) => { // the biggest instance of a kind: its root, its meshes, a rigid frame (rotation + position) and its box in that frame
    const by = new Map();
    for (const m of Z.meshes()) { if (m.isInstancedMesh || !Z.effVis(m)) continue; const [o, root] = ownerOf(m); if (!o || kidOf(o) !== kid) continue; let e = by.get(o); if (!e) by.set(o, (e = { o, root, meshes: [] })); e.meshes.push(m); }
    let best = null;
    for (const e of by.values()) {
      const Rg = new M4().extractRotation(e.root.matrixWorld).copyPosition(e.root.matrixWorld), inv = Rg.clone().invert(); const mn = [1e9, 1e9, 1e9], mx = [-1e9, -1e9, -1e9], c = new V3(), Mm = new M4();
      for (const m of e.meshes) { const g = m.geometry; if (!g.boundingBox) g.computeBoundingBox(); const bb = g.boundingBox; if (!bb) continue; Mm.multiplyMatrices(inv, m.matrixWorld);
        for (const x of [bb.min.x, bb.max.x]) for (const y of [bb.min.y, bb.max.y]) for (const z of [bb.min.z, bb.max.z]) { c.set(x, y, z).applyMatrix4(Mm); const a = c.toArray(); for (let k = 0; k < 3; k++) { mn[k] = Math.min(mn[k], a[k]); mx[k] = Math.max(mx[k], a[k]); } } }
      const vol = (mx[0] - mn[0]) * (mx[2] - mn[2]); if (!best || vol > best.vol) best = { ...e, Rg, inv, mn, mx, vol };
    }
    if (best) best.count = by.size; return best;
  };
  Z.geoSum = (kid) => { // a sum over the instance's vertices in its own frame (the same build gives the same sum; a 2.5 mm move changes it)
    const I = Z.inst(kid); if (!I) return null; let s = 0, n = 0; const c = new V3(), Mm = new M4();
    for (const m of I.meshes) { const pos = m.geometry.attributes.position; Mm.multiplyMatrices(I.inv, m.matrixWorld); for (let i = 0; i < pos.count; i++) { c.fromBufferAttribute(pos, i).applyMatrix4(Mm); s += Math.abs(c.x) + Math.abs(c.y) * 3 + Math.abs(c.z) * 7; n++; } }
    return { sum: +s.toFixed(3), verts: n, meshes: I.meshes.length };
  };
  /** poses along the longest sides: interior kinds from inside (inw in from the wall), others from outside (out from the face); floor by a ray down */
  Z.kindPoses = (kid) => {
    const I = Z.inst(kid); if (!I) return null; const { Rg, mn, mx } = I; const inside = /^in_/.test(kid);
    const alongX = mx[0] - mn[0] >= mx[2] - mn[2]; const ax = alongX ? 0 : 2, cx = alongX ? 2 : 0; const L = mx[ax] - mn[ax], Wd = mx[cx] - mn[cx];
    const W2 = (l) => new V3(l[0], l[1], l[2]).applyMatrix4(Rg).toArray();
    const floorAt = (lp) => { const o = W2([lp[0], mn[1] + 2.2, lp[2]]), d = new V3(0, -1, 0).transformDirection(Rg).toArray(); const h = Z.castRay(o, d, I.meshes, 4).find((x) => x.ny > 0.7); return h ? mn[1] + 2.2 - h.dist : mn[1]; };
    const mk = (side, end, { eye = 1.0, off = inside ? 0.8 : 1.4, lookY = 0.4, lookOff = 0.3, along = 0.8 } = {}) => {
      const sgn = side ? -1 : 1, wallC = side ? mx[cx] : mn[cx]; const c0 = wallC + sgn * (inside ? off : -off), cl = wallC + sgn * (inside ? lookOff : -lookOff);
      const a0 = end ? mx[ax] - along : mn[ax] + along, a1 = end ? mn[ax] + 0.3 : mx[ax] - 0.3; const p = [0, 0, 0], t = [0, 0, 0]; p[ax] = a0; p[cx] = c0; t[ax] = a1; t[cx] = cl;
      const fy = inside ? floorAt(p) : mn[1]; p[1] = fy + eye; t[1] = fy + lookY; const u = [0, 0, 0]; u[ax] = end ? -1 : 1;
      return { P: W2(p), T: W2(t), U: new V3(u[0], u[1], u[2]).transformDirection(Rg).toArray(), floor: +fy.toFixed(3) };
    };
    /** close-ups: 0.5 m from a wall, at its base (mouldings, column bases, skirting) and at 1 m (linings, sills) */
    const close = []; for (const side of [0, 1]) for (const fr of [0.3, 0.6]) for (const [ey, ly] of [[0.45, 0.12], [1.15, 0.95]]) {
      const sgn = side ? -1 : 1, wallC = side ? mx[cx] : mn[cx]; const p = [0, 0, 0], t = [0, 0, 0]; p[ax] = t[ax] = mn[ax] + L * fr; p[cx] = wallC + sgn * (inside ? 0.55 : -0.7); t[cx] = wallC;
      const fy = inside ? floorAt(p) : mn[1]; p[1] = fy + ey; t[1] = fy + ly; close.push({ tag: `s${side}f${fr * 10}y${ey < 1 ? 'lo' : 'hi'}`, P: W2(p), T: W2(t) });
    }
    return { count: I.count, len: +L.toFixed(2), wid: +Wd.toFixed(2), h: +(mx[1] - mn[1]).toFixed(2), inside, poses: [{ tag: 'a', ...mk(0, 0) }, { tag: 'b', ...mk(1, 1) }, { tag: 'eye', ...mk(0, 1, { eye: 1.6, lookY: 0.8 }) }], close };
  };
  /** classroom close-ups along the window wall: 0.6 m in, at 1.1 m looking at the sill / lining height, at 0.45 m looking at the wall base */
  Z.roomClose = () => { const N = Z.near(); if (!N.list.length) return []; const out = []; for (const fr of [0.2, 0.4, 0.6, 0.8]) for (const [ey, ly] of [[0.45, 0.1], [1.1, 0.9]]) { const P = N.loc(N.L * fr, 0.6, ey).toArray(), T = N.loc(N.L * fr, 0, ly).toArray(); out.push({ tag: `f${fr * 10}y${ey < 1 ? 'lo' : 'hi'}`, P, T }); } return out; };
  Z.diag = async () => { // what this frame renders: draw calls / triangles of one frame, visible meshes, background, whether the canvas is the top element at its centre
    await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))); const R = W.renderer, info = R.info?.render ?? {}; let vis = 0; W.scene.traverse((m) => { if ((m.isMesh || m.isInstancedMesh) && Z.effVis(m)) vis++; });
    const cv = R.domElement, b = cv.getBoundingClientRect(), top = document.elementFromPoint(b.x + b.width / 2, b.y + b.height / 2); const bg = W.scene.background;
    return { calls: info.calls ?? null, tris: info.triangles ?? null, visMeshes: vis, bg: bg?.isColor ? bg.getHexString() : bg ? (bg.isTexture ? 'tex' : 'other') : null, canvasTop: top === cv, topTag: top ? top.tagName.toLowerCase() : null, cam: cam.position.toArray().map((v) => +v.toFixed(1)), camNearFar: [cam.near, cam.far] };
  };
  return 'ok';
}

/** decoder: luma difference of two PNGs (stored close-ups of two variants) */
function decDiff() {
  window.__dz.stats = async (b64) => { const bm = await createImageBitmap(await (await fetch(`data:image/png;base64,${b64}`)).blob()); const c = new OffscreenCanvas(bm.width, bm.height), g = c.getContext('2d', { willReadFrequently: true }); g.drawImage(bm, 0, 0); const d = g.getImageData(0, 0, bm.width, bm.height).data; let s = 0, s2 = 0; const N = d.length / 4; for (let i = 0; i < N; i++) { const l = 0.2126 * d[4 * i] + 0.7152 * d[4 * i + 1] + 0.0722 * d[4 * i + 2]; s += l; s2 += l * l; } const m = s / N; return { mean: +m.toFixed(1), sd: +Math.sqrt(Math.max(0, s2 / N - m * m)).toFixed(1) }; }; // content check: a flat frame (overlay, black) has a tiny sd
  window.__dz.diff = async (a, b) => {
    const lum = async (b64) => { const bm = await createImageBitmap(await (await fetch(`data:image/png;base64,${b64}`)).blob()); const c = new OffscreenCanvas(bm.width, bm.height), g = c.getContext('2d', { willReadFrequently: true }); g.drawImage(bm, 0, 0); const d = g.getImageData(0, 0, bm.width, bm.height).data, L = new Uint8Array(bm.width * bm.height); for (let i = 0; i < L.length; i++) L[i] = (0.2126 * d[4 * i] + 0.7152 * d[4 * i + 1] + 0.0722 * d[4 * i + 2]) | 0; return { L, w: bm.width, h: bm.height }; };
    const A = await lum(a), B = await lum(b); if (A.w !== B.w || A.h !== B.h) return { size: 'differs' };
    let s = 0, n24 = 0, n48 = 0; const N = A.L.length; for (let i = 0; i < N; i++) { const d = Math.abs(A.L[i] - B.L[i]); s += d; if (d >= 24) n24++; if (d >= 48) n48++; }
    return { mean: +(s / N).toFixed(2), pm24: +((1000 * n24) / N).toFixed(2), pm48: +((1000 * n48) / N).toFixed(2) };
  };
}

/** opens a world: times to the editor, to the kit queue settled, to no server build pending; the frame's /api/engine/ fetches */
async function openWorld(id, zoff = ZOFF) {
  const t0 = Date.now();
  await page.goto(worldUrl(id, zoff), { waitUntil: 'domcontentloaded', timeout: 120000 }).catch(() => {});
  const F = await editorFrame(120000); if (!F) return { F: null, timing: { editor: null } };
  const tEditor = Date.now() - t0;
  await F.evaluate(async () => { try { await window.__workshop.kitsSettled?.(45000); } catch {} }).catch(() => {});
  const tKits = Date.now() - t0;
  // server builds: wait until no placeholder is pending (or 90 s)
  const until = Date.now() + 90000; let pend = -1;
  while (Date.now() < until) { pend = await F.evaluate(() => { let n = 0; window.__workshop.scene.traverse((m) => { if (m.userData?.remotePending) n++; }); return n; }).catch(() => -1); if (pend === 0) break; await sleep(500); }
  const tBuilt = Date.now() - t0;
  // the scene settles: mesh / triangle count unchanged for 4 s (or 60 s); then the frame's long animation frames since it loaded
  let last = '', tStable = Date.now() - t0; const stopAt = Date.now() + 60000, q0 = Date.now();
  while (Date.now() < stopAt) { const k = await F.evaluate(() => { let n = 0, t = 0; window.__workshop.scene.traverse((m) => { if (m.isMesh && m.geometry) { n++; const g = m.geometry; t += (g.index ? g.index.count : g.attributes.position?.count ?? 0) / 3; } }); return `${n}/${Math.round(t)}`; }).catch(() => ''); if (k !== last) { last = k; tStable = Date.now() - t0; } else if (Date.now() - t0 - tStable > 4000) break; if (Date.now() - q0 > 60000) break; await sleep(300); }
  const loaf = await F.evaluate((upto) => { const E = performance.getEntriesByType('long-animation-frame'); const nav = performance.timeOrigin; const d = E.map((e) => e.duration); const scr = E.reduce((a, e) => a + (e.scripts ?? []).reduce((b, s) => b + s.duration, 0), 0); return { n: E.length, sum: Math.round(d.reduce((a, b) => a + b, 0)), max: Math.round(Math.max(0, ...d)), script: Math.round(scr), lastEnd: Math.round(Math.max(0, ...E.map((e) => e.startTime + e.duration))) }; }).catch(() => null);
  const eng = await F.evaluate(() => { const E = performance.getEntriesByType('resource').filter((e) => /\/api\/engine\/kinds?\b/.test(e.name)); const d = E.map((e) => e.duration).sort((a, b) => a - b); return { n: E.length, browserCached: E.filter((e) => e.transferSize === 0 && e.decodedBodySize > 0).length, p50: Math.round(d[d.length >> 1] ?? 0), max: Math.round(d[d.length - 1] ?? 0), sum: Math.round(d.reduce((a, b) => a + b, 0)), lastEnd: Math.round(Math.max(0, ...E.map((e) => e.responseEnd))) }; }).catch(() => null);
  return { F, timing: { editor: tEditor, kits: tKits, built: tBuilt, pendingLeft: pend, stable: tStable, tris: last, loaf, engine: eng } };
}

/** close-ups: screenshot each pose (kept on this Mac, by world label / variant), compared with the other variants' stored shots */
async function closeups(F, label, shots, clip) {
  const out = {};
  for (const s of shots) {
    await F.evaluate(({ P, T }) => window.__zf.setCam(P, T), { P: s.P, T: s.T }); await sleep(900);
    await F.evaluate(({ P, T }) => window.__zf.setCam(P, T), { P: s.P, T: s.T }); await sleep(500);
    const file = path.join(CLOSE, `${label}-${s.tag}-${VAR}.png`); const buf = await page.screenshot({ clip, type: 'png', timeout: 30000 }).catch(() => null); if (!buf) continue; fs.writeFileSync(file, buf);
    fs.writeFileSync(path.join(OUT, `close-${label}-${s.tag}.png`), buf);
    const cmp = {};
    for (const v of VARS) { if (v === VAR) continue; const f2 = path.join(CLOSE, `${label}-${s.tag}-${v}.png`); if (!fs.existsSync(f2)) continue; cmp[v] = await dec.evaluate(({ a, b }) => window.__dz.diff(a, b), { a: buf.toString('base64'), b: fs.readFileSync(f2).toString('base64') }).catch((e) => scrub(e?.message)); }
    if (Object.keys(cmp).length) { cmp.self = await dec.evaluate((b) => window.__dz.stats(b), buf.toString('base64')).catch(() => null); for (const v of Object.keys(cmp)) { if (v === 'self') continue; const f2 = path.join(CLOSE, `${label}-${s.tag}-${v}.png`); cmp[v].other = await dec.evaluate((b) => window.__dz.stats(b), fs.readFileSync(f2).toString('base64')).catch(() => null); } }
    out[s.tag] = cmp;
  }
  return out;
}

/** a geometry sum kept per variant on this Mac; logs only whether it equals the other variants' */
function sumCompare(label, g) {
  if (!g) return null; const f = path.join(CLOSE, `${label}-sum-${VAR}.json`); fs.writeFileSync(f, JSON.stringify(g)); const out = { verts: g.verts };
  for (const v of VARS) { if (v === VAR) continue; const f2 = path.join(CLOSE, `${label}-sum-${v}.json`); if (!fs.existsSync(f2)) continue; const o = JSON.parse(fs.readFileSync(f2, 'utf8')); out[v] = o.verts !== g.verts ? 'verts differ' : Math.abs(o.sum - g.sum) < 1e-3 ? 'same' : `moved (|d| ${Math.abs(o.sum - g.sum).toFixed(3)})`; }
  return out;
}

async function classroomFlow() {
  // the classroom world: kept from an earlier run, else the account's worlds whose name says classroom, else whose saved file has a classroom preset
  let kept = null; try { kept = fs.readFileSync(KEEP, 'utf8').trim() || null; } catch {}
  const found = await page.evaluate(async (kept) => {
    const r = await fetch('/api/scenes?limit=300', { credentials: 'include' }); if (r.status !== 200) return { status: r.status, ids: [] };
    const rows = (await r.json())?.data ?? []; const byName = rows.filter((x) => /教室|classroom/i.test(String(x.name ?? x.title ?? '')));
    const score = (x) => (/暗恋/.test(x.name ?? '') ? 4 : 0) + (/午后/.test(x.name ?? '') ? 2 : 0);
    byName.sort((a, b) => score(b) - score(a));
    let ids = byName.map((x) => x.id);
    if (!ids.length) {
      for (const x of rows.slice(0, 80)) { try { const t = await (await fetch(`/api/scenes?id=${x.id}`, { credentials: 'include' })).text(); if (/"classroom"|教室/.test(t) && /"apertures"/.test(t)) ids.push(x.id); } catch {} if (ids.length >= 3) break; }
    }
    if (kept && rows.some((x) => x.id === kept)) ids = [kept, ...ids.filter((i) => i !== kept)];
    return { status: 200, total: rows.length, byName: byName.length, ids: ids.slice(0, 4) };
  }, kept);
  result.list = { status: found.status, total: found.total, byName: found.byName, candidates: found.ids.length };
  log('worlds', JSON.stringify(result.list));
  if (!found.ids.length) throw new Error('no classroom world in this account');

  let F = null, pose = null;
  for (const [k, id] of found.ids.entries()) {
    const ow = await openWorld(id); F = ow.F; if (!F) { log('candidate', k, 'no editor'); continue; }
    await sleep(8000); await dismiss(page);
    result.inst = await F.evaluate(install); result.fixes = await F.evaluate(installFixes); await F.evaluate(installKinds); log('install', JSON.stringify(result.inst), JSON.stringify(result.fixes));
    pose = await F.evaluate(() => window.__zf.pose({ end: 0 }));
    log('candidate', k, 'window wall', JSON.stringify(pose && { allWins: pose.allWins, win: pose.win, wall: pose.wall, len: pose.len, kind: pose.kind, aps: pose.aps, floorY: pose.floorY, cutH: pose.cutH, h: pose.h, t: pose.t }));
    if (pose && pose.win >= 1) {
      fs.writeFileSync(KEEP, id + '\n'); result.pick = k; result.lite = await F.evaluate(() => ({ nodeLite: !!window.__nodeLite, idle: !!window.__nodeIdle, interior: (() => { try { return window.__interior?.mode ?? null; } catch { return 'err'; } })(), look: !!window.__director?.filmLook })).catch(() => null); log('page', JSON.stringify(result.lite));
      result.classTiming = ow.timing; log('classroom timing', VAR, JSON.stringify(ow.timing));
      result.classBuilds = await F.evaluate(() => window.__zf.builds()); log('classroom builds', JSON.stringify(result.classBuilds));
      result.classSum = sumCompare('C', await F.evaluate(() => window.__zf.geoSum('in_room'))); log('classroom in_room geometry vs other variants', JSON.stringify(result.classSum));
      break;
    }
    pose = null;
  }
  if (!pose) throw new Error('no classroom world with a window wall opened');
  result.strip = await F.evaluate(() => window.__zf.strip()); log('strip', JSON.stringify(result.strip));
  const clip = await canvasClip(F);
  result.clip = { w: clip.width, h: clip.height };

  const fixName = /fix:([a-z0-9_-]+)/i.exec(MODE)?.[1] ?? null;
  const poses = [
    { tag: 'low-a', o: { end: 0, eye: 0.9, inw: 0.8 } },
    { tag: 'low-b', o: { end: 1, eye: 0.9, inw: 0.8 } },
    { tag: 'eye-a', o: { end: 0, eye: 1.5, inw: 1.2, lookY: 0.5 } },
  ];
  result.runs = {};
  for (const ps of poses) {
    const P = await F.evaluate((o) => window.__zf.pose(o), ps.o); if (!P) continue;
    result.depth = await F.evaluate(() => window.__zf.depth());
    await F.evaluate(() => window.__zf.recEdge(true));
    const asIs = await measure(F, P, clip, { name: `${ps.tag}-asis` });
    asIs.edgeOps = await F.evaluate(() => window.__zf.recEdge(false)); asIs.via = await F.evaluate(() => window.__zf.via);
    const depthAt = await F.evaluate(() => window.__zf.depth());
    log(ps.tag, 'as is', VAR, JSON.stringify({ via: asIs.via, edgeOps: asIs.edgeOps, still: asIs.still, rate: asIs.moving.rate, changeRate: asIs.moving.changeRate, px1: asIs.moving.px1, px3: asIs.moving.px3, drift: asIs.drift, depth: depthAt }));
    log(ps.tag, 'as is map (per mille of pixel-steps, 16 x 10)', JSON.stringify(asIs.moving.map));
    const surf = await surfaces(F, P, asIs.moving.top);
    log(ps.tag, 'surfaces', JSON.stringify(surf));
    await F.evaluate(() => window.__zf.freezeShadows(true));
    const frozen = await measure(F, P, clip, {});
    await F.evaluate(() => window.__zf.freezeShadows(false));
    log(ps.tag, 'shadows frozen', JSON.stringify({ still: frozen.still, rate: frozen.moving.rate, px3: frozen.moving.px3, map: frozen.moving.map }));
    result.runs[ps.tag] = { asIs: { ...asIs, moving: { ...asIs.moving, top: undefined } }, surf, frozen: { ...frozen, moving: { ...frozen.moving, top: undefined } } };
    if (fixName) {
      const ap = await F.evaluate((n) => (window.__zfFix?.[n] ? window.__zfFix[n](true) : 'nofix'), fixName);
      const fixed = await measure(F, P, clip, { name: `${ps.tag}-fix` });
      await F.evaluate((n) => window.__zfFix?.[n]?.(false), fixName);
      log(ps.tag, 'fix', fixName, JSON.stringify({ applied: ap, still: fixed.still, rate: fixed.moving.rate, px3: fixed.moving.px3, map: fixed.moving.map }));
      result.runs[ps.tag].fix = { applied: ap, ...fixed, moving: { ...fixed.moving, top: undefined } };
    }
  }
  const shots = await F.evaluate(() => window.__zf.roomClose());
  result.classClose = await closeups(F, 'C', shots, clip); log('classroom close-ups vs other variants (mean luma diff, per mille px >= 24 / >= 48)', JSON.stringify(result.classClose));
}

async function kindsFlow() {
  // worlds holding the target kinds: kept from an earlier run (same labels across variants), else a scan of the account's saved worlds
  // MODE wide: every world with any target kind (up to 3; the greedy W1 kept first, so W1 stays the same world), kept in its own file;
  // from:<n> skips the worlds labelled below W<n> (already measured)
  const WIDE = /\bwide\b/.test(MODE), FROM = +(/from:(\d)/.exec(MODE)?.[1] ?? 1);
  const KF = WIDE ? KEEPK.replace(/\.json$/, '-wide.json') : KEEPK;
  let kept = null; try { kept = JSON.parse(fs.readFileSync(KF, 'utf8')); } catch {}
  let picks = kept?.length ? kept : null;
  if (!picks) {
    const scan = await page.evaluate(async (TG) => {
      const r = await fetch('/api/scenes?limit=300', { credentials: 'include' }); if (r.status !== 200) return { status: r.status, rows: [] };
      const rows = (await r.json())?.data ?? []; const out = []; const t0 = performance.now(); let read = 0;
      for (let i = 0; i < rows.length && performance.now() - t0 < 150000; i += 6) {
        await Promise.all(rows.slice(i, i + 6).map(async (x) => { try { const t = await (await fetch(`/api/scenes?id=${x.id}`, { credentials: 'include' })).text(); read++; const hits = {}; let tot = 0; for (const k of TG) { const n = t.split(`"${k}"`).length - 1; if (n) { hits[k] = n; tot += n; } } if (tot) out.push({ id: x.id, hits, tot, bytes: t.length }); } catch {} }));
      }
      return { status: 200, total: rows.length, read, out };
    }, TARGETS);
    log('kinds scan', JSON.stringify({ status: scan.status, total: scan.total, read: scan.read, withTargets: scan.out?.length ?? 0 }));
    // greedy: cover each target kind once, the world with the most hits for it first; at most 3 worlds
    const left = new Set(TARGETS); picks = [];
    const cand = (scan.out ?? []).slice().sort((a, b) => b.tot - a.tot);
    log('kinds candidates (by hits, labels only)', JSON.stringify(cand.map((c, i) => ({ c: `C${i + 1}`, hits: c.hits, kb: Math.round(c.bytes / 1024) }))));
    if (WIDE) { let g = null; try { g = JSON.parse(fs.readFileSync(KEEPK, 'utf8'))?.[0]?.id; } catch {} const first = cand.find((c) => c.id === g); picks = [first, ...cand.filter((c) => c !== first)].filter(Boolean).slice(0, 3).map((c) => ({ id: c.id, hits: c.hits, bytes: c.bytes })); left.clear(); log('wide: W1 is the greedy W1', !!first); }
    while (left.size && picks.length < 3) { let best = null, bc = 0; for (const c of cand) { if (picks.some((p) => p.id === c.id)) continue; const cov = Object.keys(c.hits).filter((k) => left.has(k)).length; if (cov > bc) { bc = cov; best = c; } } if (!best) break; picks.push({ id: best.id, hits: best.hits, bytes: best.bytes }); for (const k of Object.keys(best.hits)) left.delete(k); }
    if (picks.length) fs.writeFileSync(KF, JSON.stringify(picks));
  }
  result.kindWorlds = picks.map((p, i) => ({ label: `W${i + 1}`, hits: p.hits, kb: Math.round((p.bytes ?? 0) / 1024) }));
  log('kind worlds', JSON.stringify(result.kindWorlds));
  if (!picks.length) throw new Error('no world with the target kinds');
  result.kinds = {};
  if (/\btiming\b/.test(MODE)) { result.reopen = []; for (let r = 0; r < 3; r++) { const ow = await openWorld(picks[0].id); result.reopen.push(ow.timing); log('W1 reopen', r, VAR, JSON.stringify(ow.timing)); } }
  for (const [i, pk] of picks.entries()) {
    if (i + 1 < FROM) continue;
    const label = `W${i + 1}`; const R = (result.kinds[label] = {});
    const ow = await openWorld(pk.id); let F = ow.F; R.timing = ow.timing; log(label, 'timing', VAR, JSON.stringify(ow.timing));
    if (!F) { R.error = 'no editor'; continue; }
    await sleep(6000); await dismiss(page);
    await F.evaluate(install); await F.evaluate(installKinds);
    R.builds = await F.evaluate(() => window.__zf.builds()); log(label, 'builds', JSON.stringify(R.builds));
    if (!R.builds.objects) { // run 163: W1 opened with no objects (ground only); wait, then reopen once, and log when objects appear
      const t0 = Date.now(); let n = 0; while (Date.now() - t0 < 30000) { n = (await F.evaluate(() => window.__zf.builds()).catch(() => ({ objects: 0 }))).objects; if (n) break; await sleep(1000); }
      log(label, 'empty after load; objects after waiting', n, 'waited ms', Date.now() - t0);
      if (!n) { const ow2 = await openWorld(pk.id); log(label, 'reopen timing', VAR, JSON.stringify(ow2.timing)); if (ow2.F) { F = ow2.F; await sleep(6000); await dismiss(page); await F.evaluate(install); await F.evaluate(installKinds); R.builds = await F.evaluate(() => window.__zf.builds()); log(label, 'builds after reopen', JSON.stringify(R.builds)); } }
      else R.builds = await F.evaluate(() => window.__zf.builds());
    }
    R.diag = await F.evaluate(() => window.__zf.diag()).catch((e) => scrub(e?.message)); log(label, 'render diag', JSON.stringify(R.diag));
    const clip = await canvasClip(F);
    for (const kid of Object.keys(pk.hits).filter((k) => TARGETS.includes(k))) {
      const KP = await F.evaluate((k) => window.__zf.kindPoses(k), kid); if (!KP) { log(label, kid, 'not in the scene'); continue; }
      const lab = `${label}-${kid}`; const S = (R[kid] = { count: KP.count, len: KP.len, wid: KP.wid, h: KP.h, inside: KP.inside });
      S.geometry = sumCompare(lab, await F.evaluate((k) => window.__zf.geoSum(k), kid)); log(lab, 'shape', JSON.stringify({ count: KP.count, len: KP.len, wid: KP.wid, h: KP.h, inside: KP.inside }), 'geometry vs other variants', JSON.stringify(S.geometry));
      S.sweeps = {};
      for (const ps of KP.poses) {
        const m = await measure(F, ps, clip, { step: 0.006, name: `${lab}-${ps.tag}` });
        S.sweeps[ps.tag] = { rate: m.moving.rate, changeRate: m.moving.changeRate, px1: m.moving.px1, px3: m.moving.px3, still: m.still.rate, drift: m.drift, dv: m.dv, floor: ps.floor };
        log(lab, 'sweep', ps.tag, VAR, JSON.stringify(S.sweeps[ps.tag]));
        if (m.moving.rate > 30) { const surf = await surfaces(F, ps, m.moving.top.slice(0, 80)); S.sweeps[ps.tag].under = surf.under.slice(0, 5).map((u) => ({ k: u.k.replace(/\|[^|]*\|/, '|'), n: u.n, gaps: u.gaps })); log(lab, 'sweep', ps.tag, 'surfaces', JSON.stringify(S.sweeps[ps.tag].under)); }
      }
      S.close = await closeups(F, lab, KP.close, clip); log(lab, 'close-ups vs other variants', JSON.stringify(S.close));
    }
  }
}

// ---- Cinemap #2302 check (12-01): MODE edgeview = the blank-world soft edge (editor-bridge.js softEdge, mesh 'edge-soft') with ?amb=off (no
// horizon ring, so the soft edge is drawn): its material state, its alpha profile from the centre outwards, screenshots toward the edge kept on
// this Mac (by world label / variant, diffed with other variants' shots), and in the same page the previous setting (y 0.15, polygonOffset -4,-4,
// no alphaTest) re-applied for a same-page diff and a flip-rate sweep of both settings. Uses the kept kind worlds (W1 first) and stops at the first
// world that has the soft edge.
function installEdge() {
  const W = window.__workshop, Z = window.__zf; const e = (() => { let x = null; W.scene.traverse((m) => { if (!x && m.name === 'edge-soft') x = m; }); return x; })();
  Z.edgeInfo = () => {
    if (!e) return null; const mt = e.material, half = W.ground?.field?.half ?? null, img = mt.alphaMap?.image; let D = null, N = img?.width ?? 0; try { D = img?.getContext?.('2d')?.getImageData(0, 0, N, N).data ?? null; } catch {}
    const s = e.scale.x; const prof = []; if (D && half) for (const q of [0, 0.5, 0.8, 0.83, 0.86, 0.89, 0.92, 0.95, 0.97, 1.0, 1.1]) { const x = e.position.x + q * half; const i = Math.min(N - 1, Math.max(0, Math.floor(((x - e.position.x) / s + 0.5) * N))), j = Math.floor(N / 2); prof.push([q, D[(j * N + i) * 4]]); }
    let ring = null; try { ring = !!W.ambience?.modules?.get?.('horizon')?.stats?.().shown; } catch {}
    return { vis: Z.effVis(e), opacity: mt.opacity, y: +e.position.y.toFixed(3), alphaTest: +mt.alphaTest.toFixed(5), po: mt.polygonOffset ? [mt.polygonOffsetFactor, mt.polygonOffsetUnits] : 0, dw: mt.depthWrite, ro: e.renderOrder, scale: +s.toFixed(1), half, ambience: !!W.ambience, ring, alphaProfile: prof };
  };
  const keep = e ? { y: e.position.y, at: e.material.alphaTest, po: e.material.polygonOffset, f: e.material.polygonOffsetFactor, u: e.material.polygonOffsetUnits } : null;
  Z.edgeLegacy = (on) => { if (!e) return 'none'; const mt = e.material; if (on) { e.position.y = 0.15; mt.alphaTest = 0; mt.polygonOffset = true; mt.polygonOffsetFactor = -4; mt.polygonOffsetUnits = -4; } else { e.position.y = keep.y; mt.alphaTest = keep.at; mt.polygonOffset = keep.po; mt.polygonOffsetFactor = keep.f; mt.polygonOffsetUnits = keep.u; } mt.needsUpdate = true; return on ? 'legacy' : 'current'; };
  Z.edgePoses = () => { if (!e) return []; const h = W.ground?.field?.half; if (!h) return []; const c = [e.position.x, 0, e.position.z]; const at = (x, y, z) => [c[0] + x, y, c[2] + z];
    return [
      { tag: 'side', P: at(0.6 * h, Math.max(2, 0.06 * h), 0), T: at(1.0 * h, 0, 0), U: [0, 0, 1] },
      { tag: 'corner', P: at(0.55 * h, Math.max(3, 0.1 * h), 0.55 * h), T: at(0.95 * h, 0, 0.95 * h), U: [0.7071, 0, -0.7071] },
      { tag: 'high', P: at(0.15 * h, 0.45 * h, 0), T: at(0.9 * h, 0, 0), U: [0, 0, 1] },
      { tag: 'low', P: at(0.75 * h, 1.6, 0.1 * h), T: at(1.0 * h, 0.4, 0.1 * h), U: [0, 0, 1] },
    ]; };
  return !!e;
}

async function edgeFlow() {
  const WIDE = /\bwide\b/.test(MODE); let picks = null;
  for (const f of WIDE ? [KEEPK.replace(/\.json$/, '-wide.json'), KEEPK] : [KEEPK]) { try { picks = JSON.parse(fs.readFileSync(f, 'utf8')); if (picks?.length) break; } catch {} }
  if (!picks?.length) throw new Error('no kept kind worlds (run a kinds mode first)');
  const E = (result.edge = {});
  for (const [i, pk] of picks.entries()) {
    const label = `W${i + 1}`;
    await page.goto(`${worldUrl(pk.id)}${worldUrl(pk.id).includes('?') ? '&' : '?'}amb=off`, { waitUntil: 'domcontentloaded', timeout: 120000 }).catch(() => {});
    const F = await editorFrame(120000); if (!F) { log('edge', label, 'no editor'); continue; }
    await F.evaluate(async () => { try { await window.__workshop.kitsSettled?.(45000); } catch {} }).catch(() => {});
    await sleep(8000); await dismiss(page);
    await F.evaluate(install); const has = await F.evaluate(installEdge);
    if (!has) { log('edge', label, 'no soft edge in this world (not a blank-template world)'); E[label] = { soft: false }; continue; }
    const R = (E[label] = { soft: true }); R.info = await F.evaluate(() => window.__zf.edgeInfo()); log('edge', label, 'amb=off in page url', VAR, JSON.stringify(R.info));
    // ?amb=off on /p/<id> never reaches editor.html (apps/web/static/perf-query.js forwards only its EXACT keys and perf.*), so the horizon ring
    // still draws and the soft edge sits at opacity 0. Emulate amb=off for the edge: hide the horizon ring meshes and keep the soft edge at opacity 1.
    R.emu = await F.evaluate(() => { const W = window.__workshop; let e = null, hid = 0; W.scene.traverse((m) => { if (m.name === 'edge-soft') e = m; if (/^ambience-horizon/.test(m.name ?? '') && m.visible) { m.visible = false; hid++; } }); if (!e) return null; const ob = e.onBeforeRender; e.onBeforeRender = function (...a) { ob.apply(this, a); e.material.opacity = 1; }; return { ringMeshesHidden: hid }; });
    await F.evaluate(installKinds).catch(() => {}); await sleep(1500);
    R.info2 = await F.evaluate(() => window.__zf.edgeInfo()); R.builds = await F.evaluate(() => window.__zf.builds()).catch(() => null); R.diag = await F.evaluate(() => window.__zf.diag()).catch(() => null);
    log('edge', label, 'amb=off emulated', JSON.stringify(R.emu), JSON.stringify({ opacity: R.info2?.opacity, vis: R.info2?.vis, y: R.info2?.y, alphaTest: R.info2?.alphaTest, po: R.info2?.po }), 'builds', JSON.stringify(R.builds), 'diag', JSON.stringify(R.diag));
    const clip = await canvasClip(F); const poses = await F.evaluate(() => window.__zf.edgePoses()); R.shots = {};
    for (const s of poses) {
      const shot = async () => { for (let k = 0; k < 2; k++) { await F.evaluate(({ P, T }) => window.__zf.setCam(P, T), { P: s.P, T: s.T }); await sleep(k ? 600 : 1200); } return page.screenshot({ clip, type: 'png', timeout: 30000 }).catch(() => null); };
      const cur = await shot(); if (!cur) continue;
      fs.writeFileSync(path.join(CLOSE, `E-${label}-${s.tag}-${VAR}.png`), cur); fs.writeFileSync(path.join(OUT, `edge-${label}-${s.tag}.png`), cur);
      const cmp = {}; for (const v of VARS) { if (v === VAR) continue; const f2 = path.join(CLOSE, `E-${label}-${s.tag}-${v}.png`); if (fs.existsSync(f2)) cmp[v] = await dec.evaluate(({ a, b }) => window.__dz.diff(a, b), { a: cur.toString('base64'), b: fs.readFileSync(f2).toString('base64') }).catch((e) => scrub(e?.message)); }
      await F.evaluate(() => window.__zf.edgeLegacy(true)); const old = await shot(); await F.evaluate(() => window.__zf.edgeLegacy(false));
      if (old) { fs.writeFileSync(path.join(OUT, `edge-${label}-${s.tag}-legacy.png`), old); cmp.legacySamePage = await dec.evaluate(({ a, b }) => window.__dz.diff(a, b), { a: cur.toString('base64'), b: old.toString('base64') }).catch((e) => scrub(e?.message)); }
      const again = await shot(); if (again) cmp.repeat = await dec.evaluate(({ a, b }) => window.__dz.diff(a, b), { a: cur.toString('base64'), b: again.toString('base64') }).catch((e) => scrub(e?.message));
      cmp.self = await dec.evaluate((b) => window.__dz.stats(b), cur.toString('base64')).catch(() => null);
      R.shots[s.tag] = cmp; log('edge', label, s.tag, 'mean luma diff (vs other variants / legacy setting same page / same pose again)', JSON.stringify(cmp));
    }
    R.sweeps = {};
    for (const s of poses.filter((p) => p.tag === 'side' || p.tag === 'low')) {
      const cur = await measure(F, s, clip, { step: 0.02 });
      await F.evaluate(() => window.__zf.edgeLegacy(true)); const old = await measure(F, s, clip, { step: 0.02 }); await F.evaluate(() => window.__zf.edgeLegacy(false));
      R.sweeps[s.tag] = { current: { rate: cur.moving.rate, px3: cur.moving.px3, still: cur.still.rate, drift: cur.drift }, legacy: { rate: old.moving.rate, px3: old.moving.px3, still: old.still.rate, drift: old.drift }, via: await F.evaluate(() => window.__zf.via) };
      log('edge', label, s.tag, 'sweep current vs legacy setting', JSON.stringify(R.sweeps[s.tag]));
      if (cur.moving.rate > 30) { const surf = await surfaces(F, s, cur.moving.top.slice(0, 80)); R.sweeps[s.tag].under = surf.under.slice(0, 5).map((u) => ({ k: u.k.replace(/\|[^|]*\|/, '|'), n: u.n })); log('edge', label, s.tag, 'surfaces', JSON.stringify(R.sweeps[s.tag].under)); }
    }
    break;
  }
}

// ---- CM-1025 (12-01): MODE lit = what is left of the flicker once the light is pinned. Runs 153-164: W1 flips even with the camera still, W2 / W3
// rates follow the time of day (the world's hour follows the wall clock). Here the shown hour is pinned at 12 (W.pinFilmHour, the hook the export uses:
// display only, nothing saved), then one thing is switched off at a time, in this page only, and the still / moving rates are measured again:
//   shadow0 = sun shadow strength 0 (uniform, set after the ambience step each frame); aoHeld = the "camera stopped" fine shadows and edge lines held
//   (amb.holdStill, the hook the export uses); settled = 700 ms after each move instead of 140 ms; inst = instanced meshes not drawn (layers);
//   perfHold = the performance layers put down (__perf.hold: batches, LOD, cull, cheap material); step4 = a quarter of the step; slow = the page clock
//   1000 times slower (anything animated by the clock stands still). zfix=off is a reload (W1 only).
// The orbit camera's polar / distance limits are lifted in this page (Z.free) so the sweeps really are 0.8 m from the wall; row "old" keeps the
// limits for a like-for-like number with the earlier runs. Flipping pixels are attributed by rays: surface label, whether the pixel sits on an
// outline / crease (a neighbour 2 px away hits another surface, another plane or another depth) or inside one flat surface, and whether another
// surface lies within 1 cm behind it. A per-frame probe lists which render values change while the camera stands still.
function installLit() {
  const W = window.__workshop, Z = window.__zf, R = W.renderer, cam = W.camera, amb = W.ambience, scene = W.scene; const V3 = cam.position.constructor;
  const safe = (s) => String(s ?? '').toLowerCase().replace(/[^a-z_:\-.]/g, (c) => (/[0-9]/.test(c) ? '#' : '?')).replace(/#+/g, '#').slice(0, 28);
  const anc = (m) => { for (let a = m; a && a !== scene; a = a.parent) if (a.name) return safe(a.name); return '-'; };
  const top = (m) => { let a = m; while (a.parent && a.parent !== scene) a = a.parent; return safe(a.name) || '-'; };
  const lab = (m, t) => { const q = Z.label(m, t).split('|'); q.splice(1, 1); return `${q.join('|').replace(/\|s\d\|dw\d\|dt\d/, '').replace(/\|ro-?\d+\|tr(\d)\|v\d$/, '|tr$1')}|a:${anc(m)}|r:${top(m)}`; };
  const seen = (m) => { const mt = [].concat(m.material)[0]; return Z.effVis(m) && m.layers.mask !== 0 && mt && mt.visible !== false && mt.colorWrite !== false && !(mt.transparent && !(mt.opacity > 0.01)); };
  Z.visList = () => Z.meshes().filter(seen);
  const rayAt = (px, py) => { const rect = R.domElement.getBoundingClientRect(); cam.updateMatrixWorld(); const o = new V3().setFromMatrixPosition(cam.matrixWorld); const d = new V3(((px - rect.left) / rect.width) * 2 - 1, -((py - rect.top) / rect.height) * 2 + 1, 0.5).unproject(cam).sub(o).normalize(); return [o, d]; };
  const first = (px, py, list) => { const [o, d] = rayAt(px, py); const hs = Z.castRay(o.toArray(), d.toArray(), list, 600); const h = hs[0]; if (!h) return null; return { m: h.m, t: h.t, dist: h.dist, n: [h.nx, h.ny, h.nz], p: [o.x + d.x * h.dist, o.y + d.y * h.dist, o.z + d.z * h.dist], back: h.facing < 0, hs }; };
  /** flipping pixels (analysis coords) -> per surface label: pixels on an outline / crease, inside a flat surface, with another surface within 1 cm */
  Z.attr = (pts, scale, budgetMs = 20000) => {
    const list = Z.visList(), rect = R.domElement.getBoundingClientRect(), t0 = performance.now(); const agg = new Map(); let done = 0, none = 0, edge = 0, flat = 0, cop = 0; const dists = [], fine = [], stack = new Map();
    for (const p of pts) {
      if (performance.now() - t0 > budgetMs) break; done++;
      const x = rect.left + p.x * scale + scale / 2, y = rect.top + p.y * scale + scale / 2; const c = first(x, y, list); if (!c) { none++; continue; }
      let isEdge = false;
      for (const [dx, dy] of [[scale, 0], [-scale, 0], [0, scale], [0, -scale]]) {
        const q = first(x + dx, y + dy, list); if (!q) { isEdge = true; break; }
        const dot = q.n[0] * c.n[0] + q.n[1] * c.n[1] + q.n[2] * c.n[2], off = Math.abs((q.p[0] - c.p[0]) * c.n[0] + (q.p[1] - c.p[1]) * c.n[1] + (q.p[2] - c.p[2]) * c.n[2]);
        if (q.m !== c.m || Math.abs(dot) < 0.95 || off > 0.01 + 0.002 * c.dist) { isEdge = true; break; }
      }
      let tr = 0; for (const [ax, ay] of [[1, 0], [0, 1]]) { let prev = null; for (let q = -6; q <= 6; q++) { const h = q === 0 ? c : first(x + ax * q, y + ay * q, list); const key = h ? `${h.m.id}/${Math.round(h.n[0] * 4)},${Math.round(h.n[1] * 4)},${Math.round(h.n[2] * 4)}` : 'none'; if (prev !== null && key !== prev) tr++; prev = key; } }
      fine.push(tr);
      for (const h of c.hs.slice(1)) { const gap = h.dist - c.dist; if (gap > 0.05) break; const dot = h.nx * c.n[0] + h.ny * c.n[1] + h.nz * c.n[2]; const kk = `${lab(c.m, c.t).split('|a:')[0].replace(/\|po0\|tr/, '|tr')} >> ${lab(h.m, h.t).split('|a:')[0].replace(/\|po0\|tr/, '|tr')}${h.m === c.m ? ' [same mesh]' : ''} gap ${gap < 1e-4 ? '<0.1mm' : gap < 1e-3 ? '<1mm' : gap < 5e-3 ? '<5mm' : gap < 1e-2 ? '<1cm' : '<5cm'} dot ${dot.toFixed(1)}`; stack.set(kk, (stack.get(kk) ?? 0) + 1); }
      const partner = c.hs.some((h) => h !== c.hs[0] && h.dist - c.dist < 0.01 && Math.abs(h.nx * c.n[0] + h.ny * c.n[1] + h.nz * c.n[2]) > 0.9);
      const k = lab(c.m, c.t), e = agg.get(k) ?? { n: 0, edge: 0, flat: 0, cop: 0, back: 0 }; e.n++; if (isEdge) { e.edge++; edge++; } else { e.flat++; flat++; } if (partner) { e.cop++; cop++; } if (c.back) e.back++; agg.set(k, e); dists.push(c.dist);
    }
    dists.sort((a, b) => a - b); fine.sort((a, b) => a - b);
    return { pts: pts.length, done, none, edge, flat, coplanar: cop, surfaceChangesIn13pxCross: fine.length ? { min: fine[0], med: fine[fine.length >> 1], max: fine[fine.length - 1] } : null, within5cmBehind: [...stack.entries()].sort((a, b) => b[1] - a[1]).slice(0, 8).map(([k, n]) => `${n} ${k}`), distMed: dists.length ? +dists[dists.length >> 1].toFixed(1) : null, distMin: dists.length ? +dists[0].toFixed(2) : null, ms: Math.round(performance.now() - t0), by: [...agg.entries()].sort((a, b) => b[1].n - a[1].n).slice(0, 8).map(([k, e]) => ({ k, ...e })) };
  };
  /** what the view shows: first surface on a 10 x 6 grid (labels, median distance, back faces = the camera is inside or behind something) */
  Z.gridView = () => {
    const list = Z.visList(), rect = R.domElement.getBoundingClientRect(), agg = new Map(), d = []; let none = 0, back = 0, n = 0;
    for (let i = 0; i < 10; i++) for (let j = 0; j < 6; j++) { const c = first(rect.left + rect.width * (i + 0.5) / 10, rect.top + rect.height * (j + 0.5) / 6, list); n++; if (!c) { none++; continue; } if (c.back) back++; d.push(c.dist); const k = lab(c.m, c.t); agg.set(k, (agg.get(k) ?? 0) + 1); }
    d.sort((a, b) => a - b);
    return { n, none, back, distMin: d.length ? +d[0].toFixed(2) : null, distMed: d.length ? +d[d.length >> 1].toFixed(1) : null, by: [...agg.entries()].sort((a, b) => b[1] - a[1]).slice(0, 6).map(([k, v]) => `${v} ${k}`) };
  };
  const lightStats = () => { try { return amb?.modules?.get?.('light')?.stats?.() ?? null; } catch { return null; } };
  /** render values that change from frame to frame while nothing is asked to move (n animation frames) */
  Z.probe = async (n = 40) => {
    try { window.__nodeIdle?.wake?.('zf'); } catch {}
    const rows = [], sun = W.sun;
    for (let f = 0; f < n; f++) {
      await new Promise((r) => requestAnimationFrame(r));
      const L = lightStats(), ao = L?.ao ?? null; let instVer = 0, instCnt = 0, vis = 0, lam = 0, std = 0, other = 0, mver = 0, gver = 0;
      scene.traverse((m) => { if (!(m.isMesh || m.isInstancedMesh) || !Z.effVis(m)) return; vis++; const mt = [].concat(m.material)[0]; if (mt?.isMeshLambertMaterial) lam++; else if (mt?.isMeshStandardMaterial) std++; else other++; mver += mt?.version ?? 0; gver += m.geometry?.attributes?.position?.version ?? 0; if (m.isInstancedMesh) { instVer += m.instanceMatrix?.version ?? 0; instCnt += m.count; } });
      const e = cam.matrixWorld.elements, pe = cam.projectionMatrix.elements; let cs = 0, ps = 0; for (let i = 0; i < 16; i++) { cs += e[i] * (i + 1); ps += pe[i] * (i + 1); }
      let nl = 0, li = 0, lp = 0; scene.traverse((l) => { if (!l.isLight || !Z.effVis(l)) return; nl++; li += l.intensity * (1 + (l.color?.r ?? 0)); if (l.isPointLight || l.isSpotLight) lp += (l.position.x + 2 * l.position.y + 3 * l.position.z) * (l.intensity > 0 ? 1 : 0); });
      const nr = scene.getObjectByName('ambience-night');
      rows.push({
        lights: nl, lightI: li, lightP: lp, nightOn: nr ? nr.children.filter((c) => c.visible).length : null,
        hour: W.hourVis?.h, sunX: sun?.position.x, sunY: sun?.position.y, sunZ: sun?.position.z, sunI: sun?.intensity, shI: sun?.shadow?.intensity, shHalf: sun?.shadow?.camera?.right, shBias: sun?.shadow?.bias,
        shUpd: L ? +String(L.shadowUpdates).split('/')[0] : null, texel: L?.texel_cm, aoK: ao?.k, aoRan: ao?.ran, aoOwed: ao?.owed, edgeVis: ao?.edge?.vis, aoSkip: ao?.skip ?? null, aoWhy: ao?.why ?? null,
        calls: R.info?.render?.calls, tris: R.info?.render?.triangles, pr: R.getPixelRatio?.(), cw: R.domElement.width, cam: +cs.toFixed(6), proj: +ps.toFixed(6),
        instVer, instCnt, vis, lam, std, other, matVer: mver, geoVer: gver, fog: scene.fog ? (scene.fog.density ?? scene.fog.far) : null, exp: R.toneMappingExposure, idleFrames: window.__nodeIdle?.frames ?? null, asleep: window.__nodeIdle?.asleep ?? null,
      });
    }
    const mv0 = new Map(); scene.traverse((m) => { if ((m.isMesh || m.isInstancedMesh) && Z.effVis(m)) { const mt = [].concat(m.material)[0]; if (mt) mv0.set(m, mt.version); } });
    await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => requestAnimationFrame(r))));
    const bump = new Map(), bm = new Set(); for (const [m, v] of mv0) { const mt = [].concat(m.material)[0]; if (mt && mt.version !== v) { bm.add(mt); const k = `${lab(m, 0)}${mt.userData?.ambPatch ? '|patched' : ''}${mt.onBeforeCompile && String(mt.onBeforeCompile).length > 30 ? '|obc' : ''}`; bump.set(k, (bump.get(k) ?? 0) + 1); } }
    const out = { frames: rows.length, changing: {}, fixed: {}, materialsBumped: { materials: bm.size, meshes: [...bump.values()].reduce((a, b) => a + b, 0), by: [...bump.entries()].sort((a, b) => b[1] - a[1]).slice(0, 5).map(([k, n]) => `${n} ${k}`) } };
    for (const k of Object.keys(rows[0] ?? {})) { const vals = rows.map((r) => r[k]); const set = new Set(vals.map((v) => (typeof v === 'number' ? +v.toPrecision(9) : v))); if (set.size > 1) { const nums = vals.filter((v) => typeof v === 'number'); out.changing[k] = { distinct: set.size, min: nums.length ? +Math.min(...nums).toPrecision(7) : null, max: nums.length ? +Math.max(...nums).toPrecision(7) : null }; } else out.fixed[k] = typeof vals[0] === 'number' ? +vals[0].toPrecision(6) : vals[0]; }
    return out;
  };
  Z.env = () => {
    const L = lightStats(), st = (() => { try { return amb?.get?.() ?? null; } catch { return null; } })(); let gl = null; try { gl = R.getContext?.(); } catch {}
    const inst = []; scene.traverse((m) => { if (m.isInstancedMesh && Z.effVis(m) && m.count > 0) inst.push({ a: anc(m), r: top(m), n: m.count, v: m.geometry?.attributes?.position?.count ?? 0, mt: ([].concat(m.material)[0]?.type ?? '?').replace('Mesh', '').replace('Material', ''), cast: !!m.castShadow, dyn: m.instanceMatrix?.usage === 35048 }); });
    const instBy = new Map(); for (const i of inst) { const k = `${i.r}/${i.a}/${i.mt}${i.cast ? '/cast' : ''}${i.dyn ? '/dyn' : ''}`; const e = instBy.get(k) ?? { meshes: 0, n: 0, tris: 0 }; e.meshes++; e.n += i.n; e.tris += i.n * i.v; instBy.set(k, e); }
    let crowd = null; try { crowd = window.__crowd?.list?.().length ?? null; } catch {}
    let clock = null; try { const C = window.__world?.clock; clock = C ? { paused: C.paused?.(), hour: +(+C.hour?.()).toFixed(3) } : null; } catch {}
    return {
      hour: W.hourVis?.h != null ? +(+W.hourVis.h).toFixed(3) : null, pin: W.hourVis?.pin ?? null, optHour: W.opt?.hour ?? null, byHand: (() => { try { return W.hourByHand?.() ?? null; } catch { return null; } })(), clock, localHour: new Date().getHours(),
      amb: st && { on: st.on, shadow: st.shadow, shadowRate: st.shadowRate, ao: st.ao, aoMode: st.aoMode, weather: st.weather, clouds: st.clouds, night: st.night, contact: st.contact, wallAO: st.wallAO },
      light: L && { hour: L.hour, sunEl: L.sunEl, moon: L.moon, texel_cm: L.texel_cm, half_m: L.half_m, fit: L.fit, shadowUpdates: L.shadowUpdates, type: L.type, map: L.map, aimed: L.aimed },
      ao: L?.ao ? { on: L.ao.on, skip: L.ao.skip, k: L.ao.k, why: L.ao.why, edgeVis: L.ao.edge?.vis ?? null, edgeOff: L.ao.edgeOff ?? null, moving: L.ao.moving, held: L.ao.held } : null,
      perf: window.__perf ? { ...window.__perf.flags } : null, limits: W.renderLimits ?? null, pr: R.getPixelRatio?.(), canvas: `${R.domElement.width}x${R.domElement.height}`, msaa: (() => { try { return { aa: gl.getContextAttributes().antialias, samples: gl.getParameter(gl.SAMPLES) }; } catch { return null; } })(),
      shadowMap: { type: R.shadowMap?.type, auto: R.shadowMap?.autoUpdate }, tone: R.toneMapping, interior: (() => { try { return window.__interior?.mode ?? null; } catch { return null; } })(), nodeLite: !!window.__nodeLite, idle: window.__nodeIdle ? { asleep: window.__nodeIdle.asleep, why: String(window.__nodeIdle.why).slice(0, 24), sleeps: window.__nodeIdle.sleeps } : null,
      ctl: { maxPolar: +(+W.controls?.maxPolarAngle).toFixed(4), minDist: W.controls?.minDistance, free: !!Z.free }, crowdGroups: crowd, objects: W.objects?.length ?? null,
      inst: [...instBy.entries()].sort((a, b) => b[1].tris - a[1].tris).slice(0, 10).map(([k, e]) => `${k} x${e.meshes} n${e.n}`),
    };
  };
  // ---- toggles: (true) applies, (false) undoes; all in this page only ----
  const T = (Z.tog = {}), keep = {}; Z.pre = new Set();
  { const p0 = scene.onBeforeRender; scene.onBeforeRender = function (...a) { const r = p0?.apply(this, a); for (const f of Z.pre) { try { f(); } catch {} } return r; }; } // after the ambience step, before the draw
  T.pin = (on, h = 12) => { if (on) { if (!keep.pin) keep.pin = W.pinFilmHour?.(h) ?? null; return keep.pin ? `pinned ${W.hourVis?.pin}` : 'nohook'; } keep.pin?.(); keep.pin = null; return 'released'; };
  T.shadow0 = (on) => { if (on) { keep.sh = () => { const s = W.sun; if (s?.shadow) s.shadow.intensity = 0; }; Z.pre.add(keep.sh); return W.sun?.shadow ? 'on' : 'nosun'; } Z.pre.delete(keep.sh); return 'off'; };
  T.aoHeld = (on) => { if (on) { if (!amb?.holdStill) return 'nohook'; keep.ao ??= amb.holdStill(); return `held ${amb.aoHeld}`; } keep.ao?.(); keep.ao = null; return 'released'; };
  T.inst = (on) => { if (on) { keep.inst = []; scene.traverse((m) => { if (m.isInstancedMesh) { keep.inst.push([m, m.layers.mask]); m.layers.mask = 0; } }); return `masked ${keep.inst.length}`; } let lost = 0; for (const [m, k] of keep.inst ?? []) { if (m.layers.mask !== 0) lost++; m.layers.mask = k; } keep.inst = null; return `restored (mask overwritten on ${lost})`; };
  T.perfHold = (on) => { const P = window.__perf; if (on) { if (!P?.hold) return 'noperf'; keep.ph ??= P.hold(); return `holding ${P.holding()}`; } keep.ph?.(); keep.ph = null; return 'released'; };
  // night layer (lamp halos, light pools on the ground, up to 6 point lights by the nearest lit lamps) and the interior lamp pool: not drawn
  T.nightOff = (on) => { const r = scene.getObjectByName('ambience-night'); if (!r) return 'absent'; if (on) { keep.nt = () => { r.visible = false; }; Z.pre.add(keep.nt); return `hidden (${r.children.filter((c) => c.visible).length} children were on)`; } Z.pre.delete(keep.nt); r.visible = true; return 'shown'; };
  T.lampsOff = (on) => { const r = scene.getObjectByName('interior-lamps'); if (!r || r.parent !== scene) return 'absent'; if (on) { keep.lp = () => { r.visible = false; }; Z.pre.add(keep.lp); return 'hidden'; } Z.pre.delete(keep.lp); r.visible = true; return 'shown'; };
  // night run 167: W2 / W3 flips at night sit on the hall roof's outlines whatever was switched off. More switches:
  // winOff = lit window panes off (the night module's own day() values, set after its step each frame); glassOff = see-through meshes not drawn;
  // skyOff = sky dome / horizon / sun glow not drawn; pr15 = the canvas drawn at pixel ratio 1.5 (what a Retina screen gets)
  T.winOff = (on) => { const m = amb?.modules?.get?.('night'); if (!m?.day) return 'nohook'; if (on) { keep.wn = () => { m.day(); }; Z.pre.add(keep.wn); return `on (night stats ${JSON.stringify(m.stats?.() ?? null).slice(0, 120)})`; } Z.pre.delete(keep.wn); return 'off'; };
  const mask = (key, pick) => (on) => { if (on) { keep[key] = []; scene.traverse((m) => { if ((m.isMesh || m.isPoints || m.isSprite) && pick(m)) { keep[key].push([m, m.layers.mask]); m.layers.mask = 0; } }); return `masked ${keep[key].length}`; } for (const [m, k] of keep[key] ?? []) m.layers.mask = k; keep[key] = null; return 'restored'; };
  T.glassOff = mask('gl', (m) => { const mt = [].concat(m.material)[0]; return !!mt?.transparent && !/^ambience/.test(m.name ?? '') && !/^ambience/.test(m.parent?.name ?? ''); });
  T.skyOff = mask('sk', (m) => { for (let a = m; a && a !== scene; a = a.parent) if (/^ambience-(sky|horizon|sunglow|backdrop)/.test(a.name ?? '')) return true; return false; });
  T.pr15 = (on) => { if (on) { keep.pr = R.getPixelRatio(); R.setPixelRatio(1.5); return `${keep.pr} -> ${R.getPixelRatio()} canvas ${R.domElement.width}x${R.domElement.height}`; } if (keep.pr) R.setPixelRatio(keep.pr); return `back ${R.getPixelRatio()} canvas ${R.domElement.width}x${R.domElement.height}`; };
  // glassPO = see-through materials pushed back in depth (polygonOffset 1, 4): if the night flips were a depth fight between lit glass and a surface in the same place they would stop
  T.glassPO = (on) => { if (on) { const ms = new Set(); scene.traverse((m) => { if (!m.isMesh) return; const mt = [].concat(m.material)[0]; if (mt?.transparent && !/^ambience/.test(m.name ?? '') && !/^ambience/.test(m.parent?.name ?? '')) ms.add(mt); }); keep.gpo = [...ms].map((mt) => [mt, mt.polygonOffset, mt.polygonOffsetFactor, mt.polygonOffsetUnits]); for (const mt of ms) { mt.polygonOffset = true; mt.polygonOffsetFactor = 1; mt.polygonOffsetUnits = 4; } return `offset on ${ms.size} materials`; } for (const [mt, a, b, c] of keep.gpo ?? []) { mt.polygonOffset = a; mt.polygonOffsetFactor = b; mt.polygonOffsetUnits = c; } keep.gpo = null; return 'restored'; };
  /** the hall's own settings (enumerations and numbers only) */
  Z.hallInfo = () => { const o = (W.objects ?? []).find((x) => String(x.kind?.id ?? x.kind) === 'in_hall'); if (!o?.p) return null; const out = {}; for (const [k, v] of Object.entries(o.p)) { if (typeof v === 'number' || typeof v === 'boolean') out[k] = typeof v === 'number' ? +v.toFixed(2) : v; else if (typeof v === 'string' && /^[a-z_0-9]{1,16}$/.test(v)) out[k] = v; else if (v && typeof v === 'object' && !Array.isArray(v)) { for (const [k2, v2] of Object.entries(v)) if (typeof v2 === 'number' || typeof v2 === 'boolean' || (typeof v2 === 'string' && /^[a-z_0-9]{1,16}$/.test(v2))) out[`${k}.${k2}`] = typeof v2 === 'number' ? +v2.toFixed(2) : v2; } } return out; };
  // roofUnlit = the fix chosen for the night roof lines, applied in this page: roof glass is not a window. Same rule as the product change (from the mesh up,
  // the nearest marker decides: part 'fills' = a wall face, stays lit; part 'roof' or the ceiling group = roof): its per-pane lit attribute is taken off.
  const roofGlass = (m) => { for (let a = m; a && a !== scene; a = a.parent) { const u = a.userData; if (u) { if (u.part === 'fills') return false; if (u.part === 'roof' || u.indoorCeiling === true || u.interiorCeiling === true) return true; } } return false; }; // run 170: every mesh carries userData.obj, so stopping at it never left the mesh; the walk goes to the scene root
  const chain = (m) => { const out = []; for (let a = m; a && a !== scene && out.length < 5; a = a.parent) { const u = a.userData ?? {}; out.push(`${a.isMesh ? 'M' : 'G'}:${safe(a.name) || '-'}${u.part ? `:p=${safe(u.part)}` : ''}${u.indoorCeiling || u.interiorCeiling ? ':ceil' : ''}`); } return out.join(' < '); };
  Z.glassChains = () => { const by = new Map(); scene.traverse((m) => { if (m.isMesh && m.userData?.ambWin) { const k = `${roofGlass(m) ? 'ROOF ' : 'wall '}${m.geometry?.attributes?.aAmbWin ? 'lit-attr ' : 'no-attr '}${chain(m)}`; by.set(k, (by.get(k) ?? 0) + 1); } }); return [...by.entries()].map(([k, n]) => `${n} ${k}`).slice(0, 14); };
  Z.litCount = () => { let roof = 0, wall = 0, merged = 0; scene.traverse((m) => { if (!m.isMesh || !m.geometry?.attributes?.aAmbWin) return; if (m.userData?.ambWin) { if (roofGlass(m)) roof++; else wall++; } else merged++; }); let st = null; try { const x = amb?.modules?.get?.('night')?.stats?.(); st = x ? { glass: x.glass, win: x.win } : null; } catch {} return { roofGlassWithLitAttr: roof, otherGlassWithLitAttr: wall, otherMeshesWithLitAttr: merged, night: st }; };
  T.roofUnlit = (on) => { if (on) { const before = Z.litCount(); keep.ru = []; scene.traverse((m) => { if (m.isMesh && m.userData?.ambWin && m.geometry?.attributes?.aAmbWin && roofGlass(m)) { keep.ru.push([m, m.geometry.attributes.aAmbWin]); m.geometry.deleteAttribute('aAmbWin'); } }); return `before ${JSON.stringify(before)} after ${JSON.stringify(Z.litCount())}`; } for (const [m, a] of keep.ru ?? []) m.geometry.setAttribute('aAmbWin', a); keep.ru = null; return `restored ${JSON.stringify(Z.litCount())}`; };
  T.slow = (on) => { const P = performance; if (on) { if (keep.now) return 'already'; const real = P.now.bind(P), t0 = real(); keep.now = real; P.now = () => t0 + (real() - t0) * 0.001; return 'on'; } if (keep.now) { delete P.now; if (P.now() < keep.now() - 5) P.now = keep.now; keep.now = null; } return 'off'; };
  return Object.keys(T);
}

/** like measure(), but: the wait after each move is a parameter, still frames do not re-set the pose (only keep the page drawing), and both phases give their top pixels */
async function measure2(F, pose, clip, { step = 0.006, wait = 140, stills = 8, name = '' } = {}) {
  const P0 = pose.P, T0 = pose.T, U = pose.U; const set = (P, T) => F.evaluate(({ P, T }) => window.__zf.setCam(P, T), { P, T });
  await set(P0, T0); await sleep(1500);
  await dec.evaluate(() => window.__dz.reset());
  for (let i = 0; i < stills; i++) { await F.evaluate(() => { try { window.__nodeIdle?.wake?.('zf'); } catch {} }); await sleep(wait); await grab(clip); }
  const still = await dec.evaluate(() => window.__dz.flips(10, 60, 1)); const lum = await dec.evaluate(() => window.__dz.mean());
  await dec.evaluate(() => window.__dz.reset());
  let drift = 0, dv = null;
  for (let i = 0; i < STEPS; i++) {
    const k = i * step, P = P0.map((v, j) => v + U[j] * k), T = T0.map((v, j) => v + U[j] * k);
    await set(P, T); await sleep(wait);
    const at = await F.evaluate(() => window.__zf.camAt()); drift = Math.max(drift, Math.hypot(at[0] - P[0], at[1] - P[1], at[2] - P[2])); if (i === 0) dv = at.map((v, j) => +(v - P[j]).toFixed(2));
    await grab(clip);
    if (i === 0 && name) await page.screenshot({ path: path.join(OUT, `${name}.png`), clip }).catch(() => {});
  }
  const moving = await dec.evaluate(() => window.__dz.flips(10, 60, 1));
  const series = await dec.evaluate((pts) => window.__dz.series(pts), moving.top.slice(0, 4).map((t) => ({ x: t.x, y: t.y }))).catch(() => null);
  await set(P0, T0);
  return { still, moving, drift: +drift.toFixed(4), dv, lum, series };
}

const cells = (map) => map.map((v, k) => [k, v]).filter((x) => x[1] > 0).sort((a, b) => b[1] - a[1]).slice(0, 14).map(([k, v]) => `${k % 16},${(k / 16) | 0}:${v}`).join(' '); // column,row:per mille (16 x 10, row 0 = top)

/** one pose: the rows asked for; pin stays on from row "pin" to the end */
async function litPose(F, clip, pose, lab, rows, { step = 0.006, hour = null, hide = false } = {}) {
  const out = {}; const tog = (n, on, arg) => F.evaluate(({ n, on, arg }) => window.__zf.tog[n](on, arg ?? undefined), { n, on, arg: arg ?? null }).catch((e) => `error ${scrub(e?.message)}`);
  const rec = (k, m, extra = {}) => { out[k] = { still: m.still.rate, sPx1: m.still.px1 ?? null, sPx3: m.still.px3, rate: m.moving.rate, px1: m.moving.px1, px3: m.moving.px3, chg: m.moving.changeRate, drift: m.drift, dv: m.dv, lum: m.lum ?? null, ...extra }; log(lab, 'row', k, JSON.stringify(out[k])); };
  const attr = async (k, which, m) => { const top = m[which].top ?? []; if (!top.length) return; await F.evaluate(({ P, T }) => window.__zf.setCam(P, T), { P: pose.P, T: pose.T }); await sleep(500); const a = await F.evaluate(({ pts, scale }) => window.__zf.attr(pts, scale), { pts: top.slice(0, 20).map((t) => ({ x: t.x, y: t.y })), scale: SCALE }).catch((e) => ({ error: scrub(e?.message) })); out[k][`${which}Attr`] = a; log(lab, 'row', k, which, 'pixels: cells', cells(m[which].map), '| surfaces', JSON.stringify(a)); };
  if (hour != null) { log(lab, 'pin first', await tog('pin', true, hour)); await sleep(5000); }
  if (hide) { log(lab, 'instanced meshes not drawn for every row', await tog('inst', true)); await sleep(800); }
  const shotAt = async () => page.screenshot({ clip, type: 'png', timeout: 30000 });
  for (const row of rows) {
    try {
      // pop: what changes on screen between 0.1 s and 1.7 s after the camera stops (the stopped-camera fine shadows and edge lines fade in), and from 1.7 s to 3.3 s (nothing should)
      if (row === 'pop' || row === 'popHeld') {
        const ap = row === 'popHeld' ? await tog('aoHeld', true) : null; const set = (P, T) => F.evaluate(({ P, T }) => window.__zf.setCam(P, T), { P, T });
        await set(pose.P.map((v, j) => v + pose.U[j] * 0.006), pose.T.map((v, j) => v + pose.U[j] * 0.006)); await sleep(150); await set(pose.P, pose.T); await sleep(100);
        const keepAwake = () => F.evaluate(() => { try { window.__nodeIdle?.wake?.('zf'); } catch {} });
        const A = await shotAt(); await keepAwake(); await sleep(800); await keepAwake(); await sleep(800); const B = await shotAt(); await keepAwake(); await sleep(800); await keepAwake(); await sleep(800); const C = await shotAt();
        const d = (a, b) => dec.evaluate(({ a, b }) => window.__dz.diff(a, b), { a: a.toString('base64'), b: b.toString('base64') });
        out[row] = { applied: ap, justStopped_vs_settled: await d(A, B), settled_vs_later: await d(B, C), ao: await F.evaluate(() => { try { const a = window.__workshop.ambience.modules.get('light').stats().ao; return a ? { k: a.k, skip: a.skip, edgeVis: a.edge?.vis ?? null } : null; } catch { return null; } }) };
        if (ap) out[row].undone = await tog('aoHeld', false); log(lab, 'row', row, '(mean luma diff, per mille px >= 24 / >= 48)', JSON.stringify(out[row])); continue;
      }
      if (row === 'old') { await F.evaluate(() => { window.__zf.free = false; }); const m = await measure(F, pose, clip, { step }); await F.evaluate(() => { window.__zf.free = true; }); rec('old', m, { via: await F.evaluate(() => window.__zf.via) }); continue; }
      if (row === 'asis') {
        const m = await measure2(F, pose, clip, { step, name: `${lab}-lit` }); rec('asis', m, { via: await F.evaluate(() => window.__zf.via) }); if (m.series) log(lab, 'the 4 most flipping pixels (x, y of 800 x 500)', JSON.stringify(m.moving.top.slice(0, 4).map((t) => [t.x, t.y, t.c])), 'luma step by step', JSON.stringify(m.series));
        out.view = await F.evaluate(() => window.__zf.gridView()).catch((e) => scrub(e?.message)); log(lab, 'view (first surface on a 10 x 6 grid)', JSON.stringify(out.view));
        await attr('asis', 'still', m); await attr('asis', 'moving', m);
        out.probe = await F.evaluate(() => window.__zf.probe(40)).catch((e) => scrub(e?.message)); log(lab, 'probe as is: changing', JSON.stringify(out.probe?.changing), 'fixed', JSON.stringify(out.probe?.fixed), 'materials given a new version within 3 frames', JSON.stringify(out.probe?.materialsBumped));
        continue;
      }
      if (row === 'pin') { const ap = await tog('pin', true); await sleep(2500); const m = await measure2(F, pose, clip, { step }); rec('pin', m, { applied: ap }); await attr('pin', 'still', m); await attr('pin', 'moving', m); out.probePin = await F.evaluate(() => window.__zf.probe(40)).catch((e) => scrub(e?.message)); log(lab, 'probe pinned: changing', JSON.stringify(out.probePin?.changing)); continue; }
      if (row === 'settled') { const m = await measure2(F, pose, clip, { step, wait: 700 }); rec('settled', m); continue; }
      if (row === 'step4') { const m = await measure2(F, pose, clip, { step: step / 4 }); rec('step4', m); continue; }
      const ap = await tog(row, true); await sleep(row === 'perfHold' || row === 'roofUnlit' ? 3000 : 1200);
      if (row === 'roofUnlit') log(lab, 'lit attributes 3 s after the roof rule (nothing put them back)', JSON.stringify(await F.evaluate(() => window.__zf.litCount()).catch(() => null)));
      const m = await measure2(F, pose, clip, { step }); rec(row, m, { applied: ap }); if (row === 'inst' || row === 'glassPO' || row === 'glassOff' || row === 'pr15' || row === 'roofUnlit') { await attr(row, 'still', m); await attr(row, 'moving', m); }
      out[row].undone = await tog(row, false); log(lab, 'row', row, 'undone', out[row].undone); await sleep(row === 'perfHold' ? 2500 : 600);
    } catch (e) { out[row] = { error: scrub(e?.message || e) }; log(lab, 'row', row, 'ERROR', out[row].error); }
  }
  if (hide) log(lab, 'instanced meshes back', await tog('inst', false));
  log(lab, 'pin released', await tog('pin', false));
  return out;
}

async function litOpen(id, label, zoff = false) {
  const ow = await openWorld(id, zoff); const F = ow.F; if (!F) { log(label, 'no editor'); return null; }
  await sleep(8000); await dismiss(page);
  await F.evaluate(install); await F.evaluate(installKinds);
  let b = await F.evaluate(() => window.__zf.builds());
  if (!b.objects) { const t0 = Date.now(); while (Date.now() - t0 < 30000 && !b.objects) { await sleep(1000); b = await F.evaluate(() => window.__zf.builds()).catch(() => ({ objects: 0 })); } log(label, 'empty after load; objects after waiting', b.objects); }
  const tg = await F.evaluate(installLit); await F.evaluate(() => { window.__zf.free = true; });
  const env = await F.evaluate(() => window.__zf.env()).catch((e) => scrub(e?.message)); log(label, zoff ? 'zfix=off' : '', 'env', JSON.stringify(env));
  return { F, env, toggles: tg, clip: await canvasClip(F) };
}

async function litFlow() {
  const L = (result.lit = {}); const ALL = ['old', 'asis', 'pin', 'shadow0', 'aoHeld', 'settled', 'inst', 'perfHold', 'step4', 'slow'];
  // classroom low-a (runs 160-164: 436.7 in the bottom right corner, px3 = 1)
  if (!/\bnoclass\b/.test(MODE)) {
    try {
      let kept = null; try { kept = fs.readFileSync(KEEP, 'utf8').trim() || null; } catch {}
      if (!kept) log('lit: no kept classroom world'); else {
        const o = await litOpen(kept, 'C'); if (o) { const pose = await o.F.evaluate(() => window.__zf.pose({ end: 0, eye: 0.9, inw: 0.8 })); if (pose) L.C = { env: o.env, 'low-a': await litPose(o.F, o.clip, pose, 'C low-a', ALL.filter((r) => r !== 'old'), { step: 0.004 }) }; else log('lit: classroom pose not found'); }
      }
    } catch (e) { log('LIT classroom ERROR', scrub(e?.message || e)); }
  }
  let picks = null; for (const f of [KEEPK.replace(/\.json$/, '-wide.json'), KEEPK]) { try { picks = JSON.parse(fs.readFileSync(f, 'utf8')); if (picks?.length) break; } catch {} }
  if (!picks?.length) throw new Error('no kept kind worlds (run a kinds mode first)');
  const FROM = +(/from:(\d)/.exec(MODE)?.[1] ?? 1), ONLY = +(/only:(\d)/.exec(MODE)?.[1] ?? 0);
  for (const [i, pk] of picks.entries()) {
    const label = `W${i + 1}`; if (i + 1 < FROM || (ONLY && i + 1 !== ONLY)) continue;
    try {
      const o = await litOpen(pk.id, label); if (!o) continue; const R = (L[label] = { env: o.env });
      const KP = await o.F.evaluate(() => window.__zf.kindPoses('in_hall')); if (!KP) { log(label, 'in_hall not in the scene'); continue; }
      const by = Object.fromEntries(KP.poses.map((p) => [p.tag, p]));
      if (i === 0) {
        R.a = await litPose(o.F, o.clip, by.a, `${label} hall a`, ALL);
        R.b = await litPose(o.F, o.clip, by.b, `${label} hall b`, ['old', 'asis', 'pin', 'shadow0', 'aoHeld', 'inst', 'step4']);
        const KC = await o.F.evaluate(() => window.__zf.kindPoses('in_colonnade')); const ca = KC?.poses.find((p) => p.tag === 'a');
        if (ca) R.col = await litPose(o.F, o.clip, ca, `${label} colonnade a`, ['old', 'asis', 'pin', 'inst', 'shadow0']);
        // zfix=off: reload, light pinned, the same two hall poses
        const z = await litOpen(pk.id, label, true);
        if (z) { const KZ = await z.F.evaluate(() => window.__zf.kindPoses('in_hall')); const bz = Object.fromEntries((KZ?.poses ?? []).map((p) => [p.tag, p])); R.zoff = {}; for (const t of ['a', 'b']) if (bz[t]) R.zoff[t] = await litPose(z.F, z.clip, bz[t], `${label} hall ${t} zfix=off`, ['pin']); }
      } else R.a = await litPose(o.F, o.clip, by.a, `${label} hall a`, ['old', 'asis', 'pin', 'inst']);
    } catch (e) { log('LIT', label, 'ERROR', scrub(e?.message || e)); }
  }
}

// MODE night (12-01, after run 166): W2 / W3 flipped 6 to 150 times more in the night runs (157 / 158, world hour 20 from the wall clock) than by day
// with the same geometry. The night is reproduced by day: the shown hour pinned at 20, then one thing off at a time (the night layer, the interior
// lamp pool, sun / moon shadow, fine shadows, instanced meshes). W1: zfix=off against on with the walking crowd not drawn, and the stop pop.
async function nightFlow() {
  const L = (result.night = {});
  let picks = null; for (const f of [KEEPK.replace(/\.json$/, '-wide.json'), KEEPK]) { try { picks = JSON.parse(fs.readFileSync(f, 'utf8')); if (picks?.length) break; } catch {} }
  if (!picks?.length) throw new Error('no kept kind worlds (run a kinds mode first)');
  const FROM = +(/from:(\d)/.exec(MODE)?.[1] ?? 1), ONLY = +(/only:(\d)/.exec(MODE)?.[1] ?? 0);
  // after the roof-glass change is deployed (12-01): classroom sanity (as is, then pinned 12), like run 166
  if (/\bclass\b/.test(MODE)) { try { let kept = null; try { kept = fs.readFileSync(KEEP, 'utf8').trim() || null; } catch {} if (kept) { const o = await litOpen(kept, 'C'); if (o) { const pose = await o.F.evaluate(() => window.__zf.pose({ end: 0, eye: 0.9, inw: 0.8 })); if (pose) L.C = await litPose(o.F, o.clip, pose, 'C low-a', ['asis', 'pin'], { step: 0.004 }); } } } catch (e) { log('NIGHT classroom ERROR', scrub(e?.message || e)); } }
  for (const [i, pk] of picks.entries()) {
    const label = `W${i + 1}`; if (i + 1 < FROM || (ONLY && i + 1 !== ONLY)) continue;
    try {
      const o = await litOpen(pk.id, label); if (!o) continue; const R = (L[label] = { env: o.env });
      const KP = await o.F.evaluate(() => window.__zf.kindPoses('in_hall')); if (!KP) { log(label, 'in_hall not in the scene'); continue; }
      const by = Object.fromEntries(KP.poses.map((p) => [p.tag, p]));
      if (i === 0) {
        R.a = await litPose(o.F, o.clip, by.a, `${label} hall a (12, no instanced)`, ['asis', 'pop', 'popHeld', 'aoHeld', 'shadow0', 'step4'], { hour: 12, hide: true });
        R.b = await litPose(o.F, o.clip, by.b, `${label} hall b (12, no instanced)`, ['asis', 'pop'], { hour: 12, hide: true });
        const z = await litOpen(pk.id, label, true);
        if (z) { const KZ = await z.F.evaluate(() => window.__zf.kindPoses('in_hall')); const bz = Object.fromEntries((KZ?.poses ?? []).map((p) => [p.tag, p])); R.zoff = {}; for (const t of ['a', 'b']) if (bz[t]) R.zoff[t] = await litPose(z.F, z.clip, bz[t], `${label} hall ${t} zfix=off (12, no instanced)`, ['asis'], { hour: 12, hide: true }); }
      } else {
        if (/\broof3\b/.test(MODE)) {
          await o.F.evaluate(() => window.__zf.tog.pin(true, 20)); await sleep(6000); log(label, 'at 20:00 before any switch: lit attributes', JSON.stringify(await o.F.evaluate(() => window.__zf.litCount()).catch(() => null)), 'night stats', JSON.stringify(await o.F.evaluate(() => window.__workshop.ambience.modules.get('night').stats()).catch(() => null))); await o.F.evaluate(() => window.__zf.tog.pin(false));
          log(label, 'glass the night layer tagged, by ancestor chain', JSON.stringify(await o.F.evaluate(() => window.__zf.glassChains()).catch(() => null)));
          R.night = await litPose(o.F, o.clip, by.a, `${label} hall a (20)`, ['asis', 'roofUnlit', 'winOff'], { hour: 20 });
          R.day = await litPose(o.F, o.clip, by.a, `${label} hall a (12)`, ['asis', 'roofUnlit'], { hour: 12 });
        } else if (/\broof2\b/.test(MODE)) {
          log(label, 'hall settings', JSON.stringify(await o.F.evaluate(() => window.__zf.hallInfo()).catch(() => null)), 'depth', JSON.stringify(await o.F.evaluate(() => window.__zf.depth()).catch(() => null)));
          R.night = await litPose(o.F, o.clip, by.a, `${label} hall a (20)`, ['asis', 'glassPO', 'winOff'], { hour: 20 });
        } else if (/\broof\b/.test(MODE)) {
          R.night = await litPose(o.F, o.clip, by.a, `${label} hall a (20)`, ['asis', 'winOff', 'glassOff', 'skyOff', 'pr15', 'step4'], { hour: 20 });
          R.day = await litPose(o.F, o.clip, by.a, `${label} hall a (12)`, ['asis', 'pr15'], { hour: 12 });
        } else {
          R.day = await litPose(o.F, o.clip, by.a, `${label} hall a (12)`, ['old', 'asis', 'pop'], { hour: 12 });
          R.night = await litPose(o.F, o.clip, by.a, `${label} hall a (20)`, ['old', 'asis', 'nightOff', 'lampsOff', 'shadow0', 'aoHeld', 'inst', 'perfHold', 'step4', 'pop'], { hour: 20 });
        }
        log(label, 'env after the night rows', JSON.stringify(await o.F.evaluate(() => { const e = window.__zf.env(); return { hour: e.hour, pin: e.pin, light: e.light, ao: e.ao }; }).catch(() => null)));
      }
    } catch (e) { log('NIGHT', label, 'ERROR', scrub(e?.message || e)); }
  }
}

/** MODE erascan: which hall roofs the account's saved worlds have (counts only); the first world with a glass vault / dome / era hall is opened at 20:00 and its tagged glass listed by ancestor chain */
async function eraScan() {
  const scan = await page.evaluate(async () => {
    const r = await fetch('/api/scenes?limit=300', { credentials: 'include' }); if (r.status !== 200) return { status: r.status };
    const rows = (await r.json())?.data ?? []; const hist = {}; const hits = []; const t0 = performance.now(); let read = 0;
    for (let i = 0; i < rows.length && performance.now() - t0 < 120000; i += 6) await Promise.all(rows.slice(i, i + 6).map(async (x) => { try { const t = await (await fetch(`/api/scenes?id=${x.id}`, { credentials: 'include' })).text(); read++; if (!t.includes('"in_hall"')) return; const roofs = [...t.matchAll(/"roof":"([a-z_]{1,16})"/g)].map((m) => m[1]); for (const v of roofs) hist[v] = (hist[v] ?? 0) + 1; const want = roofs.find((v) => /^(glass_barrel|dome|hammam|byzantine|longhouse|stave|rib_vault)$/.test(v)); if (want) hits.push({ id: x.id, roof: want }); } catch {} }));
    const order = ['hammam', 'glass_barrel', 'dome', 'byzantine', 'stave', 'longhouse', 'rib_vault']; hits.sort((a, b) => order.indexOf(a.roof) - order.indexOf(b.roof));
    return { status: 200, total: rows.length, read, hist, hits: hits.length, first: hits[0] ?? null };
  });
  log('erascan: hall roofs in the saved worlds', JSON.stringify({ status: scan.status, total: scan.total, read: scan.read, hist: scan.hist, worldsWithGlassOrEraRoof: scan.hits, firstRoof: scan.first?.roof ?? null }));
  if (!scan.first) return;
  const o = await litOpen(scan.first.id, 'E'); if (!o) return;
  log('E hall settings', JSON.stringify(await o.F.evaluate(() => { const h = window.__zf.hallInfo(); return h && { roof: h.roof, winType: h.winType, clerestory: h.clerestory, plan: h.plan }; }).catch(() => null)));
  await o.F.evaluate(() => window.__zf.tog.pin(true, 20)); await sleep(7000);
  log('E at 20:00: tagged glass by ancestor chain', JSON.stringify(await o.F.evaluate(() => window.__zf.glassChains()).catch(() => null)), 'lit attributes', JSON.stringify(await o.F.evaluate(() => window.__zf.litCount()).catch(() => null)), 'night stats', JSON.stringify(await o.F.evaluate(() => window.__workshop.ambience.modules.get('night').stats()).catch(() => null)));
  await o.F.evaluate(() => window.__zf.tog.pin(false));
}

try {
  await dec.goto('about:blank'); await dec.evaluate(decInstall); await dec.evaluate(decDiff);
  if (process.env.CM_SHARE) { await page.goto(`https://${CM}/?_vercel_share=${process.env.CM_SHARE}`, { waitUntil: 'domcontentloaded', timeout: 60000 }).catch(() => {}); await sleep(3000); }
  await page.goto(`https://${CM}/`, { waitUntil: 'domcontentloaded', timeout: 120000 }).catch(() => {});
  await sleep(4000);
  result.variant = VAR; result.zfixOffParam = ZOFF; log('variant', VAR, 'zfix=off in url', ZOFF, 'classroom', CLASS, 'kinds', KINDS, 'edgeview', EDGEV, 'lit', LIT);
  if (CLASS) { try { await classroomFlow(); } catch (e) { result.classError = scrub(e?.message || e); log('CLASSROOM ERROR', result.classError); } }
  if (KINDS) { try { await kindsFlow(); } catch (e) { result.kindsError = scrub(e?.message || e); log('KINDS ERROR', result.kindsError); } }
  if (NIGHT) { try { await nightFlow(); } catch (e) { result.nightError = scrub(e?.message || e); log('NIGHT ERROR', result.nightError); } }
  if (/\berascan\b/.test(MODE)) { try { await eraScan(); } catch (e) { log('ERASCAN ERROR', scrub(e?.message || e)); } }
  if (LIT) { try { await litFlow(); } catch (e) { result.litError = scrub(e?.message || e); log('LIT ERROR', result.litError); } }
  if (EDGEV) { try { await edgeFlow(); } catch (e) { result.edgeError = scrub(e?.message || e); log('EDGE ERROR', result.edgeError); } }
} catch (e) { result.error = scrub(e?.message || e); log('ERROR', result.error); }
finally { result.pageErrors = pageErr; save(); await ctx.close(); }
