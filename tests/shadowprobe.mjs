// Shadow "flicker" in a film set's popup (production, read only): with the camera still, the ground shadows change length / shape
// from one moment to the next. This opens the set's popup in Google Chrome on this Mac and, inside the CineMap editor frame, records
// every main-camera frame for 25 s: which shadow matrix the frame samples with, the shadow map's size, the shadow pass's own
// counters, autoUpdate / needsUpdate before the frame, the sun's direction, and the mean brightness of the lower half of the picture
// (a jump there = a visible shadow change). Then it matches brightness jumps with matrix / map-size changes.
// The canvas id and the set's node id come from the encrypted bundle (config.json); nothing of the canvas is printed or uploaded.
// Read only: it opens the popup and looks; no Refine, no save, no message.
import fs from 'node:fs';
import path from 'node:path';
import { openBundle } from './bundle.mjs';
process.env.CHROME_CHANNEL ||= 'chrome';
const { OUT, launch, dismiss, sleep, log, result, save, shot } = await import('./lib.mjs');

const cfg = JSON.parse(fs.readFileSync(path.join(await openBundle('shadow'), 'config.json'), 'utf8'));
const APP = cfg.app || 'app.tapnow.ai';
const PROBE_S = Math.max(80, Number(cfg.seconds || 0)); // 6 camera moves 8 s apart + settle time, then 4 interior framings 12 s apart
const CM_HOST = cfg.cinemap || 'cinemap.tapnow.ai';
// cmPreview (a CineMap PR preview host, e.g. pr-2374.cinemap.space): the popup stays the production one (production canvas, production
// world, production API, all read only), but the editor frame's code is the preview build's: the editor page the production /p/ page asks
// for (/v/<production build>/app/procgen/editor.html) is redirected inside this browser to the same page under the preview's build number,
// and every /v/<preview build>/app/** file is answered with the preview's bytes (fetched from a tab on the preview host). Nothing is
// changed on either deployment. cmQuery is added to the editor page's query (default perf.shadow.debug=1: the cache logs why it hands
// frames to three). The preview's code runs against production data, so from the editor's first request on, every write it makes is
// blocked (except the stateless /api/engine/* compute calls the world needs to load); the production pages keep #204's rules.
const CMP = String(cfg.cmPreview || '').trim(), CMQ = cfg.cmQuery ?? (CMP ? 'perf.shadow.debug=1' : '');
if (CMP) process.env.SW_BLOCK = '1'; // a service worker answering /v/ requests from its cache would bypass the swap

/** Production sign-in (no preview BFF binding): the profile's own session first, else the repo's TAPNOW_USER / TAPNOW_PASS. */
async function signInProd(page) {
  await page.goto(`https://${APP}/`, { waitUntil: 'domcontentloaded', timeout: 120000 }); await page.waitForLoadState('networkidle', { timeout: 30000 }).catch(() => {}); await sleep(5000);
  const needs = async () => /auth-login|\/login/.test(page.url()) || (await page.locator('text=Try Free').count().catch(() => 0)) > 0;
  if (!(await needs())) { result.signIn = 'profile session'; return; }
  result.secretsSet = !!(process.env.T_USER && process.env.T_PASS);
  if (process.env.SHADOW_SECRETS_LOGIN === '1' && result.secretsSet) { // off by default: the secrets account may not see the canvas
    const tryFree = page.locator('text=Try Free'); if (await tryFree.count().catch(() => 0)) { await tryFree.last().click(); await sleep(4000); }
    await page.getByPlaceholder(/Email address/i).fill(process.env.T_USER, { timeout: 60000 }).catch((e) => log('email field', String(e?.message || e).slice(0, 120)));
  }
  // a person signs in by hand in this window (the sign-in stays in the profile); wait up to 15 min, then give up cleanly
  log('waiting for a manual sign-in in the Chrome window (up to 15 min)'); await shot(page, 'login-wait');
  for (let i = 0; i < 180 && (await needs()); i++) await sleep(5000);
  if (await needs()) throw new Error('not signed in after 15 min');
  await sleep(8000); result.signIn = 'manual (kept in the profile)';
}

