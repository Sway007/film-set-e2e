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
    const C = W.controls; if (C?.target) C.target.set(T[0], T[1], T[2]);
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
  /** flips over the kept frames: per pixel count, rate, a 16 x 10 cell map (per mille), the top pixels (frame coords) */
  D.flips = (T = 10, topN = 160) => {
    const F = D.frames, n = F.length, N = D.w * D.h, cnt = new Uint16Array(N), chg = new Uint16Array(N);
    for (let i = 2; i < n; i++) { const a = F[i - 2], b = F[i - 1], c = F[i]; for (let p = 0; p < N; p++) { const d1 = b[p] - a[p], d2 = c[p] - b[p]; if (d2 >= T || d2 <= -T) chg[p]++; if ((d1 >= T && d2 <= -T) || (d1 <= -T && d2 >= T)) cnt[p]++; } }
    let tot = 0, px1 = 0, px3 = 0, ch = 0; for (let p = 0; p < N; p++) { tot += cnt[p]; ch += chg[p]; if (cnt[p] >= 1) px1++; if (cnt[p] >= 3) px3++; }
    const GW = 16, GH = 10, cells = new Array(GW * GH).fill(0), cn = new Array(GW * GH).fill(0);
    for (let y = 0; y < D.h; y++) for (let x = 0; x < D.w; x++) { const k = Math.min(GH - 1, (y * GH / D.h) | 0) * GW + Math.min(GW - 1, (x * GW / D.w) | 0); cells[k] += cnt[y * D.w + x]; cn[k]++; }
    const steps = Math.max(1, n - 2);
    const map = cells.map((v, k) => Math.round((1000 * v) / (cn[k] * steps)));
    // top pixels: the most flips, spread out (one per 6 x 6 block)
    const blk = new Map(); for (let p = 0; p < N; p++) { if (cnt[p] < 2) continue; const x = p % D.w, y = (p / D.w) | 0, key = `${(x / 6) | 0},${(y / 6) | 0}`; const b = blk.get(key); if (!b || cnt[p] > b.c) blk.set(key, { x, y, c: cnt[p] }); }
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
  let drift = 0;
  for (let i = 0; i < STEPS; i++) {
    const k = i * step, P = P0.map((v, j) => v + U[j] * k), T = T0.map((v, j) => v + U[j] * k);
    await F.evaluate(({ P, T }) => window.__zf.setCam(P, T), { P, T }); await sleep(140);
    const at = await F.evaluate(() => window.__zf.camAt()); drift = Math.max(drift, Math.hypot(at[0] - P[0], at[1] - P[1], at[2] - P[2]));
    await grab(clip);
    if (i === 0 && name) await page.screenshot({ path: path.join(OUT, `${name}.png`), clip }).catch(() => {});
  }
  const moving = await dec.evaluate(() => window.__dz.flips(10, 160));
  await F.evaluate(({ P, T }) => window.__zf.setCam(P, T), { P: P0, T: T0 });
  return { still: { rate: still.rate, changeRate: still.changeRate, px3: still.px3 }, moving, drift: +drift.toFixed(4) };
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

try {
  await dec.goto('about:blank'); await dec.evaluate(decInstall);
  if (process.env.CM_SHARE) { await page.goto(`https://${CM}/?_vercel_share=${process.env.CM_SHARE}`, { waitUntil: 'domcontentloaded', timeout: 60000 }).catch(() => {}); await sleep(3000); }
  await page.goto(`https://${CM}/`, { waitUntil: 'domcontentloaded', timeout: 120000 }).catch(() => {});
  await sleep(4000);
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
    await page.goto(`https://${CM}/p/${id}${STUDIO ? '' : '?embed=node&theme=dark&node_contract=1'}`, { waitUntil: 'domcontentloaded', timeout: 120000 }).catch(() => {});
    F = await editorFrame(90000); if (!F) { log('candidate', k, 'no editor'); continue; }
    await F.evaluate(async () => { try { await window.__workshop.kitsSettled?.(45000); } catch {} }).catch(() => {});
    await sleep(8000); await dismiss(page);
    result.inst = await F.evaluate(install); result.fixes = await F.evaluate(installFixes); log('install', JSON.stringify(result.inst), JSON.stringify(result.fixes));
    pose = await F.evaluate(() => window.__zf.pose({ end: 0 }));
    log('candidate', k, 'window wall', JSON.stringify(pose && { allWins: pose.allWins, win: pose.win, wall: pose.wall, len: pose.len, kind: pose.kind, aps: pose.aps, floorY: pose.floorY, cutH: pose.cutH, h: pose.h, t: pose.t }));
    if (pose && pose.win >= 1) { fs.writeFileSync(KEEP, id + '\n'); result.pick = k; result.lite = await F.evaluate(() => ({ nodeLite: !!window.__nodeLite, idle: !!window.__nodeIdle, interior: (() => { try { return window.__interior?.mode ?? null; } catch { return 'err'; } })(), look: !!window.__director?.filmLook })).catch(() => null); log('page', JSON.stringify(result.lite)); break; }
    pose = null;
  }
  if (!pose) throw new Error('no classroom world with a window wall opened');
  result.strip = await F.evaluate(() => window.__zf.strip()); log('strip', JSON.stringify(result.strip));
  result.edge = await F.evaluate(() => window.__zf.edge()); log('soft edge', JSON.stringify(result.edge));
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
    log(ps.tag, 'as is', JSON.stringify({ via: asIs.via, edgeOps: asIs.edgeOps, still: asIs.still, rate: asIs.moving.rate, changeRate: asIs.moving.changeRate, px1: asIs.moving.px1, px3: asIs.moving.px3, drift: asIs.drift, depth: depthAt }));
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
} catch (e) { result.error = scrub(e?.message || e); log('ERROR', result.error); }
finally { result.pageErrors = pageErr; save(); await ctx.close(); }