// runs inside the editor frame (editor.html): hooks scene.onBeforeRender / onAfterRender for PROBE_S seconds
const PROBE = (seconds) => new Promise((resolve) => {
  const W = window.__workshop, sun = W?.sun, scene = sun?.parent; if (!W || !sun || !scene) return resolve({ err: 'no __workshop / sun in this frame' });
  const st = window.__perf?.shadow?.stats, cfg = window.__perf?.shadow?.st, amb = W.ambience, R = 180 / Math.PI;
  const key = (m) => m.elements.map((x) => x.toFixed(3)).join(',');
  const ids = new Map(); const idOf = (k) => { if (!ids.has(k)) ids.set(k, ids.size); return ids.get(k); };
  const dir = () => { const v = sun.position.clone().sub(sun.target.position); return [+(Math.asin(v.y / v.length()) * R).toFixed(1), +(Math.atan2(v.x, -v.z) * R).toFixed(0)]; };
  const cnv = document.createElement('canvas'); cnv.width = 64; cnv.height = 36; const c2 = cnv.getContext('2d', { willReadFrequently: true });
  let prevPix = null; // per frame: mean brightness of the picture and its mean absolute change from the frame before (0-255)
  const lum = (src) => { try { c2.drawImage(src, 0, 0, 64, 36); const d = c2.getImageData(0, 0, 64, 36).data; let s = 0, dd = 0; const g = new Float32Array(d.length / 4); for (let i = 0, k = 0; i < d.length; i += 4, k++) { g[k] = d[i] * 0.299 + d[i + 1] * 0.587 + d[i + 2] * 0.114; s += g[k]; if (prevPix) dd += Math.abs(g[k] - prevPix[k]); } const out = [+(s / g.length).toFixed(2), prevPix ? +(dd / g.length).toFixed(2) : null]; prevPix = g; return out; } catch { return null; } };
  const out = { frames: [], other: 0, wall0: Date.now() };
  // CM-1375 round 2: every shadow-casting light in the scene (not only the sun), per main frame: where it is, how bright, its shadow
  // matrix (id per light), shadow camera near / far, needsUpdate before the frame and how many times three refit its shadow camera
  // (= the light's shadow map was drawn) since the last main frame. The first few position / intensity writes that change a value keep
  // their call stack (file:line of the module that moves the light). Plain reads otherwise; nothing in the scene is changed.
  const LP = { list: [], ids: new Map(), stacks: [], sm: [], inv: null, csOn: false, csAcc: [], csTog: {}, csPrev: null, anchor: null }; window.__lp = LP;
  const THREE_V = sun.position.constructor;
  // CM-1375 round 3: the set of shadow casters near the lamp that the sun's shadow pass sees, read when three fits the sun's shadow camera
  // (right before it draws the map). Per draw: how many, how many came / went since the sun's previous draw; which meshes toggle.
  const _cp = new THREE_V();
  function casters() {
    const a = LP.anchor; if (!a) return; const set = new Set(); const R2 = 30 * 30;
    scene.traverseVisible((o) => { if (!(o.isMesh || o.isInstancedMesh || o.isBatchedMesh) || !o.castShadow) return; _cp.setFromMatrixPosition(o.matrixWorld); const r = (o.geometry?.boundingSphere?.radius ?? 0) * Math.max(o.scale.x, o.scale.y, o.scale.z); if (!o.isInstancedMesh && !o.isBatchedMesh && (_cp.x - a.x) ** 2 + (_cp.z - a.z) ** 2 > R2 + r * r * 4) return; set.add(o); });
    const prev = LP.csPrev; let add = 0, rem = 0;
    if (prev) { for (const o of set) if (!prev.has(o)) { add++; const k = lname(o); LP.csTog[k] = (LP.csTog[k] || 0) + 1; } for (const o of prev) if (!set.has(o)) { rem++; const k = lname(o); LP.csTog[k] = (LP.csTog[k] || 0) + 1; } }
    LP.csPrev = set; const c = sun.shadow.camera; LP.csAcc.push([set.size, add, rem, +c.right.toFixed(2), +c.near.toFixed(1), +c.far.toFixed(1)]);
  }
  const lname = (l) => { const a = []; let o = l; for (let i = 0; o && i < 5; i++, o = o.parent) a.push(`${o.type}:${(o.name || '').slice(0, 30)}`); return a.join(' < '); };
  const stk = () => String(new Error().stack || '').split('\n').slice(2, 9).map((x) => x.trim().replace(/https?:\/\/[^/]+\/v\/[0-9a-f]+\//, '/').replace(/https?:\/\/[^/]+\//, '/').slice(0, 140));
  const track = (l) => {
    const rec = { l, k: LP.list.length, nm: lname(l), posN: 0, intN: 0, draws: 0, mats: new Map() }; LP.list.push(rec);
    try { const sc = l.shadow.camera, um = sc.updateMatrixWorld; sc.updateMatrixWorld = function () { rec.draws++; if (l === sun && LP.csOn) try { casters(); } catch {} return um.apply(this, arguments); }; } catch {} // three refits the shadow camera once per face it draws (6 for a point light, r182 draws cube faces itself)
    try { const P = l.position; for (const fn of ['set', 'copy', 'add', 'addScaledVector', 'setFromMatrixPosition']) { const f0 = P[fn]; if (typeof f0 !== 'function') continue; P[fn] = function () { const b = [this.x, this.y, this.z]; const r = f0.apply(this, arguments); if (rec.posN < 4 && (b[0] !== this.x || b[1] !== this.y || b[2] !== this.z) && LP.armed) { rec.posN++; LP.stacks.push({ k: rec.k, what: `position.${fn}`, d: [this.x - b[0], this.y - b[1], this.z - b[2]].map((x) => +x.toFixed(4)), s: stk() }); } return r; }; } } catch {}
    try { let I = l.intensity; Object.defineProperty(l, 'intensity', { configurable: true, get: () => I, set: (v) => { if (rec.intN < 3 && v !== I && LP.armed) { rec.intN++; LP.stacks.push({ k: rec.k, what: 'intensity', from: +(+I).toFixed(4), to: +(+v).toFixed(4), s: stk() }); } I = v; } }); } catch {}
    return rec;
  };
  const scan = () => { scene.traverse((o) => { if (o.isLight && !LP.ids.has(o)) LP.ids.set(o, o.castShadow || o === sun ? track(o) : null); }); };
  const inventory = () => { const a = []; scene.traverse((o) => { if (!o.isLight) return; const p = o.getWorldPosition(sun.position.clone()); a.push({ type: o.type, nm: lname(o), cast: !!o.castShadow, vis: o.visible, I: +(+o.intensity).toFixed(3), p: [p.x, p.y, p.z].map((x) => +x.toFixed(2)), dist: o.distance ?? null, map: o.shadow ? o.shadow.mapSize.x : null, au: o.shadow?.autoUpdate ?? null, bias: o.shadow?.bias ?? null, nb: o.shadow?.normalBias ?? null, nf: o.shadow ? [o.shadow.camera.near, o.shadow.camera.far].map((x) => +(+x).toFixed(2)) : null, color: o.color?.getHexString?.() }); }); return a; };
  scan(); LP.inv = inventory(); LP.armed = true;
  const rsm = W.renderer?.shadowMap; let smCalls = [];
  // occluders a point light's shadow pass would draw right now (visible chain, castShadow, within its range): count, instance count and
  // a weighted sum of their world positions. If this changes between draws while the camera stands still, the map's content changes.
  const _v = sun.position.clone(); let occ = null;
  const occSig = (pl) => { const lp = pl.getWorldPosition(sun.position.clone()), R = (pl.distance || 12) + 1; let n = 0, ni = 0, h = 0, hv = 0; scene.traverseVisible((o) => { if (!(o.isMesh && o.castShadow)) return; _v.setFromMatrixPosition(o.matrixWorld); const r = o.geometry?.boundingSphere?.radius ?? 0; if (_v.distanceTo(lp) > R + r * Math.max(o.scale.x, o.scale.y, o.scale.z) && !o.isInstancedMesh) return; n++; if (o.isInstancedMesh) { ni += o.count; hv += o.count * 7.31; } h += _v.x * 1.13 + _v.y * 2.71 + _v.z * 3.97 + n * 0.017; }); return [n, ni, +h.toFixed(3), +hv.toFixed(2)]; };
  if (rsm) { const r0 = rsm.render; LP.r0 = r0; rsm.render = function (lights, sc, cam) { try { if (LP.hookI >= 0 && LP.hookSM) LP.hookSM[LP.hookI] = (LP.hookSM[LP.hookI] || 0) + 1; if (smCalls.length < 8) smCalls.push(`${cam === W.camera ? 'M' : 'o'}${sc === scene ? 'S' : 'x'}${lights.length}${rsm.autoUpdate ? 'a' : ''}${rsm.needsUpdate ? 'n' : ''}`); if (sc === scene && rsm.needsUpdate && !occ) { const pl = lights.find((l) => l.isPointLight); if (pl) occ = occSig(pl); } } catch {} return r0.apply(this, arguments); }; }
  const lcnv = document.createElement('canvas'); lcnv.width = 192; lcnv.height = 108; const l2 = lcnv.getContext('2d', { willReadFrequently: true }); let lprev = null, lprev2 = null;
  const lumHi = (src) => { try { const sw = src.width || 192, sh = src.height || 108; const q = LP.roi; if (q) l2.drawImage(src, q[0] * sw, q[1] * sh, Math.max(1, (q[2] - q[0]) * sw), Math.max(1, (q[3] - q[1]) * sh), 0, 0, 192, 108); else l2.drawImage(src, sw / 4, sh / 4, sw / 2, sh / 2, 0, 0, 192, 108); // the middle quarter of the canvas (the corridor is framed there)
 const d = l2.getImageData(0, 0, 192, 108).data; const g = new Float32Array(192 * 108); let dd = 0, n6 = 0, d2 = 0, n16 = 0; for (let i = 0, k = 0; i < d.length; i += 4, k++) { g[k] = d[i] * 0.299 + d[i + 1] * 0.587 + d[i + 2] * 0.114; if (lprev) { const x = Math.abs(g[k] - lprev[k]); dd += x; if (x > 6) n6++; if (lprev2) { const y = Math.abs(g[k] - 2 * lprev[k] + lprev2[k]); d2 += y; if (y > 16) n16++; } } } const o = lprev ? [+(dd / g.length).toFixed(3), n6, lprev2 ? +(d2 / g.length).toFixed(3) : null, n16] : null; lprev2 = lprev; lprev = g; LP.gray = g;
 // round 7: the same camera, a cycle later (the drag is frame-locked and periodic: frame f and f + N have the exact same view), so the
 // change is the picture's own instability, not the motion: mean |luma change| over the floor ROI and the pixels that moved > 8
 try { const C = LP.cyc; if (C && C.on) { const i = C.idx % C.N, c = Math.floor(C.idx / C.N), cp = [W.camera.position.x, W.camera.position.y, W.camera.position.z, W.controls.target.x, W.controls.target.z];
   if (c === 0) { C.g[i] = g; C.cp[i] = cp; } else if (C.g[i] && C.cp[i].every((v, j) => Math.abs(v - cp[j]) < 1e-5)) { const h = C.g[i]; let s = 0, n8 = 0; for (let k = 0; k < g.length; k++) { const x = Math.abs(g[k] - h[k]); s += x; if (x > 8) n8++; } C.d.push([c, i, +(s / g.length).toFixed(3), n8]); } else C.miss++; } } catch {}
 return o; } catch { return null; } };
  // a few full-colour crops of the middle of the canvas (8 consecutive frames mid-sway, one still frame after it): JPEG data URLs
  const hcnv = document.createElement('canvas'); hcnv.width = 800; hcnv.height = 500; const h2 = hcnv.getContext('2d');
  const hiShot = (src) => { try { if (!(LP.hiReq > 0) || (LP.hi ||= []).length >= 26) return; LP.hiReq--; const sw = src.width, sh = src.height; const q = LP.roi; if (q) h2.drawImage(src, q[0] * sw, q[1] * sh, Math.max(1, (q[2] - q[0]) * sw), Math.max(1, (q[3] - q[1]) * sh), 0, 0, 800, 500); else h2.drawImage(src, sw / 4, sh / 4, sw / 2, sh / 2, 0, 0, 800, 500); LP.hi.push({ t: Date.now() - out.wall0, pose: LP.pose ?? 0, cam: [W.camera.position.x, W.camera.position.y, W.camera.position.z].map((x) => +x.toFixed(3)), sm: smCalls.join(','), url: hcnv.toDataURL('image/jpeg', 0.85) }); } catch {} };
  let fN = 0;
  const lightRows = () => { if (++fN % 60 === 0) scan(); const rows = []; for (const rec of LP.list) { const l = rec.l, sh = l.shadow; if (!l.castShadow && l !== sun) continue; const mk = sh ? sh.matrix.elements.map((x) => x.toFixed(4)).join(',') : ''; if (!rec.mats.has(mk)) rec.mats.set(mk, rec.mats.size); const p = l.getWorldPosition(sun.position.clone()); rows.push([rec.k, +p.x.toFixed(4), +p.y.toFixed(4), +p.z.toFixed(4), +(+l.intensity).toFixed(3), rec.mats.get(mk), sh ? +(+sh.camera.near).toFixed(3) : null, sh ? +(+sh.camera.far).toFixed(3) : null, rec.draws, l.visible ? 1 : 0, l.distance != null ? +(+l.distance).toFixed(3) : null, sh ? (sh.autoUpdate ? 1 : 0) + (sh.needsUpdate ? 2 : 0) : null]); rec.draws = 0; } return rows; };
  let pre = null;
  // round 6: renders counted by camera (M = the main view, else the camera type) and by the frameHook they came from; frameHooks wrapped in
  // place so that with LP.ovr.noOther every hook that has rendered anything (camera monitor cells, pip, continuity thumbs) is skipped
  try { const R = W.renderer; if (R && !LP.rWrap) { const rr = R.render; LP.rWrap = rr; LP.hookI = -1; LP.hookR = {}; LP.hookSM = {}; LP.rcam = {}; LP.fhSkip = 0;
    R.render = function (sc, cam) { try { const tg = cam === W.camera ? 'M' : String(cam?.type || '?'); LP.rcam[tg] = (LP.rcam[tg] || 0) + 1; if (LP.hookI >= 0) LP.hookR[LP.hookI] = (LP.hookR[LP.hookI] || 0) + 1; } catch {} return rr.apply(this, arguments); };
    LP.wrapHooks = () => { const hs = W.frameHooks; if (!hs) return; for (let i = 0; i < hs.length; i++) { const f = hs[i]; if (typeof f !== 'function' || f.__lp) continue; const g = function () { if (LP.ovr?.noOther && LP.everR?.[i]) { LP.fhSkip++; return; } const pv = LP.hookI; LP.hookI = i; try { return f.apply(this, arguments); } finally { LP.hookI = pv; if (LP.hookR[i]) (LP.everR ||= {})[i] = 1; } }; g.__lp = 1; g.__orig = f; hs[i] = g; } };
    LP.unwrapHooks = () => { const hs = W.frameHooks; if (!hs) return; for (let i = 0; i < hs.length; i++) if (hs[i]?.__orig) hs[i] = hs[i].__orig; };
    LP.wrapHooks(); } } catch {}
  const ob = scene.onBeforeRender, oa = scene.onAfterRender;
  scene.onBeforeRender = function (r, s, cam, rt) {
    try { if (cam === W.camera && !(rt ?? r.getRenderTarget?.())) { const sm = r.shadowMap; pre = { auto: sm.autoUpdate, need: sm.needsUpdate, mPre: idOf(key(sun.shadow.matrix)), busy: !!amb?.busy, film: !!amb?.film }; } } catch {}
    const ret = ob?.apply(this, arguments);
    // CM-1375 round 3 experiment: PCF filter radius forced for a framing (0 = the 5 rotated samples all land on one spot, so the per-pixel
    // screen-space rotation has no effect); set after the whole chain (the light layer refits the sun's radius every frame before this)
    try { const o = LP.ovr; if (o && cam === W.camera) { if (o.sun != null) sun.shadow.radius = o.sun; if (o.pt != null) for (const rec of LP.list) if (rec.l.isPointLight) rec.l.shadow.radius = o.pt;
      // round 4 experiments (after the whole chain, main view only): ptBias = the lamp's shadow bias / normalBias; freeze = the sun's shadow
      // window held where it was when the framing started (position, target, ortho box); full = the shadow maps redrawn every frame;
      // sunBias = the sun's bias / normalBias scaled
      if (o.ptBias) for (const rec of LP.list) if (rec.l.isPointLight && rec.l.castShadow) { rec.l.shadow.bias = o.ptBias[0]; rec.l.shadow.normalBias = o.ptBias[1]; }
      if (o.freeze) { const f = o.freeze, c = sun.shadow.camera; if (!f.p) { f.p = sun.position.clone(); f.t = sun.target.position.clone(); f.e = [c.left, c.right, c.top, c.bottom, c.near, c.far]; f.b = [sun.shadow.bias, sun.shadow.normalBias, sun.shadow.radius]; }
        sun.position.copy(f.p); sun.target.position.copy(f.t); [c.left, c.right, c.top, c.bottom, c.near, c.far] = f.e; c.updateProjectionMatrix(); [sun.shadow.bias, sun.shadow.normalBias, sun.shadow.radius] = f.b; sun.updateMatrixWorld(); sun.target.updateMatrixWorld(); }
      if (o.full) r.shadowMap.needsUpdate = true;
      if (o.rec && LP.cyc) { (LP.rec ||= [])[LP.cyc.idx % LP.cyc.N] = [sun.position.toArray(), sun.target.position.toArray()]; }
      if (o.replay && LP.cyc && LP.rec) { const q = LP.rec[LP.cyc.idx % LP.cyc.N]; if (q) { sun.position.fromArray(q[0]); sun.target.position.fromArray(q[1]); sun.updateMatrixWorld(); sun.target.updateMatrixWorld(); r.shadowMap.needsUpdate = true; } }
      if (o.ao0) { try { if (!LP.uAO) W.scene.traverse((m) => { if (LP.uAO || !m.isMesh) return; for (const mt of [].concat(m.material)) { const u = mt && r.properties?.get?.(mt)?.uniforms; if (u?.uAmbAO) { LP.uAO = u.uAmbAO; break; } } }); if (LP.uAO) { LP.aoSeen = Math.max(LP.aoSeen || 0, LP.uAO.value.x); LP.uAO.value.x = 0; } } catch {} }
      if (o.sunOff) { if (LP.sunI0 == null) LP.sunI0 = sun.intensity; sun.intensity = 0; }
      if (o.mapX && !o.mapDone) { o.mapDone = 1; const sh = sun.shadow; LP.mapPrev = sh.mapSize.x; const n2 = Math.min(r.capabilities?.maxTextureSize || 8192, LP.mapPrev * o.mapX); sh.mapSize.set(n2, n2); if (sh.map) { sh.map.depthTexture?.dispose?.(); sh.map.depthTexture = null; sh.map.dispose(); sh.map = null; } r.shadowMap.needsUpdate = true; }
      if (o.sunBias) { sun.shadow.bias *= o.sunBias[0]; sun.shadow.normalBias *= o.sunBias[1]; } } } catch {}
    return ret;
  };
  scene.onAfterRender = function (r, s, cam, rt) {
    try {
      if (cam === W.camera && !(rt ?? r.getRenderTarget?.())) {
        const sh = sun.shadow, c = sh.camera;
        out.frames.push({ t: Date.now() - out.wall0, ...pre, m: idOf(key(sh.matrix)), size: sh.mapSize.x, mapW: sh.map?.width ?? sh.map?.texture?.image?.width ?? null, d: dir(), ext: [c.left, c.right, c.top, c.bottom, c.near, c.far].map((x) => +(+x).toFixed(1)), cam: [W.camera.position.x, W.camera.position.y, W.camera.position.z].map((x) => +x.toFixed(4)), full: st?.full, part: st?.part, frm: st?.frames, skip: st?.skipped, why: st?.lastWhy, lb: st?.lastBypass, er: st?.err ? String(st.err).slice(0, 80) : null, texel: amb?.light?.texel ?? null, lum: lum(r.domElement), lh: lumHi(r.domElement), hs: hiShot(r.domElement), L: lightRows(), sm: smCalls, occ, cs: LP.csAcc.length ? LP.csAcc.splice(0) : null, pose: LP.pose ?? 0, idle: window.__nodeIdle ? (window.__nodeIdle.asleep ? 1 : 0) : null }); smCalls = []; occ = null;
      } else out.other++;
    } catch (e) { out.err = String(e); }
    return oa?.apply(this, arguments);
  };
  setTimeout(() => {
    scene.onBeforeRender = ob; scene.onAfterRender = oa;
    if (rsm && LP.r0) rsm.render = LP.r0; LP.armed = false;
    out.lights = LP.list.map((r) => ({ k: r.k, nm: r.nm, type: r.l.type, cast: !!r.l.castShadow, mats: r.mats.size })); out.inv0 = LP.inv; out.invEnd = inventory(); out.stacks = LP.stacks.slice(0, 60); out.poses = LP.poses ?? []; if (LP.gray) (LP.snaps ||= {})[`end${LP.pose ?? 0}`] = Array.from(LP.gray, (x) => Math.round(x)); out.snaps = LP.snaps ?? {};
    out.hi = LP.hi ?? []; if (LP.cyc) { (LP.cycAll ||= {})[LP.cyc.n] = { d: LP.cyc.d, miss: LP.cyc.miss }; LP.cyc = null; } out.cyc = LP.cycAll ?? null; out.aoSeen = LP.aoSeen ?? null; out.uAO = !!LP.uAO; out.hookEnd = { hookR: LP.hookR, fhSkip: LP.fhSkip, rcam: LP.rcam, everR: LP.everR ?? null }; try { LP.unwrapHooks?.(); } catch {} if (LP.rWrap) { W.renderer.render = LP.rWrap; LP.rWrap = null; } out.csTog = Object.entries(LP.csTog).sort((x, y) => y[1] - x[1]).slice(0, 25); out.whyEnd = st ? { ...st.why } : null; out.perf = cfg ? { on: cfg.on, sticky: cfg.sticky } : null; out.gpu = !!W.renderer?.isWebGPURenderer;
    out.bypassEnd = st ? (st.bypass ? { ...st.bypass } : 'absent (not the CM-1375 build)') : null;
    out.statsEnd = st ? { frames: st.frames, full: st.full, part: st.part, skipped: st.skipped, err: st.err ? String(st.err).slice(0, 200) : null, lastBypass: st.lastBypass, debug: cfg?.debug } : null;
    try { const pm = window.__perf?.mods || {}, w = pm.wgpu?.stats; out.env = { dpr: devicePixelRatio, pr: W.renderer?.getPixelRatio?.(), css: [innerWidth, innerHeight], buf: [W.renderer?.domElement?.width, W.renderer?.domElement?.height], wgpu: w ? { state: w.state, reason: w.reason, objects: w.objects, meshes: w.meshes, lit: w.lit ? { frames: w.lit.frames, why: w.lit.why, fallback: w.lit.fallback } : null } : 'absent', nodeIdle: window.__nodeIdle ? { sleeps: window.__nodeIdle.sleeps, why: window.__nodeIdle.whyCount } : null, lod: pm.lod?.stats ? { transitions: pm.lod.stats.transitions } : null, shadowMapType: W.renderer?.shadowMap?.type }; } catch (e) { out.env = { err: String(e).slice(0, 120) }; }
    out.loc = { build: (location.pathname.match(/\/v\/([0-9a-f]{6,40})\//) || [])[1] || null, debug: /[?&]perf\.shadow\.debug=1\b/.test(location.search) };
    out.mats = [...ids.keys()].map((k, i) => ({ i, m: k.split(',').map(Number) }));
    resolve(out);
  }, seconds * 1000);
});

// CM-1375 round 2: point the camera at the floor under the brightest shadow-casting light that is not the sun (the interior lamp), and
// hold still: a few framings (n = 1..3). Camera only (the editor's own MapControls); every write is blocked from the probe on.
const POSE = (n) => {
  const W = window.__workshop, LP = window.__lp, sun = W?.sun; if (!W || !LP) return { err: 'no probe' };
  const THREE_V = sun.position.constructor;
  const c = LP.list.filter((r) => r.l !== sun && r.l.castShadow && r.l.visible).sort((a, b) => b.l.intensity - a.l.intensity)[0];
  if (!c) return { err: 'no shadow-casting light besides the sun' };
  const p = c.l.getWorldPosition(sun.position.clone());
  let fy = null; try { fy = W.solidTopAt?.(p.x, p.z, p.y - 0.05); } catch {} if (!Number.isFinite(fy)) fy = p.y - 3;
  // inside the room, near the lamp: eye a little below the lamp, looking down at the floor a few metres away (three directions)
  const h = Math.max(1.2, Math.min(1.8, (p.y - fy) * 0.7));
  // 1 = view A, 2 = view B, 3 = view A again (same pose, later: does the picture come back the same?), 4 = from A, a slow dolly
  // sideways 1.5 m over 8 s (1-2 cm a frame, like a careful orbit), then still
  const cams = [[0.8, h, 1.6, -0.6, -1.8], [-0.9, h, -1.4, 0.7, 1.8], [0.8, h, 1.6, -0.6, -1.8], [0.8, h, 1.6, -0.6, -1.8]], q = cams[(n - 1) % 4];
  LP.anchor = { x: p.x, z: p.z }; LP.csOn = true; if (LP.anim) { cancelAnimationFrame(LP.anim); LP.anim = 0; }
  // CM-1375 round 3 (Sway's recording: Free view from outside and above, looking into the roofless corridor; the floor shadows jump only
  // while the view moves). 2 = a full orbit around the corridor over 11 s, 3 = still at the start of that orbit, 4 = dolly in to half the
  // distance and back over 8 s, then still. Camera only, driven per frame from requestAnimationFrame (the same path a drag takes per frame).
  const C = { x: p.x, y: fy, z: p.z + 3 }, RAD0 = 16, HGT = 10;
  const put = (ang, rr) => { W.camera.position.set(C.x + Math.sin(ang) * rr, C.y + HGT, C.z + Math.cos(ang) * rr); W.controls.target.set(C.x, C.y, C.z); W.controls.update?.(); W.camera.lookAt(C.x, C.y, C.z); W.camera.updateMatrixWorld(); window.__nodeIdle?.wake?.(); };
  const run = (ms, f) => { const t0 = performance.now(); const step = () => { const k = Math.min(1, (performance.now() - t0) / ms); f(k); LP.anim = k < 1 ? requestAnimationFrame(step) : 0; }; LP.anim = requestAnimationFrame(step); };
  // round 4 (Sway's screenshot: the cut-open corridor seen from far and above, past its open end; the floor inside jumps while the view is
  // dragged). The room that holds the lamp: its long axis, the end away from the lamp; the camera beyond that end, high, looking at the room's
  // middle. Every framing: the same 10 s drag (azimuth ±12° and dolly ±15%, two periods), then still. The picture change is measured on the
  // room's floor as it lands on the canvas (LP.roi, re-projected per frame). 2 = as is, 3 = lamp bias, 4 = sun window frozen, 5 = maps redrawn
  // every frame, 6 = sun bias ×3 / normalBias ×2.
  // round 6 (Sway's images 18 / 19): the corridor's lower level (open on one long side, debris on the floor, moonlight comes in sideways).
  // 1 / 2 = from outside, obliquely at the open lower level (either long side), 3..10 = inside the corridor looking down it at the lamp
  // (image 19); the same 10 s drag each time (yaw +-6 deg and +-0.4 m along the corridor, two periods), then still.
  // 3 = as is, 4 = sun window frozen, 5 = maps redrawn every frame, 6 = sun bias x3 / normalBias x2, 7 = sun map edge x2,
  // 8 = lamp bias -0.004 / normalBias 0.05, 9 = frameHooks that ever rendered skipped (camera monitor, pip, thumbs), 10 = as is again
  {
    try { LP.wrapHooks?.(); } catch {}
    const snap = { hookR: { ...(LP.hookR || {}) }, hookSM: { ...(LP.hookSM || {}) }, fhSkip: LP.fhSkip ?? 0, rcam: { ...(LP.rcam || {}) }, nHooks: W.frameHooks?.length ?? null };
    LP.hookR = {}; LP.hookSM = {}; LP.fhSkip = 0; LP.rcam = {};
    if (LP.mapPrev) { const sh = sun.shadow, m0 = LP.mapPrev; LP.mapPrev = 0; sh.mapSize.set(m0, m0); if (sh.map) { sh.map.depthTexture?.dispose?.(); sh.map.depthTexture = null; sh.map.dispose(); sh.map = null; } W.renderer.shadowMap.needsUpdate = true; }
    let room = null; try { const bx = [1e9, 1e9, 1e9, -1e9, -1e9, -1e9]; let nW = 0; const v = new THREE_V(), walls = [];
      W.scene.traverseVisible((o) => { if (!o.isMesh || o.isInstancedMesh || !o.geometry) return; const g = o.geometry; if (!g.boundingBox) g.computeBoundingBox(); const b = g.boundingBox; if (!b) return; const q = [1e9, 1e9, 1e9, -1e9, -1e9, -1e9];
        for (let k = 0; k < 8; k++) { v.set(k & 1 ? b.max.x : b.min.x, k & 2 ? b.max.y : b.min.y, k & 4 ? b.max.z : b.min.z).applyMatrix4(o.matrixWorld); q[0] = Math.min(q[0], v.x); q[1] = Math.min(q[1], v.y); q[2] = Math.min(q[2], v.z); q[3] = Math.max(q[3], v.x); q[4] = Math.max(q[4], v.y); q[5] = Math.max(q[5], v.z); }
        const lx = q[3] - q[0], lz = q[5] - q[2], ly = q[4] - q[1], cx = (q[0] + q[3]) / 2, cz = (q[2] + q[5]) / 2; if (Math.max(lx, lz) < 10 || Math.max(lx, lz) > 120 || Math.hypot(cx - p.x, cz - p.z) > 40) return;
        if (walls.length < 12) walls.push(q.map((x) => +x.toFixed(2))); if (ly < 2 || ly > 30) return;
        nW++; for (let k = 0; k < 3; k++) { bx[k] = Math.min(bx[k], q[k]); bx[k + 3] = Math.max(bx[k + 3], q[k + 3]); } });
      if (nW) { const lx = bx[3] - bx[0], lz = bx[5] - bx[2], cx = (bx[0] + bx[3]) / 2, cz = (bx[2] + bx[5]) / 2, fy1 = Number.isFinite(fy) ? fy : bx[1];
        room = { nW, walls, box: bx.map((x) => +x.toFixed(2)), cx, cz, fy: fy1, len: Math.max(lx, lz), ax: lx >= lz ? { x: 1, z: 0 } : { x: 0, z: 1 } }; } } catch (e) { LP.roomErr = String(e).slice(0, 80); }
    let ax = { x: 0, z: 1 }, len = 20, mid = { x: p.x, z: p.z + 10 }, fy0 = fy;
    if (room) { ax = room.ax; len = room.len; mid = { x: room.cx, z: room.cz }; fy0 = room.fy; if ((p.x - mid.x) * ax.x + (p.z - mid.z) * ax.z > 0) ax = { x: -ax.x, z: -ax.z }; } // ax points away from the lamp
    LP.room = room ? { nW: room.nW, walls: room.walls, box: room.box, len: +len.toFixed(1), fy: +fy0.toFixed(2) } : { err: LP.roomErr ?? 'none' };
    const lat = { x: ax.z, z: -ax.x }, at = (u, w, y) => new THREE_V(mid.x + ax.x * u + lat.x * w, fy0 + y, mid.z + ax.z * u + lat.z * w);
    const setCam = (P0, T0) => { W.camera.position.copy(P0); W.controls.target.copy(T0); W.controls.update?.(); W.camera.lookAt(T0); W.camera.updateMatrixWorld(); window.__nodeIdle?.wake?.(); };
    if (LP.cyc) { (LP.cycAll ||= {})[LP.cyc.n] = { d: LP.cyc.d, miss: LP.cyc.miss }; LP.cyc = null; }
    if (LP.sunI0 != null) { sun.intensity = LP.sunI0; LP.sunI0 = null; }
    // round 11 (round 10: with both shadow lights off the floor still shows the same lit patches, and no perf layer changes it): the corridor's
    // floor slab (top at y = 0) lies in the same plane as the ground tiles (y = 0), so the two depth-fight. 1 = as is, 2 = ground tiles hidden,
    // 3 = the corridor floor raised 1 cm, 4 = ground materials pushed back in depth (polygonOffset 1 / 4). Still crop, then two mid-drag.
    if (LP.gUndo) { for (const f of LP.gUndo) f(); LP.gUndo = null; }
    const und = []; let fl = null;
    W.scene.traverse((o) => { if (!o.isMesh || !o.geometry) return; const g = o.geometry; if (!g.boundingBox) g.computeBoundingBox(); const b = g.boundingBox; if (!b) return; const v = new THREE_V(), q = [1e9, 1e9, 1e9, -1e9, -1e9, -1e9];
      for (let k = 0; k < 8; k++) { v.set(k & 1 ? b.max.x : b.min.x, k & 2 ? b.max.y : b.min.y, k & 4 ? b.max.z : b.min.z).applyMatrix4(o.matrixWorld); q[0] = Math.min(q[0], v.x); q[1] = Math.min(q[1], v.y); q[2] = Math.min(q[2], v.z); q[3] = Math.max(q[3], v.x); q[4] = Math.max(q[4], v.y); q[5] = Math.max(q[5], v.z); }
      if (!fl && q[4] - q[1] < 0.2 && Math.abs(q[4] - fy) < 0.01 && Math.max(q[3] - q[0], q[5] - q[2]) > 8 && Math.max(q[3] - q[0], q[5] - q[2]) < 60 && !o.userData?.ground) { let k = null, own = o; for (let i = 0; own && i < 8 && !k; i++, own = own.parent) k = own.userData?.obj?.kind ?? own.userData?.kind ?? null; fl = { o, q: q.map((x) => +x.toFixed(3)), kind: k, mat: [].concat(o.material)[0]?.type, pos: o.position.toArray().map((x) => +x.toFixed(3)), par: o.parent?.type }; }
      if (o.userData?.ground) und.push(o); });
    LP.floorInfo = fl ? { q: fl.q, kind: fl.kind, mat: fl.mat, pos: fl.pos, par: fl.par } : null; LP.nGround = und.length;
    const gu = [];
    // round 12 = Mac before / after for the fix (cinemap_3D_world ground/view.js: terrain chunk materials polygonOffset 1 / 4), applied here at
    // run time to the same materials (terrain chunks only): 1 = inside as is, 2 = inside with the fix, 3 = outside as is, 4 = outside with the fix
    const FIX = n === 2 || n === 4; let nFix = 0;
    if (FIX) for (const o of und) { if (!/^\u5730\u9762\u5757 /.test(o.name || '')) continue; for (const m of [].concat(o.material)) { if (!m) continue; nFix++; const s0 = [m.polygonOffset, m.polygonOffsetFactor, m.polygonOffsetUnits]; m.polygonOffset = true; m.polygonOffsetFactor = 1; m.polygonOffsetUnits = 4; gu.push(() => { [m.polygonOffset, m.polygonOffsetFactor, m.polygonOffsetUnits] = s0; }); } }
    LP.nFix = nFix;
    if (false) for (const o of und) for (const m of [].concat(o.material)) { if (!m) continue; const s0 = [m.polygonOffset, m.polygonOffsetFactor, m.polygonOffsetUnits]; m.polygonOffset = true; m.polygonOffsetFactor = 1; m.polygonOffsetUnits = 4; gu.push(() => { [m.polygonOffset, m.polygonOffsetFactor, m.polygonOffsetUnits] = s0; }); }
    LP.gUndo = gu; LP.ovr = null;
    setTimeout(() => { LP.hiReq = 1; }, 1800); setTimeout(() => { LP.hiReq = 2; }, 3700);
    let casters = null; LP.ambGet = (() => { try { const g = W.ambience?.get?.() || {}; return { ao: g.ao, aoMode: g.aoMode, wallAO: g.wallAO, contact: g.contact, shadow: g.shadow, shadowRate: g.shadowRate, night: g.night }; } catch (e) { return String(e).slice(0, 60); } })();
    const hiN = 0; if (hiN) setTimeout(() => { LP.hiReq = hiN; }, 3300);
    let put3;
    put3 = n <= 2 ? (k1, k2) => { const P0 = at(len / 2 - 1.5 + 0.4 * k2, 0, 1.6), T0 = at(len / 2 - 1.5 - 12, 12 * Math.tan(0.105 * k1), 0.6); setCam(P0, T0); LP.roi = [0.3, 0.6, 0.75, 1]; }
      : (k1, k2) => { const P0 = at(len / 2 + 5 + 0.4 * k2, 4 + 0.8 * k1, 3), T0 = at(len / 2 - 3, 0, 0.8); setCam(P0, T0); LP.roi = [0.2, 0.3, 0.85, 1]; };
    put3(0, 0);
    setTimeout(() => { const N = 90, CY = 4; LP.cyc = { on: true, n, N, idx: 0, g: [], cp: [], d: [], miss: 0 }; let f = 0;
      const step = () => { const k = (f % N) / N; put3(Math.sin(2 * Math.PI * k), Math.sin(2 * Math.PI * k + 1)); LP.cyc.idx = f; f++;
        if (f < N * CY) LP.anim = requestAnimationFrame(step); else { LP.anim = 0; setTimeout(() => { if (LP.cyc) LP.cyc.on = false; }, 100); } };
      LP.anim = requestAnimationFrame(step); }, 2500);
    LP.prevSnap = snap;
  }
  if (n === 4 && false) { const t0 = performance.now(), c0 = W.camera.position.clone(), g0 = W.controls.target.clone(); const iv = setInterval(() => { const k = Math.min(1, (performance.now() - t0) / 8000); W.camera.position.set(c0.x - 1.5 * k, c0.y, c0.z); W.controls.target.set(g0.x - 1.5 * k, g0.y, g0.z); W.controls.update?.(); window.__nodeIdle?.wake?.(); if (k >= 1) clearInterval(iv); }, 16); }
  if (LP.gray) (LP.snaps ||= {})[`end${n - 1}`] = Array.from(LP.gray, (x) => Math.round(x));
  LP.pose = n; const r = { n, nFix: LP.nFix ?? null, floorInfo: LP.floorInfo ?? null, nGround: LP.nGround ?? null, amb: LP.ambGet ?? null, aoSt: (() => { try { return W.ambience?.light?.stats?.()?.ao ?? W.ambience?.stats?.()?.ao ?? null; } catch { return null; } })(), prev: LP.prevSnap ?? null, room: LP.room ?? null, roi: LP.roi ? LP.roi.map((x) => +x.toFixed(3)) : null, k: c.k, nm: c.nm, light: [p.x, p.y, p.z].map((x) => +x.toFixed(2)), floor: +(+fy).toFixed(2), cam: [W.camera.position.x, W.camera.position.y, W.camera.position.z].map((x) => +x.toFixed(2)) };
  (LP.poses ||= []).push(r); return r;
};

const GUARD = () => { if (window.__roGuard) return 0; window.__roGuard = []; const note = (m, u) => { try { const x = new URL(u, location.href); window.__roGuard.push(`${m} ${x.host}`); } catch {} };
    // __roAllowEngine (editor frames of a preview swap, before the probe only): same-host /api/engine/* compute calls pass
    const engineOk = (u) => { try { const x = new URL(u, location.href); return !!window.__roAllowEngine && x.host === location.host && (x.pathname.startsWith('/api/engine/') || x.pathname === '/api/assets/sign'); } catch { return false; } };
    const f0 = window.fetch; window.fetch = function (i, o) { const m = String(o?.method || (i && i.method) || 'GET').toUpperCase(); if (!['GET', 'HEAD', 'OPTIONS'].includes(m) && !engineOk(i?.url || i)) { note(m, i?.url || i); return Promise.reject(new TypeError('read-only probe')); } return f0.apply(this, arguments); };
    const o0 = XMLHttpRequest.prototype.open, s0 = XMLHttpRequest.prototype.send; XMLHttpRequest.prototype.open = function (m, u) { this.__ro = [String(m).toUpperCase(), u]; return o0.apply(this, arguments); };
    XMLHttpRequest.prototype.send = function () { const [m, u] = this.__ro || ['GET']; if (!['GET', 'HEAD', 'OPTIONS'].includes(m) && !engineOk(u)) { note(m, u); this.abort(); return; } return s0.apply(this, arguments); };
    if (navigator.sendBeacon) navigator.sendBeacon = (u) => { note('BEACON', u); return false; };
    // multi-person rooms / scene sync (scene-transport.js, scene-sync.js, Supabase realtime) write over WebSocket / DataChannel, not HTTP:
    // every send is dropped and counted (the prototype patch also covers sockets that were already open)
    window.__roWs = { ws: 0, dc: 0, hosts: {} };
    if (window.WebSocket) WebSocket.prototype.send = function () { window.__roWs.ws++; try { const h = new URL(this.url).host; window.__roWs.hosts[h] = (window.__roWs.hosts[h] || 0) + 1; } catch {} };
    if (window.RTCDataChannel) RTCDataChannel.prototype.send = function () { window.__roWs.dc++; };
    return 1; };

let ctx = null;
process.on('unhandledRejection', (e) => { result.unhandled = String(e?.message || e).slice(0, 200); }); // a late rejection must not end the run before save()
try {
  // chrome_args input 'dsf=2': a Retina-like device scale factor (the person's MacBook), the rest are Chrome flags
  const CA = (process.env.CHROME_ARGS || '').split(/\s+/).filter(Boolean), DSF = Number((CA.find((a) => /^dsf=\d/.test(a)) || '').slice(4)) || 0;
  let page; ({ ctx, page } = await launch('chromium', { dsf: DSF, args: CA.filter((a) => !/^dsf=/.test(a)) })); result.dsf = DSF;
  await signInProd(page);
  // what the CineMap side answers (status only, no URLs with ids): a Vercel challenge, 401 / 403, or nothing
  const cmNet = []; ctx.on('response', (r) => { try { const u = new URL(r.url()); if (/cinemap\./.test(u.host) && (r.status() >= 400 || /^\/p\/|editor\.html|\/api\/(me|session|auth)/.test(u.pathname))) cmNet.push(`${r.status()} ${u.host}${u.pathname.replace(/[0-9a-f-]{36}/g, ':id').slice(0, 60)}`); } catch {} });
  ctx.on('console', (m) => { try { const u = m.location()?.url || ''; if (/cinemap\./.test(u) && m.type() === 'error') cmNet.push(`console ${m.text().slice(0, 140)}`); } catch {} });
  // one top-level visit to CineMap first (its own sign-in via TapNow, and Vercel's bot check), as a person who used CineMap before would have
  const cm = await ctx.newPage(); await cm.goto(`https://${cfg.cinemap || 'cinemap.tapnow.ai'}/?from=tapnow`, { waitUntil: 'domcontentloaded', timeout: 120000 }).catch(() => {}); await sleep(15000);
  result.cinemapTop = { host: (() => { try { return new URL(cm.url()).host; } catch { return ''; } })(), path: (() => { try { return new URL(cm.url()).pathname.slice(0, 30); } catch { return ''; } })(), title: (await cm.title().catch(() => '')).slice(0, 60) };
  await shot(cm, 'cinemap-top'); await cm.close();
  // write guard, installed now and switched by phase: 0 = nothing blocked (#204 before the probe), 1 = writes from the editor frame (the
  // preview's code) blocked, 2 = from the probe on, every write to any host blocked (#204)
  const blocked = { byHost: {}, paths: [], inPage: [], pre: { byHost: {}, paths: [], passedByHost: {}, passedPaths: [], inPage: [], ws: 0, dc: 0, wsHosts: {} } }; result.blockedWrites = blocked;
  const mask = (u) => `${u.host}${u.pathname.replace(/[0-9a-f-]{36}/g, ':id').replace(/[0-9a-f]{20,}/g, ':h').slice(0, 60)}`;
  let phase = 0;
  await ctx.route('**/*', (route) => {
    const q = route.request(); const m = q.method(); if (m === 'GET' || m === 'HEAD' || m === 'OPTIONS' || phase === 0) return route.fallback();
    let u = null; try { u = new URL(q.url()); } catch {}
    if (phase === 1) {
      let fu = null; try { fu = q.frame().url(); } catch {}
      const cmHost = !!u && /cinemap\./.test(u.host), fromEditor = fu == null ? cmHost : /\/app\/procgen\//.test(fu) && /cinemap\./.test(fu);
      const P = blocked.pre;
      // round 4 (several sets opened, canvas zoomed): only these pass, from any frame
      if (u && u.host === CM_HOST && (u.pathname.startsWith('/api/engine/') || u.pathname === '/api/assets/sign')) { if (u) { P.passedByHost[u.host] = (P.passedByHost[u.host] || 0) + 1; if (P.passedPaths.length < 40) P.passedPaths.push(`${m} ${mask(u)}${fromEditor ? ' (editor)' : ''}`); } return route.fallback(); }
      if (u) { P.byHost[u.host] = (P.byHost[u.host] || 0) + 1; if (P.paths.length < 40) P.paths.push(`${m} ${mask(u)}`); } return route.abort();
    }
    if (u) { blocked.byHost[u.host] = (blocked.byHost[u.host] || 0) + 1; if (blocked.paths.length < 60) blocked.paths.push(`${m} ${mask(u)}`); } return route.abort();
  });
  const shadowLog = []; result.shadowLog = shadowLog; const edErrors = []; result.editorErrors = edErrors;
  ctx.on('console', (msg) => { try { const t = msg.text(); if (/^\[perf\.shadow\]/.test(t) && shadowLog.length < 200) shadowLog.push({ at: Date.now(), t: t.slice(0, 120) }); else if (msg.type() === 'error' && /\/app\/procgen\//.test(msg.location()?.url || '') && edErrors.length < 30) edErrors.push(t.slice(0, 160)); } catch {} });
  const reqFail = []; result.requestFailed = reqFail; ctx.on('requestfailed', (q) => { try { const u = new URL(q.url()); if (/cinemap\./.test(u.host) && reqFail.length < 30) reqFail.push(`${q.failure()?.errorText || '?'} ${mask(u)}`); } catch {} });
  page.on('pageerror', (e) => { if (edErrors.length < 30) edErrors.push(`pageerror ${String(e?.message || e).slice(0, 160)}`); });
  if (CMP) {
    const swap = { host: CMP, query: CMQ, pass: null, build: null, redirects: 0, served: 0, bytes: 0, statuses: {}, errors: [], htmlRefs: 0 }; result.swap = swap;
    const pv = await ctx.newPage();
    await pv.goto(`https://${CMP}/app/procgen/no-swipe-back.js`, { waitUntil: 'domcontentloaded', timeout: 120000 }).catch((e) => log('preview tab', String(e?.message || e).slice(0, 120)));
    await sleep(8000);
    const pvFetch = (u) => pv.evaluate(async (url) => {
      const r = await fetch(url, { credentials: 'include', cache: 'no-store' }); const b = new Uint8Array(await r.arrayBuffer());
      let s = ''; for (let i = 0; i < b.length; i += 0x8000) s += String.fromCharCode.apply(null, b.subarray(i, i + 0x8000));
      return { status: r.status, url: r.url, headers: [...r.headers], body: btoa(s) };
    }, u);
    const tryEditor = async () => { const r = await pvFetch(`https://${CMP}/v/0000000000/app/procgen/editor.html`);
      let build = (new URL(r.url).pathname.match(/^\/v\/([0-9a-f]{6,40})\/app\//) || [])[1] || null;
      if (r.status === 200 && (!build || build === '0000000000')) { const n = {}; for (const m of Buffer.from(r.body, 'base64').toString('utf8').matchAll(/\/v\/([0-9a-f]{10})\/app\//g)) if (m[1] !== '0000000000') n[m[1]] = (n[m[1]] || 0) + 1; build = Object.entries(n).sort((a, b) => b[1] - a[1])[0]?.[0] || build; } // no skew redirect: the build the page links to
      return { r, build }; };
    const ok = (t) => t.r && t.r.status === 200 && t.build && t.build !== '0000000000';
    let t = await tryEditor().catch((e) => ({ err: String(e?.message || e).slice(0, 160) }));
    swap.firstTry = t.r ? { status: t.r.status, build: !!t.build } : t;
    if (!ok(t)) {
      // the preview's engine gate wants an engine pass (wb_pass). Previews sign passes with the same company key as production, so the
      // pass the production CineMap session already holds is offered to the preview host too. Only that one cookie: the session's own
      // cookies (wb_access / wb_refresh) never leave cinemap.tapnow.ai. The value is never printed.
      const pc = (await ctx.cookies(`https://${CM_HOST}/`)).find((c) => c.name === 'wb_pass');
      if (pc) {
        await ctx.addCookies([{ name: 'wb_pass', value: pc.value, domain: CMP, path: '/', expires: pc.expires > 0 ? pc.expires : -1, httpOnly: true, secure: true, sameSite: 'Lax' }]);
        swap.pass = 'production engine pass'; t = await tryEditor().catch((e) => ({ err: String(e?.message || e).slice(0, 160) }));
      } else swap.pass = 'no engine pass on the production CineMap session';
    } else swap.pass = 'preview host already open';
    swap.secondTry = t.r ? { status: t.r.status, build: !!t.build } : t;
    if (!ok(t)) { await shot(pv, 'preview-tab'); throw new Error(`preview editor not reachable (${JSON.stringify(swap.secondTry).slice(0, 120)}, pass: ${swap.pass})`); }
    const PB = t.build; swap.build = PB; swap.htmlRefs = (Buffer.from(t.r.body, 'base64').toString('utf8').match(new RegExp(`/v/${PB}/`, 'g')) || []).length;
    const EDITOR = /^\/v\/[0-9a-f]{6,40}\/app\/procgen\/editor\.html$/;
    const need = new URLSearchParams(CMQ);
    const DROP = new Set(['content-encoding', 'content-length', 'transfer-encoding', 'connection', 'set-cookie']);
    // Playwright does not route the request a fulfilled redirect leads to (run #213: the 302 went to production, which sent it back to
    // its own build), so the editor page is answered in place with the preview's HTML. Its absolute links point at /v/<preview build>/;
    // its relative ones resolve under the production build's folder, so editor-frame requests for any other build (or none) are
    // answered with the preview's file of the same path too. The production /p/ page's own requests are left alone.
    const ANY = /^\/(?:v\/[0-9a-f]{6,40}\/)?app\//;
    const editorReq = (q) => { try { const f = q.frame(); return /\/app\/procgen\//.test(f.url()) ? 'editor' : null; } catch { return 'worker'; } };
    swap.otherBuild = 0; swap.workerReq = 0;
    await ctx.route((u) => u.host === CM_HOST && (EDITOR.test(u.pathname) || ANY.test(u.pathname)), async (route) => {
      const q = route.request(); if (q.method() !== 'GET' && q.method() !== 'HEAD') return route.fallback();
      const u = new URL(q.url());
      let rel = u.pathname.replace(/^\/v\/[0-9a-f]{6,40}\//, '/');
      if (!EDITOR.test(u.pathname) && !u.pathname.startsWith(`/v/${PB}/`)) { const who = editorReq(q); if (!who) return route.fallback(); swap.otherBuild++; if (who === 'worker') swap.workerReq++; }
      if (EDITOR.test(u.pathname)) swap.editorPage = (swap.editorPage || 0) + 1;
      try {
        const r = await pvFetch(`https://${CMP}/v/${PB}${rel}${u.search}`); const body = Buffer.from(r.body, 'base64');
        swap.served++; swap.bytes += body.length; swap.statuses[r.status] = (swap.statuses[r.status] || 0) + 1;
        if (r.status >= 400 && swap.errors.length < 20) swap.errors.push(`${r.status} ${rel.slice(0, 80)}`);
        // the preview's frame-ancestors lists the test TapNow hosts, not app.tapnow.ai, so the framed editor page was refused (run #214: one
        // file served, then nothing): that one directive is dropped (and X-Frame-Options); the rest of its policy (script hashes) stays
        const hs = Object.fromEntries(r.headers.filter(([k]) => !DROP.has(k) && k !== 'x-frame-options'));
        for (const k of ['content-security-policy', 'content-security-policy-report-only']) if (hs[k]) { const v = hs[k].split(';').filter((d) => !/^\s*frame-ancestors\b/i.test(d)).join(';'); if (v !== hs[k]) swap.faDropped = (swap.faDropped || 0) + 1; hs[k] = v; }
        return await route.fulfill({ status: r.status, headers: { ...hs, 'cache-control': 'no-store' }, body });
      } catch (e) { if (swap.errors.length < 20) swap.errors.push(`${rel.slice(0, 80)}: ${String(e?.message || e).slice(0, 100)}`); return route.abort().catch(() => {}); }
    });
    // in the editor frame, before its first script: the debug switch goes into its address (the cache reads location.search when it
    // installs), and its own write guard (fetch / XHR / beacon / WebSocket / DataChannel; engine compute and asset signing excepted)
    const ADDQ = JSON.stringify([...need]);
    await ctx.addInitScript({ content: `if (/cinemap\\./.test(location.host) && /\\/app\\/procgen\\//.test(location.pathname)) { try { const sp = new URLSearchParams(location.search); let ch = false; for (const [k, v] of ${ADDQ}) if (sp.get(k) !== v) { sp.set(k, v); ch = true; } if (ch) history.replaceState(history.state, '', location.pathname + '?' + sp + location.hash); } catch {} window.__roAllowEngine = true; (${GUARD.toString()})(); }` });
    await page.bringToFront(); phase = 1;
    log('preview swap ready', JSON.stringify({ host: CMP, pass: swap.pass, htmlRefs: swap.htmlRefs }));
  }
  // round 5: what the viewer tells the canvas about playback (type, camera count, length, view); nothing else of the message is kept
  await page.addInitScript(() => { window.__pbMsgs = []; window.addEventListener('message', (e) => { try { const d = e.data; const t = d?.type ?? d?.msg?.type; if (typeof t === 'string' && /playback|ready|scene|error/i.test(t) && window.__pbMsgs.length < 60) window.__pbMsgs.push({ at: Math.round(performance.now()), t, cams: d?.payload?.cams?.length ?? null, dur: d?.payload?.duration ?? null, view: d?.payload?.view ?? null, segs: d?.payload?.segments?.length ?? null }); } catch {} }, true); });
  await page.goto(`https://${APP}/p/${cfg.canvas}?t=c`, { waitUntil: 'domcontentloaded', timeout: 120000 }); await sleep(20000); await dismiss(page);
  result.canvasOpened = /\/p\//.test(page.url());
  // CM-1375 round 4: Sway's recording is of a set that has a camera (the playback row says "1 camera"); the configured node opens one
  // without. List every film-set card on the canvas (titles stay in the encrypted results), open each one whose title matches the
  // configured one, and keep the first that shows the playback row. Opening a set is a read; nothing on the canvas is changed.
  const ENTER = 'button:has-text("Enter 3D film set")';
  const listCards = () => page.evaluate((b) => [...document.querySelectorAll('[data-id]')].filter((n) => [...n.querySelectorAll('button')].some((x) => /Enter 3D film set/.test(x.textContent || ''))).map((n) => { const r = n.getBoundingClientRect(); return { id: n.getAttribute('data-id'), t: (n.textContent || '').replace(/\s+/g, ' ').slice(0, 80), x: Math.round(r.x), y: Math.round(r.y) }; }), ENTER);
  const centre = async (id) => { const sel = `[data-id="${id}"]`; const rect = () => page.evaluate((s) => { const n = document.querySelector(s); if (!n) return null; const r = n.getBoundingClientRect(); return { x: r.x, y: r.y, w: r.width, h: r.height }; }, sel);
    let r = await rect(); for (let i = 0; i < 30 && !r; i++) { await sleep(2000); r = await rect(); } if (!r) return false; await page.mouse.move(800, 500);
    for (let i = 0; i < 30 && r; i++) { const dx = r.x + r.w / 2 - 800, dy = r.y + Math.min(r.h, 400) / 2 - 500; if (Math.abs(dx) < 40 && Math.abs(dy) < 40) break; await page.mouse.wheel(Math.max(-800, Math.min(800, dx / 1.2)), Math.max(-800, Math.min(800, dy / 1.2))); await sleep(400); r = await rect(); }
    return true; };
  result.cardFound = await centre(cfg.node); // the canvas can take longer than 20 s to draw (run #212)
  if (!result.cardFound) { await shot(page, 'no-card'); throw new Error('set card not found (no access to this canvas, or not drawn as DOM)'); }
  const seen = new Map(); for (const c of await listCards()) seen.set(c.id, c);
  await page.mouse.move(800, 500); for (let z = 0; z < 6; z++) { await page.keyboard.down('Control'); await page.mouse.wheel(0, 300); await page.keyboard.up('Control'); await sleep(700); for (const c of await listCards()) if (!seen.has(c.id)) seen.set(c.id, c); }
  await shot(page, 'cards-zoomed-out');
  const title0 = (seen.get(cfg.node)?.t || '').slice(0, 8);
  result.cards = [...seen.values()].map((c) => ({ conf: c.id === cfg.node, t: c.t, x: c.x, y: c.y }));
  for (let z = 0; z < 6; z++) { await page.keyboard.down('Control'); await page.mouse.wheel(0, -300); await page.keyboard.up('Control'); await sleep(500); }
  const cands = [...seen.values()].filter((c) => c.id !== cfg.node && title0 && c.t.startsWith(title0)).map((c) => c.id).concat([cfg.node]);
  const camsText = async () => { const l = page.getByText(/^\d+ cameras?$/); return (await l.count().catch(() => 0)) ? (await l.first().textContent().catch(() => '')) : ''; };
  const waitEditor = async (n) => { for (let i = 0; i < n; i++) { await sleep(1000); for (const f of page.frames()) { if (!/editor\.html/.test(f.url())) continue; if (await f.evaluate(() => !!window.__workshop?.sun && !!window.__workshop?.ambience).catch(() => false)) return f; } } return null; };
  result.tried = [];
  let picked = null;
  for (const id of cands.slice(0, 5)) {
    const ok = await centre(id); if (!ok) { result.tried.push({ conf: id === cfg.node, found: false }); continue; }
    await sleep(3000); await page.click(`[data-id="${id}"] ${ENTER}`, { timeout: 30000 }).catch(() => {});
    const f = await waitEditor(120); await sleep(10000); const cams = await camsText();
    result.tried.push({ conf: id === cfg.node, editor: !!f, cams, t: (seen.get(id)?.t || '').slice(0, 40) }); await shot(page, `try-${result.tried.length}`);
    if (cams || id === cfg.node) { picked = id; break; }
    await page.keyboard.press('Escape').catch(() => {}); await sleep(1500); const cl = page.getByRole('button', { name: /close/i }); if (await page.frames().some((fr) => /editor\.html/.test(fr.url()))) await cl.last().click({ timeout: 3000 }).catch(() => {}); await sleep(4000);
  }
  result.picked = picked === cfg.node ? 'configured' : picked ? 'other' : 'none';
  log('CARDS', JSON.stringify({ n: result.cards.length, sameTitle: cands.length - 1, tried: result.tried.map((x) => ({ conf: x.conf, editor: x.editor, cams: x.cams })), picked: result.picked }));
  let ed = null; const edLog = []; result.editorLog = edLog; result.editorState = [];
  ctx.on('console', (m) => { try { const u = m.location()?.url || ''; if (/\/app\/procgen\//.test(u) && edLog.length < 120) edLog.push(`${m.type()} ${m.text().slice(0, 200)}`); } catch {} });
  for (let i = 0; i < 150 && !ed; i++) {
    await sleep(1000);
    if (i % 10 === 9) for (const f of page.frames()) { if (!/editor\.html/.test(f.url())) continue; const st = await f.evaluate(() => ({ rs: document.readyState, w: !!window.__workshop, sun: !!window.__workshop?.sun, amb: !!window.__workshop?.ambience, res: performance.getEntriesByType('resource').length, txt: (document.body?.innerText || '').slice(0, 120) })).catch((e) => ({ err: String(e?.message || e).slice(0, 80) })); result.editorState.push({ i, ...st }); }
    if (i === 60 || i === 105) { const rb = page.getByRole('button', { name: /^Retry$/ }); if (await rb.count().catch(() => 0)) { log('popup says it could not connect; Retry'); await shot(page, `retry-${i}`); await rb.first().click().catch(() => {}); } }
    for (const f of page.frames()) { if (!/editor\.html/.test(f.url())) continue; if (await f.evaluate(() => !!window.__workshop?.sun && !!window.__workshop?.ambience).catch(() => false)) { ed = f; break; } } }
  result.cmNet = cmNet.slice(-30); result.frames = page.frames().map((f) => { try { const u = new URL(f.url()); return `${u.host}${u.pathname.replace(/[0-9a-f-]{36}/g, ':id').slice(0, 40)}`; } catch { return ''; } }).filter(Boolean).slice(0, 12);
  result.editorFrame = !!ed; if (!ed) { await shot(page, 'no-editor'); throw new Error('editor frame never came up (3D view did not load)'); }
  await sleep(8000); await shot(page, 'popup-open');
  // read-only guard: moving the camera changes the scene's saved state (ui/save.js keeps the camera pose), so from here on EVERY write
  // request (anything but GET / HEAD / OPTIONS) to ANY host is aborted and counted per host: tapnow.ai, cinemap.tapnow.ai, Supabase,
  // storage, whatever the save path uses. Two layers: the browser context's router, and fetch / XHR / sendBeacon patched inside every
  // frame of the popup page (catches anything the router would not see). Reads still pass, so the view keeps rendering.
  // what the editor's guard caught before the probe (preview swap only), then the full guard (#204) from here on
  for (const f of page.frames()) { const g = await f.evaluate(() => { const r = { g: (window.__roGuard || []).splice(0), w: window.__roWs ? { ...window.__roWs } : null }; window.__roAllowEngine = false; if (window.__roWs) window.__roWs = { ws: 0, dc: 0, hosts: {} }; return r; }).catch(() => null);
    if (g) { blocked.pre.inPage.push(...g.g); if (g.w) { blocked.pre.ws += g.w.ws; blocked.pre.dc += g.w.dc; for (const [h, n] of Object.entries(g.w.hosts)) blocked.pre.wsHosts[h] = (blocked.pre.wsHosts[h] || 0) + n; } } }
  phase = 2;
  // sockets opened from here on (also from workers): connect through Playwright, pass server -> page, drop page -> server
  blocked.wsRouted = 0; blocked.wsRoutedHosts = {};
  if (ctx.routeWebSocket) await ctx.routeWebSocket(/.*/, (ws) => { const server = ws.connectToServer(); let h = '?'; try { h = new URL(ws.url()).host; } catch {}
    ws.onMessage(() => { blocked.wsRouted++; blocked.wsRoutedHosts[h] = (blocked.wsRoutedHosts[h] || 0) + 1; }); server.onMessage((m) => ws.send(m)); }).catch((e) => log('routeWebSocket unavailable', String(e).slice(0, 100)));
  for (const f of page.frames()) await f.evaluate(GUARD).catch(() => {});
  page.on('framenavigated', (f) => { f.evaluate(GUARD).then(() => f.evaluate(() => { window.__roAllowEngine = false; })).catch(() => {}); });
  // probe + screenshots side by side
  // round 4 diag: which layer could cut the corridor open in the main view (Sway's screenshot shows it roofless, ours shows the roof)
  const DIAG = () => { const W = window.__workshop, I = window.__interior, M = I?.M, r = {};
    try { r.rooms = W.indoor?.rooms?.()?.length ?? null; r.indoorStats = W.indoor?.stats ? JSON.stringify(W.indoor.stats).slice(0, 200) : null; r.cutState = W.indoor?.state ? { on: W.indoor.state.on, seal: W.indoor.state.seal } : null; } catch (e) { r.e1 = String(e).slice(0, 80); }
    try { r.interior = M ? { mode: M.mode, edit: M.edit, suspended: !!M.suspended, shootPlan: !!M.shootPlan, cluster: !!M.cluster, inside: !!I.inside } : null; } catch (e) { r.e2 = String(e).slice(0, 80); }
    try { r.shoot = window.__shoot ? { view: window.__shoot.currentView ?? null } : null; r.body = [...document.body.classList].filter((c) => /shoot|interior|lens|plan|director|film/.test(c)).join(' '); } catch {}
    try { const kinds = {}; for (const o of W.objects) { const k = o.kind?.id ?? '?'; kinds[k] = (kinds[k] || 0) + 1; } r.kinds = kinds; } catch {}
    try { let ce = 0, ceV = 0, roof = 0, roofV = 0; W.scene.traverse((o) => { const u = o.userData || {}; if (u.indoorCeiling) { ce++; if (o.visible) ceV++; } if (/roof|ceil|天花|屋顶/i.test(o.name || '')) { roof++; if (o.visible) roofV++; } }); r.ceil = [ce, ceV, roof, roofV]; } catch {}
    try { const mc = window.__mc ?? window.__multicam; r.mc = mc ? { cams: mc.scene?.cams?.length ?? null } : null; } catch {}
    try { const q = new URLSearchParams(location.search); r.query = [...q.keys()].map((k) => (/^(playback|embed|lite|view|ui|node_contract|auth|theme)$/.test(k) ? `${k}=${q.get(k)}` : k)); r.path = location.pathname.replace(/[0-9a-f-]{36}/g, ':id'); } catch {}
    try { const S = window.__shoot; r.shootOn = S ? { on: !!S.on, view: S.currentView ?? null, aspect: S.aspect ?? null, hasNodePlay: typeof S.nodePlay === 'function' } : null; r.nodePlay = !!window.__nodePlay; r.nodeLite = !!window.__nodeLite; } catch {}
    try { const mon = window.__mcMonitor; r.mon = mon ? Object.keys(mon).slice(0, 20) : null; } catch {}
    try { const D = window.__director; r.director = D ? { keys: Object.keys(D).slice(0, 25), T: D.shoot?.T ?? null, cuts: D.shoot?.cuts?.length ?? null } : null; } catch {}
    r.globals = Object.keys(window).filter((k) => /^__(mc|multi|shoot|director|interior|stage|block|crowd|film)/i.test(k));
    return r; };
  // round 5: the canvas's playback row only shows when the viewer says it has cameras. The viewer says playback.state once at load (cams 0
  // here: the director's film, 5.0 s / 1 cut, comes later and nothing re-sends). Ask again the way the canvas does (playback.query), then
  // what Sway did in his recording: seek to 0.4 s, Free view. Messages to the viewer frame only (postMessage inside the browser).
  const post = (type, payload) => page.evaluate(([ty, pl]) => { const f = [...document.querySelectorAll('iframe')].find((x) => /cinemap\.[^/]+\/p\//.test(x.src)); if (!f) return 'no frame'; const u = new URL(f.src), id = decodeURIComponent(u.pathname.split('/p/')[1] || '').split('/')[0]; f.contentWindow.postMessage({ ns: 'cinemap.node.v1', type: ty, scene_id: id, payload: pl }, u.origin); return 'ok'; }, [type, payload]).catch((e) => String(e).slice(0, 80));
  result.pbPost = [await post('playback.query', {})]; await sleep(3000);
  await sleep(2000); // round 6: no seek / view (images 18 / 19 show no playback bar, so no shoot mode)
  await shot(page, 'pb-seek'); log('PBPOST', JSON.stringify(result.pbPost));
  result.pb0 = await page.evaluate(() => window.__pbMsgs || null).catch(() => null); log('PB0', JSON.stringify(result.pb0).slice(0, 1500));
  result.diag0 = await ed.evaluate(DIAG).catch((e) => ({ err: String(e).slice(0, 100) })); log('DIAG0', JSON.stringify(result.diag0).slice(0, 1500));
  const probe = ed.evaluate(PROBE, PROBE_S).catch((e) => ({ err: `probe: ${String(e?.message || e).slice(0, 160)}`, frames: [], wall0: Date.now() })); // the frame can go away (popup gives up): keep the run's data
  // still at first, then like a person looking around: zoom in / turn, let go, watch (the flicker may come when the view settles)
  const box = await page.evaluate(() => { const f = [...document.querySelectorAll('iframe')].find((x) => /cinemap/.test(x.src)); const r = f?.getBoundingClientRect(); return r ? { x: r.x + r.width / 2, y: r.y + r.height / 2 } : null; });
  const acts = []; const shotsAt = []; const t0 = Date.now(); let nextAct = 8000, k = 0, poseN = 0, loopI = 0; const POSE_AT = 14000, POSE_HOLD = 12500;
  const steps = [];
  while (Date.now() - t0 < PROBE_S * 1000 - 500) {
    if (loopI++ % 4 === 0) { const n = shotsAt.length; await page.screenshot({ path: path.join(OUT, `p${String(n).padStart(3, '0')}.png`) }).catch(() => {}); shotsAt.push(Date.now()); } // every ~1.2 s (results go up as one ciphertext; run #230's 97 MB did not)
    if (box && Date.now() - t0 > nextAct && k < steps.length) {
      const [kind, v] = steps[k++]; acts.push({ t: Date.now(), kind, v }); await page.mouse.move(box.x, box.y);
      if (kind === 'wheel') { for (let j = 0; j < 4; j++) { await page.mouse.wheel(0, v / 4); await sleep(60); } }
      else { await page.mouse.down({ button: 'right' }); for (let j = 1; j <= 8; j++) { await page.mouse.move(box.x + (v * j) / 8, box.y); await sleep(40); } await page.mouse.up({ button: 'right' }); }
      nextAct = Date.now() - t0 + 8000;
    }
    if (k >= steps.length && poseN < 4 && Date.now() - t0 > POSE_AT + poseN * POSE_HOLD) { poseN++; const r = await ed.evaluate(POSE, poseN).catch((e) => ({ err: String(e?.message || e).slice(0, 120) })); log('pose', JSON.stringify(r)); acts.push({ t: Date.now(), kind: 'pose', v: poseN });
      // 4: from view A, a person slowly turning the view with the mouse (right drag, 40 small steps over ~6 s), then letting go
      // round 4: 3 = like a person: the cursor on the corridor for 1.5 s (hover may cut the room open), a screenshot, then a right-drag orbit of
      // ~8 s with the cursor over the corridor (small steps every ~33 ms), a screenshot mid-drag
      if (poseN === 99 && box && r?.roi) { const fr = await page.evaluate(() => { const f = [...document.querySelectorAll('iframe')].find((x) => /cinemap/.test(x.src)); const q = f?.getBoundingClientRect(); return q ? { x: q.x, y: q.y, w: q.width, h: q.height } : null; });
        if (fr) { const hx = fr.x + fr.w * (r.roi[0] + r.roi[2]) / 2, hy = fr.y + fr.h * Math.min(0.85, (r.roi[1] + r.roi[3]) / 2); await page.mouse.move(hx, hy); await sleep(1500); await shot(page, 'hover'); result.hoverDiag = await ed.evaluate(DIAG).catch(() => null);
          await page.mouse.down({ button: 'right' }); for (let j = 1; j <= 240; j++) { await page.mouse.move(hx + 60 * Math.sin(j / 19), hy + 8 * Math.sin(j / 31)); if (j === 100) await ed.evaluate(() => { window.__lp.hiReq = 6; }).catch(() => {}); if (j === 120) await shot(page, 'drag-mid'); await sleep(33); } await page.mouse.up({ button: 'right' }); await shot(page, 'drag-end'); } }
      if (poseN === 4 && box && false) { await sleep(1500); await page.mouse.move(box.x, box.y); await page.mouse.down({ button: 'right' }); for (let j = 1; j <= 40; j++) { await page.mouse.move(box.x + j * 3, box.y + Math.sin(j / 6) * 4); await sleep(150); } await page.mouse.up({ button: 'right' }); acts.push({ t: Date.now(), kind: 'orbit-end', v: 4 }); } }
    if (poseN > 0) await ed.evaluate(() => { window.__nodeIdle?.wake?.(); }).catch(() => {}); // keep drawing with the camera still (Sway's Mac never sleeps: AO never reports settled)
    await sleep(300);
  }
  try { const Pc = await ed.evaluate(() => { const L = window.__lp; const A = { ...(L.cycAll || {}) }; if (L.cyc) A[L.cyc.n] = { d: L.cyc.d, miss: L.cyc.miss }; return A; }); const md = (a) => { const b = [...a].sort((x, y) => x - y); return b.length ? b[Math.floor(b.length / 2)] : null; }, p9 = (a) => { const b = [...a].sort((x, y) => x - y); return b.length ? b[Math.floor(b.length * 0.9)] : null; };
    result.cycSum = Object.fromEntries(Object.entries(Pc).map(([k, v]) => [k, { n: v.d.length, miss: v.miss, mean: md(v.d.map((x) => x[2])), p90: p9(v.d.map((x) => x[2])), n8: md(v.d.map((x) => x[3])), n8p90: p9(v.d.map((x) => x[3])) }])); log('CYC', JSON.stringify(result.cycSum)); } catch (e) { log('CYC err', String(e).slice(0, 100)); }
  result.pb1 = await page.evaluate(() => window.__pbMsgs || null).catch(() => null); log('PB1', JSON.stringify(result.pb1).slice(-1500));
  result.diag1 = await ed.evaluate(DIAG).catch((e) => ({ err: String(e).slice(0, 100) })); log('DIAG1', JSON.stringify(result.diag1).slice(0, 1500));
  const P = await probe; P.acts = acts.map((a) => ({ ...a, t: a.t - P.wall0 }));
  for (const [i, h] of (P.hi || []).entries()) { try { fs.writeFileSync(path.join(OUT, `hi${String(i).padStart(2, '0')}_pose${h.pose}.jpg`), Buffer.from(h.url.split(',')[1], 'base64')); h.url = null; } catch {} }
  fs.writeFileSync(path.join(OUT, 'probe.json'), JSON.stringify({ ...P, shotsAt }, null, 1));
  // summary: matrices used, how often the frame's matrix differs from the one before, brightness jumps and what changed with them
  const F = P.frames || [];
  const jumps = [];
  for (let i = 1; i < F.length; i++) {
    const a = F[i - 1], b = F[i]; const dl = b.lum?.[1] ?? null, camMoved = a.cam.some((x, j) => Math.abs(x - b.cam[j]) > 0.01);
    if (a.m !== b.m || a.size !== b.size || a.mapW !== b.mapW || (dl != null && dl > 2 && !camMoved)) jumps.push({ t: b.t, dLum: dl, camMoved, m: `${a.m}→${b.m}`, size: `${a.size}→${b.size}`, mapW: `${a.mapW}→${b.mapW}`, auto: b.auto, need: b.need, mPre: b.mPre, full: `${a.full}→${b.full}`, skip: `${a.skip}→${b.skip}`, why: b.why, busy: b.busy, d: b.d });
  }
  result.probe = { frames: F.length, other: P.other, gpu: P.gpu, perf: P.perf, matrices: (P.mats || []).length, matrixChanges: F.slice(1).filter((f, i) => f.m !== F[i].m).length, sizeChanges: F.slice(1).filter((f, i) => f.size !== F[i].size || f.mapW !== F[i].mapW).length, stillJumps: jumps.filter((j) => j.dLum != null && j.dLum > 2 && !j.camMoved).length, acts: P.acts, whyEnd: P.whyEnd, sizes: [...new Set(F.map((f) => `${f.size}/${f.mapW}`))], dirs: [...new Set(F.map((f) => f.d.join(',')))].slice(0, 6), autoNeed: [...new Set(F.map((f) => `${f.auto}/${f.need}`))], jumps: jumps.slice(0, 60), err: P.err, bypassEnd: P.bypassEnd, statsEnd: P.statsEnd, loc: P.loc,
    abAlt: F.filter((f, i) => i >= 2 && f.m === F[i - 2].m && f.m !== F[i - 1].m).length,
    stillLumMedian: (() => { const a = F.filter((f, i) => i > 0 && f.lum?.[1] != null && !F[i - 1].cam.some((x, j) => Math.abs(x - f.cam[j]) > 0.01)).map((f) => f.lum[1]).sort((x, y) => x - y); return a.length ? a[a.length >> 1] : null; })(),
    lastBypassSeen: [...new Set(F.map((f) => f.lb ?? '(n/a)'))] };
  blocked.wsDropped = 0; blocked.dcDropped = 0; blocked.wsHosts = {};
  for (const f of page.frames()) { const g = await f.evaluate(() => window.__roGuard || []).catch(() => []); blocked.inPage.push(...g);
    const w = await f.evaluate(() => window.__roWs || null).catch(() => null); if (w) { blocked.wsDropped += w.ws; blocked.dcDropped += w.dc; for (const [h, n] of Object.entries(w.hosts)) blocked.wsHosts[h] = (blocked.wsHosts[h] || 0) + n; } }
  blocked.inPage = blocked.inPage.slice(0, 60); log('BLOCKED WRITES', JSON.stringify({ byHost: blocked.byHost, inPage: blocked.inPage.length, ws: blocked.wsDropped, dc: blocked.dcDropped, wsHosts: blocked.wsHosts, wsRouted: blocked.wsRouted, wsRoutedHosts: blocked.wsRoutedHosts }));
  // per shadow-casting light, per framing (0 = the opening part with the camera moves, 1..3 = interior framings), on frames where the
  // camera did not move: how often its position / intensity / shadow matrix changed from the frame before, and how many frames drew its map
  const LS = {};
  for (let i = 1; i < F.length; i++) { const a = F[i - 1], b = F[i]; if (!a.L || !b.L) continue; const still = !a.cam.some((x, j) => Math.abs(x - b.cam[j]) > 0.001);
    for (const r of b.L) { const q = a.L.find((x) => x[0] === r[0]); if (!q) continue; const key = `${r[0]}@${b.pose}`; const s = (LS[key] ||= { frames: 0, still: 0, pos: 0, maxStep: 0, int: 0, mat: 0, drawn: 0, nf: 0, lhStill: [], n6Still: [] });
      s.frames++; if (r[8] > 0) s.drawn++; if (!still) continue; s.still++;
      const dp = Math.hypot(r[1] - q[1], r[2] - q[2], r[3] - q[3]); if (dp > 1e-4) s.pos++; s.maxStep = Math.max(s.maxStep, +dp.toFixed(4)); if (r[4] !== q[4]) s.int++; if (r[5] !== q[5]) s.mat++; if (r[6] !== q[6] || r[7] !== q[7]) s.nf++; } }
  const med = (a) => { const x = [...a].sort((p, q) => p - q); return x.length ? x[x.length >> 1] : null; };
  const lhPose = {}; for (let i = 1; i < F.length; i++) { const a = F[i - 1], b = F[i]; if (!b.lh) continue; const still = !a.cam.some((x, j) => Math.abs(x - b.cam[j]) > 0.001); if (!still) continue; (lhPose[b.pose] ||= []).push(b.lh); }
  result.lights = { list: P.lights, inv0: P.inv0, invEnd: P.invEnd, perPose: LS, stacks: P.stacks, poses: P.poses, lumStill: Object.fromEntries(Object.entries(lhPose).map(([k, v]) => [k, { n: v.length, medDiff: med(v.map((x) => x[0])), medN6: med(v.map((x) => x[1])), p90N6: (() => { const x = v.map((y) => y[1]).sort((p, q) => p - q); return x[Math.floor(x.length * 0.9)] ?? null; })() }])),
    smCalls: (() => { const c = {}; for (const f of F) for (const x of f.sm || []) c[x] = (c[x] || 0) + 1; return c; })() };
  // per framing: frames where the camera did not move, split by whether the shadow maps were redrawn that frame; and view A vs A again
  const split = {}; for (let i = 1; i < F.length; i++) { const a = F[i - 1], b = F[i]; if (!b.lh || a.cam.some((x, j) => Math.abs(x - b.cam[j]) > 1e-4)) continue; const drew = (b.sm || []).some((x) => /^MS\d+n/.test(x)); const sm = (split[b.pose] ||= { drew: [], kept: [], mChg: 0 }); (drew ? sm.drew : sm.kept).push(b.lh[1]); if (a.m !== b.m) sm.mChg++; }
  const stat = (a) => { const x = [...a].sort((p, q) => p - q); return { n: x.length, med: x[x.length >> 1] ?? null, p90: x[Math.floor(x.length * 0.9)] ?? null, max: x[x.length - 1] ?? null, over50: x.filter((v) => v > 50).length }; };
  result.lights.stillSplit = Object.fromEntries(Object.entries(split).map(([k, v]) => [k, { drew: stat(v.drew), kept: stat(v.kept), sunMatrixChanges: v.mChg }]));
  const S = P.snaps || {}; const cmp = (x, y) => { if (!x || !y) return null; let d = 0, n6 = 0; for (let i = 0; i < x.length; i++) { const e = Math.abs(x[i] - y[i]); d += e; if (e > 6) n6++; } return { mean: +(d / x.length).toFixed(3), n6 }; };
  result.lights.aVsAgain = { a1_end_vs_a3_end: cmp(S.end1, S.end3), a1_vs_b: cmp(S.end1, S.end2) };
  const lastOf = (n) => [...F].reverse().find((f) => f.pose === n); result.lights.aState = [1, 3].map((n) => { const f = lastOf(n); return f ? { pose: n, m: f.m, ext: f.ext, texel: f.texel, cam: f.cam } : null; });
  // CM-1375 round 3: per framing, the sun's shadow draws: caster-set changes near the lamp, window / depth changes; picture change per frame
  const mv = {}; for (let i = 1; i < F.length; i++) { const a = F[i - 1], b = F[i]; const m = (mv[b.pose] ||= { frames: 0, moving: 0, draws: 0, csChg: 0, add: 0, rem: 0, nRange: [1e9, 0], extChg: 0, nfChg: 0, lh: [], lhStill: [], mChg: 0 }); m.frames++;
    const moving = a.cam.some((x, j) => Math.abs(x - b.cam[j]) > 1e-4); if (moving) m.moving++; if (b.lh) (moving ? m.lh : m.lhStill).push(b.lh[0]); if (b.lh && moving && b.lh[2] != null) { (m.d2 ||= []).push(b.lh[2]); (m.n16 ||= []).push(b.lh[3]); } if (a.m !== b.m) m.mChg++;
    if (a.ext[0] !== b.ext[0]) m.extChg++; for (const x of b.sm || []) { if (x[0] === 'o') { m.oCalls = (m.oCalls || 0) + 1; if (/n/.test(x)) m.oDrew = (m.oDrew || 0) + 1; } else if (/n/.test(x)) m.mDrew = (m.mDrew || 0) + 1; } if (a.ext[4] !== b.ext[4] || a.ext[5] !== b.ext[5]) m.nfChg++;
    for (const c of b.cs || []) { m.draws++; if (c[1] || c[2]) m.csChg++; m.add += c[1]; m.rem += c[2]; m.nRange[0] = Math.min(m.nRange[0], c[0]); m.nRange[1] = Math.max(m.nRange[1], c[0]); } }
  result.move = Object.fromEntries(Object.entries(mv).map(([k, v]) => [k, { ...v, lh: stat(v.lh.map((x) => +x.toFixed(2))), lhStill: stat(v.lhStill.map((x) => +x.toFixed(2))), d2: stat((v.d2 || []).map((x) => +x.toFixed(2))), n16: stat(v.n16 || []) }])); result.move.csTog = P.csTog;
  log('MOVE', JSON.stringify(result.move).slice(0, 5000));
  log('SPLIT', JSON.stringify({ stillSplit: result.lights.stillSplit, aVsAgain: result.lights.aVsAgain, aState: result.lights.aState }));
  log('LIGHTS', JSON.stringify({ list: P.lights, perPose: LS, lumStill: result.lights.lumStill, smCalls: result.lights.smCalls, poses: P.poses }).slice(0, 6000));
  log('PROBE', JSON.stringify(result.probe).slice(0, 4000));
  await shot(page, 'popup-end');
} catch (e) { result.error = String(e?.message || e).slice(0, 400); log('ERROR', result.error); }
finally { save(); await ctx?.close().catch(() => {}); process.exit(0); } // always end the job (an open browser kept the last run alive)
