// CM-1025 / Sway 11-30: a director clip's white-box export flickers on the sunlit floor with a strict 3-frame period
// (camera/export.js exportMP4 yields to the main thread after every frame with i % 3 === 0). This exports the same director
// shot several ways in the CineMap editor on the Mac and, for every exported frame (hooked at `new VideoFrame(canvas)`, the
// moment the frame is handed to the encoder), records the canvas' brightness on a 16 x 9 grid and the light state: the
// ambience light stats, the sun's shadow camera and position, the film look's stats, how many main-loop frames ran and which
// renders / shadow-map renders happened since the previous exported frame (with the sun shadow camera each used).
// Variants: a = as is; b = legacy drawView; c0 = never yield (MessageChannel delivered as a microtask during the export);
// c1 = yield every frame (each frame waits for one animation frame); e = film look ground reference off; a2 = as is again.
// White-box export is local rendering only: no generation, no credits. Nothing is saved or delivered (the blob is dropped).
// Public repo: the log prints only numbers and short labels (no ids, no URLs with queries, no names). Raw per-frame data and
// screenshots stay on this Mac (OUT).
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { FE, BFF, OUT, launch, signIn, dismiss, sleep, log, result, save, shot } from './lib.mjs';

const CM = process.env.CM_HOST || 'pr-11305.cinemap.space';
const SPAN = Math.max(1, Math.min(6, Number(process.env.PLAY_SECONDS || 3) || 3)); // seconds of the shot exported per variant
const ONLY = (process.env.MODE && !['frame', 'scan', 'find'].includes(process.env.MODE) ? process.env.MODE : 'a,b,c0,c1,e,f,g,a2').split(',').map((s) => s.trim()).filter(Boolean);
const KEEP = path.join(os.homedir(), '.film-set-e2e', 'export-flicker-scene.txt'); // the chosen world, kept on this Mac only
const scrub = (s) => String(s ?? '').replace(/https?:\/\/\S+/g, '<url>').replace(/[0-9a-f]{8}-[0-9a-f-]{27,}/gi, '<id>').replace(/\b[0-9a-f]{16,}\b/gi, '<hex>').slice(0, 240);

const scrubMsg = (s) => scrub(String(s ?? '').replace(/「[^」]*」/g, '「…」').replace(/"[^"]*"|'[^']*'|“[^”]*”/g, '<q>').replace(/\b(kit|kind):\S+/gi, '$1:<id>').replace(/\b[a-z]{2,6}\d?_\d{3,}\b/gi, '<kit>').replace(/wss?:\/\/\S+/g, '<ws>')).slice(0, 160);
const { ctx, page } = await launch();
const consoleErr = []; page.on('pageerror', (e) => { if (consoleErr.length < 20) consoleErr.push(scrub(e?.message)); });
const dirLines = []; // [director] console lines: the bracket tag and the scrubbed text (no names / kit ids / ws URLs)
page.on('console', (m) => { const tx = m.text(); const tag = /^\s*\[(director|look|export|stage|lab)\]/.exec(tx)?.[1]; if (!tag || dirLines.length >= 60) return; const k = /编排没载上/.test(tx) ? 'A' : /存着的脚本里有这一页认不出的物体编号/.test(tx) ? 'B' : /没有这个构件/.test(tx) ? 'NOKIT' : '-'; dirLines.push(`${m.type()} [${tag}] ${k} ${scrubMsg(tx.replace(/^\s*\[[^\]]*\]\s*/, '')).slice(0, 50)}`); });

/** In-page instrumentation (the editor frame). Installed once; X.on switches the per-frame sampling on. */
function instrument() {
  if (window.__xf) return 'already';
  const W = window.__workshop, R = W.renderer, sun = W.sun, X = (window.__xf = { on: false, frames: [], ev: null, errs: [] });
  const r1 = (v, k = 10) => Math.round(v * k) / k;
  const newEv = () => ({ rafs: 0, mainRenders: 0, otherRenders: 0, exportRenders: 0, smMain: [], smExport: [], smOther: 0, yields: 0 });
  X.ev = newEv(); X.reset = () => { X.ev = newEv(); };
  const sc = () => { const c = sun.shadow.camera; return `${r1(c.left)}|${r1(c.right)}|${r1(c.top)}|${r1(c.bottom)}|${r1(c.near)}|${r1(c.far)}|${r1(sun.position.x)},${r1(sun.position.y)},${r1(sun.position.z)}|${r1(sun.target.position.x)},${r1(sun.target.position.y)},${r1(sun.target.position.z)}`; };
  X.sc = sc;
  // light / interior state at the moment of a render (4.4: interior/index.js pins 145-215 and director look.js windowAim / roomNow)
  const r3 = (v) => Math.round(v * 1000) / 1000, v3 = (v) => (v ? `${r3(v.x)},${r3(v.y)},${r3(v.z)}` : null);
  const _d = { x: 0, y: 0, z: 0 };
  X.snap = () => {
    const hs = []; W.scene.traverse?.((o) => { if (o.isHemisphereLight) hs.push(o); });
    const dx = sun.position.x - sun.target.position.x, dy = sun.position.y - sun.target.position.y, dz = sun.position.z - sun.target.position.z, dl = Math.hypot(dx, dy, dz) || 1;
    _d.x = dx / dl; _d.y = dy / dl; _d.z = dz / dl;
    const A = W.ambience, Ld = A?.light?.dir;
    let tune = null; try { tune = window.__interior?.light?.tuning ?? null; } catch {}
    let probe = null; W.scene.traverse?.((o) => { if (o.isLightProbe && !probe) probe = o; });
    return {
      exp: r3(R.toneMappingExposure), hemiN: hs.length, hemiI: hs.map((h) => r3(h.intensity)).join('|'), hemiC: hs.map((h) => h.color.getHexString()).join('|'),
      sunDir: v3(_d), sunI: r3(sun.intensity), sunC: sun.color.getHexString(), ambDir: v3(Ld), probeI: probe ? r3(probe.intensity) : null,
      mode: (() => { try { return window.__interior?.mode ?? null; } catch { return null; } })(), hemiK: tune?.hemiK ?? null, expK: tune?.expK ?? null,
      mainCam: v3(W.camera.position), tgt: v3(W.controls?.target), smNeeds: !!R.shadowMap?.needsUpdate, smAuto: !!R.shadowMap?.autoUpdate, smSig: sc(),
      fog: W.scene.fog ? `${r3(W.scene.fog.near)}|${r3(W.scene.fog.far)}|${W.scene.fog.color?.getHexString?.()}` : null, bg: W.scene.background?.isColor ? W.scene.background.getHexString() : null,
      ...X.lights(), ...X.inner(),
    };
  };
  // every light (type + index only, no names): visible, intensity, colour, position / target, shadow switches and shadow camera
  const effVis = (o) => { for (let p = o; p; p = p.parent) if (p.visible === false) return false; return true; };
  X.lights = () => {
    const o = {}; let k = 0;
    W.scene.traverse?.((l) => {
      if (!l.isLight || k >= 24) return; const t = l.isDirectionalLight ? 'D' : l.isHemisphereLight ? 'H' : l.isPointLight ? 'P' : l.isSpotLight ? 'S' : l.isLightProbe ? 'Q' : l.isAmbientLight ? 'A' : l.isRectAreaLight ? 'R' : 'X';
      const sh = l.castShadow && l.shadow ? (() => { const c = l.shadow.camera; return `sh${l.shadow.autoUpdate ? 'A' : '-'}${l.shadow.needsUpdate ? 'N' : '-'}${l.shadow.map ? 'M' : '-'}|${c.isOrthographicCamera ? `${r1(c.left)},${r1(c.right)},${r1(c.top)},${r1(c.bottom)}` : r1(c.fov ?? 0)}|${r1(c.near, 100)},${r1(c.far)}|b${r3(l.shadow.bias * 1000)}`; })() : 'nosh';
      const pos = l.isHemisphereLight || l.isLightProbe || l.isAmbientLight ? '' : v3(l.getWorldPosition(new l.position.constructor()));
      const tg = l.target ? v3(l.target.position) : '';
      const ex = l.isLightProbe ? `sh0=${v3(l.sh?.coefficients?.[0])}` : l.isHemisphereLight ? `g${l.groundColor.getHexString()}` : '';
      o[`L${k}`] = `${t}${effVis(l) ? 'v' : 'h'} I${r3(l.intensity)} c${l.color?.getHexString?.() ?? ''} ${pos} t${tg} ${sh} ${ex}`; k++;
    });
    o.Ln = k; return o;
  };
  // interior layer state readable from outside (window.__interior: mode, view owned, pins count, tuning, mood, night) + director look main / day
  X.inner = () => {
    const o = {}; try { const I = window.__interior; o.iMode = I?.mode ?? null; o.iOwned = !!I?.view?.owned; o.iPins = I?.view?.pins?.length ?? null; o.iCluster = !!I?.M?.cluster; const tu = I?.light?.tuning; o.iTune = tu ? `${tu.hemiK}|${tu.expK}` : null; o.iMood = I?.light?.mood ?? null; o.iNight = I?.light?.night ?? null; } catch (e) { o.iErr = String(e?.message).slice(0, 40); }
    try { const s = window.__director?.filmLook?.stats?.(); o.lkMain = s?.main ?? null; const d = s?.day; if (d) o.lkDay = `open${d.open}|key${d.key}|aim${d.aim}|aimed${d.aimed}|up${(d.up ?? []).join(',')}|dn${(d.dn ?? []).join(',')}|glow${d.glow}|lamps${d.lamps}`; o.lkLight = s?.light ?? null; } catch {}
    try { const A = W.ambience; o.aAim = typeof A?.aim === 'function' ? 'fn' : String(A?.aim ?? null); o.aFilm = A?.film ? (A.film.draw ? 'draw' : 'on') : 'off'; } catch {}
    return o;
  };
  // count calls of the ambience aim (whatever function is installed there) per exported frame without wrapping it (look.js compares A.aim === aimFn)
  // main loop frames: every rAF callback batch
  const raf = window.requestAnimationFrame.bind(window); let lastT = -1;
  window.requestAnimationFrame = (cb) => raf((t) => { if (X.on && t !== lastT) { lastT = t; X.ev.rafs++; } return cb(t); });
  // renders by camera: the main camera (editor main loop), an export camera (inside the export: a PerspectiveCamera that is not W.camera)
  const render0 = R.render.bind(R);
  let curCam = null;
  R.render = function (scene, cam, ...rest) {
    if (X.on && scene === W.scene) { if (cam === W.camera) X.ev.mainRenders++; else if (cam?.isPerspectiveCamera) X.ev.exportRenders++; else X.ev.otherRenders++; }
    if (X.on && scene === W.scene) { try { const st = X.snap(); if (cam === W.camera) { X.ev.rm = st; } else if (cam?.isPerspectiveCamera) { X.ev.rxN = (X.ev.rxN || 0) + 1; if (!X.ev.rx0) X.ev.rx0 = st; X.ev.rx = st; } } catch (e) { if (X.errs.length < 5) X.errs.push('snap ' + String(e?.message).slice(0, 60)); } }
    const prev = curCam; curCam = scene === W.scene ? cam : prev;
    const isEx = X.on && scene === W.scene && cam !== W.camera && cam?.isPerspectiveCamera;
    if (isEx) { const a = W.camera.getWorldPosition(new cam.position.constructor()), b = cam.getWorldPosition(new cam.position.constructor()); X.ev.camGap = Math.max(X.ev.camGap ?? 0, r3(a.distanceTo(b))); }
    let gwp = null;
    if (isEx && X.gCam) { gwp = W.camera.getWorldPosition; W.camera.getWorldPosition = (t) => cam.getWorldPosition(t); X.ev.gHits = (X.ev.gHits ?? 0) + 1; }
    try { return render0(scene, cam, ...rest); } finally { curCam = prev; if (gwp) W.camera.getWorldPosition = gwp; }
  };
  // shadow map renders: which ones really redraw the map (autoUpdate or needsUpdate at entry), with the sun shadow camera used
  const SM = R.shadowMap;
  if (SM && typeof SM.render === 'function') {
    const sm0 = SM.render.bind(SM);
    SM.render = function (lights, scene, cam, ...rest) {
      if (X.on && scene === W.scene && (SM.autoUpdate || SM.needsUpdate) && SM.enabled !== false && (lights?.length ?? 1)) {
        const s = sc(); if (cam === W.camera) X.ev.smMain.push(s); else if (cam?.isPerspectiveCamera) X.ev.smExport.push(s); else X.ev.smOther++;
      }
      return sm0(lights, scene, cam, ...rest);
    };
    X.smHooked = true;
  } else X.smHooked = false;
  // interior view.pins (run only in main-camera renders): wrap each, record what it changed; X.freezePins skips them while an export runs (variant f)
  X.pinsHooked = 0;
  X.hookPins = () => {
    const P = window.__interior?.view?.pins; if (!Array.isArray(P)) return 0;
    for (let k = 0; k < P.length; k++) {
      const f = P[k]; if (f.__xf) continue;
      const w = function (...a) {
        if (X.on && X.freezePins) { X.ev.pinSkip = (X.ev.pinSkip ?? 0) + 1; return undefined; }
        if (!X.on) return f.apply(this, a);
        const h = W.scene.children.find((c) => c.isHemisphereLight), b = { e: R.toneMappingExposure, h: h?.intensity, si: sun.intensity, sp: sun.position.clone(), bg: W.scene.background?.isColor ? W.scene.background.getHex() : null, fg: W.scene.fog?.color?.getHex?.() };
        try { return f.apply(this, a); } finally {
          X.ev.pins = (X.ev.pins ?? 0) + 1;
          const d = []; if (R.toneMappingExposure !== b.e) d.push(`exp${r3(b.e)}>${r3(R.toneMappingExposure)}`); if (h && h.intensity !== b.h) d.push(`hemi${r3(b.h)}>${r3(h.intensity)}`); if (sun.intensity !== b.si) d.push(`sunI${r3(b.si)}>${r3(sun.intensity)}`);
          if (sun.position.distanceTo(b.sp) > 1e-3) d.push(`sunMv${r3(sun.position.distanceTo(b.sp))}`); if (W.scene.background?.isColor && W.scene.background.getHex() !== b.bg) d.push('bg'); if (W.scene.fog?.color && W.scene.fog.color.getHex() !== b.fg) d.push('fog');
          if (d.length) X.ev[`pin${k}`] = d.join(' ');
        }
      };
      w.__xf = true; P[k] = w; X.pinsHooked++;
    }
    return X.pinsHooked;
  };
  try { X.hookPins(); } catch (e) { X.errs.push('pins ' + String(e?.message).slice(0, 60)); }
  // per exported frame: the canvas handed to the encoder
  const g = Object.assign(document.createElement('canvas'), { width: 64, height: 36 }).getContext('2d', { willReadFrequently: true });
  const lookStats = () => { try { const s = window.__director?.filmLook?.stats?.(); if (!s) return null; const o = {}; for (const [k, v] of Object.entries(s)) { if (typeof v === 'number' && Number.isFinite(v)) o[k] = r1(v, 1000); else if (typeof v === 'boolean') o[k] = v; else if (typeof v === 'string' && v.length < 40) o[k] = v; } return o; } catch (e) { return { err: String(e?.message).slice(0, 60) }; } };
  const ambStats = () => { try { const s = W.ambience?.stats?.()?.light; if (!s) return null; return { hour: s.hour, sunEl: s.sunEl, half: s.half_m, texel: s.texel_cm, upd: s.shadowUpdates, fit: s.fit, aimed: s.aimed, type: s.type, map: s.map }; } catch (e) { return { err: String(e?.message).slice(0, 60) }; } };
  X.sample = (canvas) => {
    const f = { i: X.frames.length };
    try { g.drawImage(canvas, 0, 0, 64, 36); const d = g.getImageData(0, 0, 64, 36).data; const grid = new Array(144).fill(0); for (let y = 0; y < 36; y++) for (let x = 0; x < 64; x++) { const k = (y * 64 + x) * 4, l = 0.2126 * d[k] + 0.7152 * d[k + 1] + 0.0722 * d[k + 2]; grid[((y / 4) | 0) * 16 + ((x / 4) | 0)] += l / 16; } f.grid = grid.map((v) => r1(v)); } catch (e) { f.gridErr = String(e?.message).slice(0, 60); }
    f.sc = sc(); f.amb = ambStats(); f.look = lookStats();
    f.exp = r1(R.toneMappingExposure, 1000); f.smAuto = !!SM?.autoUpdate; f.smNeeds = !!SM?.needsUpdate;
    f.sunI = r1(sun.intensity, 1000); f.fog = W.scene.fog ? `${r1(W.scene.fog.near)}|${r1(W.scene.fog.far)}` : null;
    try { f.interior = window.__interior?.mode ?? null; } catch { f.interior = null; }
    f.film = !!W.ambience?.film; f.aimFn = typeof W.ambience?.aim === 'function';
    try { f.fin = { ...X.lights(), ...X.inner() }; } catch {}
    f.rx = X.ev.rx ?? null; f.rx0 = X.ev.rx0 ?? null; f.rm = X.ev.rm ?? null; f.rxN = X.ev.rxN ?? 0;
    f.ev = { ...X.ev, rx: undefined, rx0: undefined, rm: undefined, pins: X.ev.pins ?? 0, pinSkip: X.ev.pinSkip ?? 0, camGap: X.ev.camGap ?? null, gHits: X.ev.gHits ?? 0, pin0: X.ev.pin0 ?? '', pin1: X.ev.pin1 ?? '', pin2: X.ev.pin2 ?? '', smMain: X.ev.smMain.length, smExport: X.ev.smExport.length, smExportSigs: [...new Set(X.ev.smExport)], smMainSigs: [...new Set(X.ev.smMain)] };
    X.ev = newEv();
    X.frames.push(f);
  };
  const VF = window.VideoFrame;
  window.VideoFrame = class extends VF { constructor(src, init) { if (X.on && src === R.domElement) { try { X.sample(src); } catch (e) { if (X.errs.length < 5) X.errs.push(String(e?.message).slice(0, 80)); } } super(src, init); } };
  // variant switches
  const MC = window.MessageChannel;
  // c0: a bare postMessage(0) on a fresh channel whose port1 listens (camera/export.js yieldNow) is delivered as a microtask during the
  // export; every other message (the director sandbox's ports, transfers) goes through the real channel
  class MicroChannel { constructor() { const c = new MC(), p1 = c.port1, post = c.port2.postMessage.bind(c.port2); c.port2.postMessage = (m, ...rest) => { if (X.on && m === 0 && !rest.length && typeof p1.onmessage === 'function') { if (X.ev) X.ev.yields++; const h = p1.onmessage; queueMicrotask(() => h.call(p1, { data: 0 })); return undefined; } return post(m, ...rest); }; return c; } }
  const VE = window.VideoEncoder?.prototype, qd = VE && Object.getOwnPropertyDescriptor(VE, 'encodeQueueSize'), enc0 = VE?.encode;
  X.setVariant = (v) => {
    globalThis.__labLegacy = v === 'b' || v === 'nb' ? { drawView: true } : undefined;
    try { X.hookPins(); } catch {}
    X.freezePins = v === 'f' || v === 'nf'; X.gCam = v === 'g';
    // n*: the director's film look off for this export (exportMP4's own single draw per frame, no look.draw / day table); restored after
    X.lk ??= window.__director?.filmLook ?? null;
    if (X.lk) { if (/^n/.test(v)) { if (!('__xfL' in X)) { X.__xfL = X.lk.look; X.lk.set(null); } } else if ('__xfL' in X) { X.lk.set(X.__xfL); delete X.__xfL; } }
    window.MessageChannel = v === 'c0' ? MicroChannel : MC;
    if (VE && qd && enc0) {
      if (v === 'c1') {
        Object.defineProperty(VE, 'encodeQueueSize', { configurable: true, get() { return this.__xfHold ? 99 : qd.get.call(this); } });
        VE.encode = function (...a) { const r = enc0.apply(this, a); if (X.on) { this.__xfHold = true; X.ev.yields++; raf(() => setTimeout(() => { this.__xfHold = false; this.dispatchEvent(new Event('dequeue')); }, 0)); } return r; };
      } else { Object.defineProperty(VE, 'encodeQueueSize', qd); VE.encode = enc0; }
    }
    const fl = window.__director?.filmLook?.look ?? null;
    if (fl) { if (v === 'e') { if (!('__xfRef' in X)) X.__xfRef = fl.ref; fl.ref = null; } else if ('__xfRef' in X) { fl.ref = X.__xfRef; delete X.__xfRef; } }
    return { freeze: !!X.freezePins, gCam: !!X.gCam, pinsHooked: X.pinsHooked, legacy: !!globalThis.__labLegacy, mc: window.MessageChannel === MC ? 'native' : 'micro', enc: VE?.encode === enc0 ? 'native' : 'hold', ref: fl ? (fl.ref ? 'on' : 'off') : 'nolook', look: X.lk?.look ? 'on' : 'off' };
  };
  return { smHooked: X.smHooked, pinsHooked: X.pinsHooked, vf: typeof VF, webgpu: !!R.isWebGPURenderer, ve: !!VE };
}

/** In-page: this page's agent id table ('o20' -> object) answers nothing (window.__agent.ctx.objById), so the director's load of a saved script
 *  resolves every 'oNN' literal by the object's name (camera/director/pair.js loadPair fallback). Returns what it changed. */
function idsByName() {
  const none = () => null; const out = [];
  // the director asks the parent page's table first (window.parent.__agent), then this page's: blank both
  for (const [tag, win] of [['parent', window.parent !== window ? window.parent : null], ['self', window]]) {
    if (!win) continue;
    try { const A = win.__agent; if (A?.ctx) { if (!('__xfObjById' in A.ctx)) A.ctx.__xfObjById = A.ctx.objById; A.ctx.objById = none; out.push(`${tag}:ctx`); } else if (A) { A.ctx = { objById: none }; out.push(`${tag}:ctx-new`); } else if (tag === 'self') { win.__agent = { ctx: { objById: none } }; out.push(`${tag}:stub`); } } catch { out.push(`${tag}:err`); }
  }
  return out;
}

/** Period-3 strength of a series: residual after a centred 3-tap mean, its mean per i % 3 (amplitude) vs the rest. */
function period3(xs) {
  const r = [], ph = [[], [], []];
  for (let i = 4; i < xs.length - 1; i++) { const v = xs[i] - (xs[i - 1] + xs[i] + xs[i + 1]) / 3; r.push([i, v]); ph[i % 3].push(v); }
  const m = ph.map((a) => (a.length ? a.reduce((s, x) => s + x, 0) / a.length : 0));
  let ss = 0, n = 0; for (const [i, v] of r) { ss += (v - m[i % 3]) ** 2; n++; }
  const noise = Math.sqrt(ss / Math.max(1, n)), amp = Math.max(...m) - Math.min(...m);
  return { amp: +amp.toFixed(2), noise: +noise.toFixed(2), ratio: +(amp / Math.max(noise, 0.05)).toFixed(1) };
}
const phaseMeans = (xs) => { const ph = [[], [], []]; xs.forEach((v, i) => { if (i >= 3) ph[i % 3].push(v); }); return ph.map((a) => +(a.reduce((s, x) => s + x, 0) / Math.max(1, a.length)).toFixed(1)); };
/** A stat key "cycles" when its value at frame i equals i-3 but not i-1 for most frames. */
function cycles(frames, get) {
  let same3 = 0, diff1 = 0, n = 0;
  for (let i = 4; i < frames.length; i++) { const a = JSON.stringify(get(frames[i])), b = JSON.stringify(get(frames[i - 3])), c = JSON.stringify(get(frames[i - 1])); n++; if (a === b) same3++; if (a !== c) diff1++; }
  return { same3: n ? +(same3 / n).toFixed(2) : null, changes: n ? +(diff1 / n).toFixed(2) : null };
}
function flatStats(f) {
  const o = {};
  const put = (pre, obj) => { if (!obj) return; for (const [k, v] of Object.entries(obj)) if (typeof v === 'number' || typeof v === 'boolean' || typeof v === 'string') o[`${pre}${k}`] = v; };
  put('amb.', f.amb); put('look.', f.look);
  o.sc = f.sc; o.exp = f.exp; o.sunI = f.sunI; o.fog = f.fog; o.interior = f.interior; o.smAuto = f.smAuto; o.smNeeds = f.smNeeds;
  o['ev.rafs'] = f.ev.rafs; o['ev.mainRenders'] = f.ev.mainRenders; o['ev.exportRenders'] = f.ev.exportRenders; o['ev.smMain'] = f.ev.smMain; o['ev.smExport'] = f.ev.smExport; o['ev.yields'] = f.ev.yields;
  o['ev.smExportSigN'] = f.ev.smExportSigs.length; o['ev.smExportSig0'] = f.ev.smExportSigs[0] ?? null; o['ev.smMainSig0'] = f.ev.smMainSigs[0] ?? null;
  for (const [pre, obj] of [['rx.', f.rx], ['rx0.', f.rx0], ['rm.', f.rm], ['fin.', f.fin]]) put(pre, obj);
  for (const k of ['pins', 'pinSkip', 'camGap', 'gHits', 'pin0', 'pin1', 'pin2']) o[`ev.${k}`] = f.ev[k] ?? null;
  o.rxN = f.rxN;
  o['ev.exportSigVsFinal'] = f.ev.smExportSigs.length ? f.ev.smExportSigs.every((s) => s === f.sc) : null;
  return o;
}
/** Numbers-only summary of one variant. Signatures (shadow camera bounds) are reported as indexes into the variant's own list. */
function summarise(frames, cells) {
  const out = { frames: frames.length };
  if (!frames.length) return out;
  const whole = frames.map((f) => (f.grid ? f.grid.reduce((s, x) => s + x, 0) / 144 : 0));
  const reg = frames.map((f) => (f.grid ? cells.reduce((s, k) => s + f.grid[k], 0) / Math.max(1, cells.length) : 0));
  out.whole = { phase: phaseMeans(whole), ...period3(whole) };
  out.region = { cells: cells.length, phase: phaseMeans(reg), ...period3(reg) };
  // stats that change with period 3
  const keys = Object.keys(flatStats(frames[0]));
  const cyc = {}, consts = {};
  for (const k of keys) {
    const vals = frames.map((f) => flatStats(f)[k] ?? null);
    const uniq = [...new Set(vals.map((v) => JSON.stringify(v)))];
    if (uniq.length === 1) { if (!/Sig|sc$|mainCam|tgt/.test(k)) consts[k] = vals[0]; continue; }
    const c = cycles(frames, (f) => flatStats(f)[k] ?? null);
    const ph = [[], [], []]; vals.forEach((v, i) => { if (i >= 3) ph[i % 3].push(v); });
    const byPhase = ph.map((a) => { const u = [...new Set(a.map((v) => JSON.stringify(v)))]; return u.length <= 2 ? u.map((s) => (/Sig|^sc$|mainCam|tgt/.test(k) ? `#${uniq.indexOf(s)}` : JSON.parse(s))) : `${u.length} values`; });
    const num = vals.every((v) => typeof v === 'number');
    cyc[k] = { distinct: uniq.length, ...c, byPhase, ...(num ? { p3: period3(vals) } : {}) };
  }
  out.stats = cyc; out.constant = consts;
  out.cyc3 = Object.fromEntries(Object.entries(cyc).filter(([, c]) => c.same3 >= 0.7 && c.changes >= 0.3).map(([k, c]) => [k, { same3: c.same3, changes: c.changes, byPhase: c.byPhase, ...(c.p3 ? { p3: c.p3 } : {}) }]));
  // per-phase averages of the event counters
  for (const k of ['rafs', 'mainRenders', 'exportRenders', 'smMain', 'smExport', 'yields']) out[`ev_${k}`] = phaseMeans(frames.map((f) => f.ev[k]));
  out.first12 = frames.slice(0, 12).map((f, i) => ({ i, lum: +(reg[i]).toFixed(1), raf: f.ev.rafs, main: f.ev.mainRenders, smM: f.ev.smMain, smE: f.ev.smExport, sigE: f.ev.smExportSigs.length, rxN: f.rxN, exp: f.rx?.exp, hemi: f.rx?.hemiI, sunI: f.rx?.sunI, sun: f.rx?.sunDir, amb: f.rx?.ambDir, mExp: f.rm?.exp, mHemi: f.rm?.hemiI, mSun: f.rm?.sunDir, mode: f.rx?.mode, pins: f.ev.pins, pinD: [f.ev.pin0, f.ev.pin1, f.ev.pin2].filter(Boolean).join(';') || undefined, gap: f.ev.camGap, iMode: f.rx?.iMode, lkMain: f.rx?.lkMain, day: f.rx?.lkDay, mDay: f.rm?.lkDay }));
  return out;
}

async function editorFrame(timeoutMs) {
  const until = Date.now() + timeoutMs;
  while (Date.now() < until) {
    for (const f of page.frames()) { const ok = await f.evaluate(() => !!(window.__director && window.__workshop?.renderer)).catch(() => false); if (ok) return f; }
    await sleep(2000);
  }
  return null;
}

let findF = null, findFilm = null, findFilms = [];
try {
  if (process.env.CM_SHARE) { await page.goto(`https://${CM}/?_vercel_share=${process.env.CM_SHARE}`, { waitUntil: 'domcontentloaded', timeout: 60000 }).catch(() => {}); await sleep(3000); }
  await page.goto(`https://${CM}/`, { waitUntil: 'domcontentloaded', timeout: 120000 }).catch(() => {});
  await sleep(4000);
  const list = async () => page.evaluate(async () => { try { const r = await fetch('/api/scenes?limit=40', { credentials: 'include' }); const j = await r.json().catch(() => null); return { status: r.status, rows: (j?.data ?? []).map((x) => ({ id: x.id, at: x.updated_at, src: !!(x.tapnow_source || x.source || x.tapnow) })) }; } catch (e) { return { status: -1, err: String(e?.message).slice(0, 80), rows: [] }; } });
  let L = await list();
  result.scenesList = { status: L.status, count: L.rows.length };
  log('cinemap scenes list', L.status, L.rows.length);
  if (L.status === 401) {
    // Not signed in on CineMap at the top level: sign in on TapNow, open the newest canvas this Mac cloned (its film set viewers sign CineMap in), then ask again.
    log('not signed in on CineMap; trying through a TapNow canvas');
    await signIn(page).catch((e) => log('tapnow sign-in', scrub(e?.message)));
    const root = path.dirname(OUT);
    const found = fs.readdirSync(root).map((d) => path.join(root, d, 'cloned-canvas.txt')).filter((f) => fs.existsSync(f)).sort((a, b) => fs.statSync(b).mtimeMs - fs.statSync(a).mtimeMs)[0];
    if (found) {
      const canvas = fs.readFileSync(found, 'utf8').trim().split(/\s+/)[0];
      await page.goto(`https://${FE}/p/${canvas}?t=c&bff_env=${BFF}`, { waitUntil: 'domcontentloaded', timeout: 120000 }).catch(() => {});
      await sleep(40000); await dismiss(page);
      await page.goto(`https://${CM}/`, { waitUntil: 'domcontentloaded', timeout: 120000 }).catch(() => {}); await sleep(4000);
      L = await list(); result.scenesListAfterCanvas = { status: L.status, count: L.rows.length }; log('cinemap scenes list after canvas', L.status, L.rows.length);
    }
  }
  if (L.status !== 200 || !L.rows.length) throw new Error(`no CineMap world list (status ${L.status})`);

  // Candidates: the world kept from an earlier run first, then the newest worlds.
  if (process.env.MODE === 'scan' || process.env.MODE === 'find') {
    // scan: every listed world; find: every world of the account (up to 500) whose saved file has a director shoot ("shoots" with an entry), read
    // from the scenes API first, then only those opened. Every director shoot (up to 4): a 2 s export as is, the strongest period-3 cell of the 16 x 9 grid.
    result.scan = [];
    var pick = null;
    let rows = L.rows;
    if (process.env.MODE === 'find') {
      const f = await page.evaluate(async () => {
        const r = await fetch('/api/scenes?limit=500', { credentials: 'include' }); const j = await r.json(); const all = j?.data ?? []; const hits = [];
        for (let i = 0; i < all.length; i += 6) await Promise.all(all.slice(i, i + 6).map(async (x, d) => { try { const t = await (await fetch(`/api/scenes?id=${x.id}`, { credentials: 'include' })).text(); const shoots = /"shoots"\s*:\s*\{\s*"[^"]+"\s*:/.test(t) || /"shoots"\s*:\s*\[\s*\{/.test(t); if (shoots) hits.push({ i: i + d, id: x.id, windows: (t.match(/"type"\s*:\s*"window"/g) || []).length, rooms: (t.match(/"apertures"/g) || []).length, kb: Math.round(t.length / 1024) }); } catch {} }));
        hits.sort((a, b) => a.i - b.i); return { total: all.length, hits };
      });
      result.find = { total: f.total, hits: f.hits.map(({ id, ...h }) => h) }; log('find', JSON.stringify(result.find));
      rows = f.hits.sort((a, b) => b.windows - a.windows || b.rooms - a.rooms).slice(0, 8).map((h) => ({ id: h.id, k: h.i, windows: h.windows }));
    }
    for (const [k0, row] of rows.entries()) { const k = row.k ?? k0;
      await page.goto(`https://${CM}/p/${row.id}`, { waitUntil: 'domcontentloaded', timeout: 120000 }).catch(() => {});
      const Fs = await editorFrame(60000); if (!Fs) { result.scan.push({ k, editor: false }); continue; }
      let fl = [];
      for (let i = 0; i < 15; i++) { fl = await Fs.evaluate(() => { try { return (window.__director.films?.() ?? []).map((x) => ({ scene: x.scene, shoot: x.shoot, T: +x.T || 0 })); } catch { return []; } }).catch(() => []); if (fl.length) break; await sleep(2000); }
      if (!fl.length) { result.scan.push({ k, films: 0 }); log('scan', k, 'films 0'); continue; }
      await Fs.evaluate(async () => { try { await window.__workshop.kitsSettled?.(30000); } catch {} }).catch(() => {});
      await sleep(4000);
      const inst = await Fs.evaluate(instrument).catch((e) => String(e?.message).slice(0, 60));
      for (const [j, x] of fl.slice(0, 4).entries()) {
        const exp1 = () => Fs.evaluate(async ({ x, t1 }) => { const X = window.__xf; X.frames = []; X.on = true; X.reset(); try { await window.__director.exportShoot({ scene: x.scene, shoot: x.shoot, t0: 0, t1 }); return { ok: true }; } catch (e) { return { ok: false, code: e?.code ?? 'err', msg: String(e?.message ?? '').slice(0, 300) }; } finally { X.on = false; } }, { x, t1: Math.min(x.T, 2) }).catch(() => ({ ok: false, code: 'eval' }));
        let r = await exp1(), byName = false;
        // 4.4 copies: an old saved script (no ids) whose 'oNN' literals this page's id table maps to other objects, so the name fallback
        // (pair.js loadPair) collides with an object another S.prop already took ("已经登记成"). White-box only: make this page's id table
        // answer nothing for the load, so every literal goes through the by-name fallback, and try once more.
        if (!r.ok && r.code === 'LOAD_FAILED' && /已经登记成/.test(r.msg ?? '')) { const ib = await Fs.evaluate(idsByName).catch(() => ['eval']); byName = true; dirLines.push(`-- retry with ids by name ${(ib ?? []).join(',')} --`); r = await exp1(); }
        const frames = r.ok ? await Fs.evaluate(() => window.__xf.frames).catch(() => []) : [];
        let best = null;
        if (frames.length > 12) { const sc = [...Array(144).keys()].map((c) => ({ c, ...period3(frames.map((f) => f.grid?.[c] ?? 0)) })).sort((a, b) => b.amp - a.amp); best = { cells3: sc.filter((q) => q.amp >= 3 && q.ratio >= 3).length, top: sc.slice(0, 3).map((q) => [q.c, q.amp, q.ratio]) }; fs.writeFileSync(path.join(OUT, `scan-${k}-${j}.json`), JSON.stringify(frames)); }
        const e = { k, j, T: +x.T.toFixed(1), byName, ok: r.ok, code: r.code ?? null, msg: r.msg ? scrubMsg(r.msg).slice(0, 100) : undefined, dir: dirLines.splice(0).slice(-8), frames: frames.length, interior: frames[0]?.interior ?? null, iMode: frames[1]?.rx?.iMode ?? null, iCluster: frames[1]?.rx?.iCluster ?? null, pins: frames.reduce((n, f) => n + (f.ev?.pins ?? 0), 0), lkMain: frames[1]?.rx?.lkMain ?? null, day: frames[1]?.rx?.lkDay ?? null, gap: frames[1]?.ev?.camGap ?? null, ph: best ? (() => { const c = best.top[0][0]; const xs = frames.map((f) => f.grid?.[c] ?? 0); return phaseMeans(xs); })() : null, sunEl: frames[0]?.amb?.sunEl ?? null, hour: frames[0]?.amb?.hour ?? null, ...(best ?? {}) };
        result.scan.push(e); log('scan', JSON.stringify(e));
        if (best?.cells3 >= 3) await shot(page, `scan-${k}-${j}`);
        if (process.env.MODE === 'find' && r.ok && frames.length > 12 && (!pick || (best?.cells3 ?? 0) > (pick.cells3 ?? 0))) pick = { id: row.id, k, j, x, cells3: best?.cells3 ?? 0, windows: row.windows ?? null, byName };
      }
      void inst;
      if (pick?.cells3 >= 3) break; // period 3 reproduced: measure this one
    }
    if (process.env.MODE !== 'find' || !pick) throw Object.assign(new Error(pick ? 'scan done' : 'find: no director shoot exported'), { done: process.env.MODE !== 'find' });
    result.pick = { k: pick.k, j: pick.j, cells3: pick.cells3, windows: pick.windows, byName: pick.byName }; log('pick', JSON.stringify(result.pick));
    fs.writeFileSync(KEEP, pick.id + '\n');
    await page.goto(`https://${CM}/p/${pick.id}`, { waitUntil: 'domcontentloaded', timeout: 120000 }).catch(() => {});
    findF = await editorFrame(90000); if (!findF) throw new Error('find: picked world did not reopen');
    if (pick.byName) await findF.evaluate(idsByName).catch(() => null);
    for (let i = 0; i < 10; i++) { const fl = await findF.evaluate(() => { try { return (window.__director.films?.() ?? []).map((x) => ({ scene: x.scene, shoot: x.shoot, T: +x.T || 0, cuts: x.cuts?.length ?? 0 })); } catch { return []; } }).catch(() => []); findFilm = fl.find((y) => y.scene === pick.x.scene && y.shoot === pick.x.shoot) ?? null; if (findFilm) { findFilms = fl; break; } await sleep(2000); }
    if (!findFilm) throw new Error('find: picked shoot not listed after reopening');
    await findF.evaluate(async () => { try { await window.__workshop.kitsSettled?.(30000); } catch {} }).catch(() => {});
    await sleep(5000);
  }
  let F = null, films = [], chosen = null, film = null; result.tried = [];
  if (findF) { F = findF; film = findFilm; films = findFilms; chosen = 'find'; }
  else {
  let kept = null; try { kept = fs.readFileSync(KEEP, 'utf8').trim() || null; } catch {}
  const ids = [...new Set([...(kept && L.rows.some((r) => r.id === kept) ? [kept] : []), ...L.rows.map((r) => r.id)])].slice(0, 20);
  for (const [k, id] of ids.entries()) {
    await page.goto(`https://${CM}/p/${id}`, { waitUntil: 'domcontentloaded', timeout: 120000 }).catch(() => {});
    F = await editorFrame(90000);
    if (!F) { result.tried.push({ k, editor: false }); log('candidate', k, 'no editor'); continue; }
    let fl = [];
    for (let i = 0; i < 10; i++) { fl = await F.evaluate(() => { try { return (window.__director.films?.() ?? []).map((x) => ({ scene: x.scene, shoot: x.shoot, T: +x.T || 0, current: !!x.current, cuts: x.cuts?.length ?? 0 })); } catch { return []; } }).catch(() => []); if (fl.length) break; await sleep(2000); }
    result.tried.push({ k, editor: true, films: fl.length, T: fl.map((x) => +x.T.toFixed(1)) });
    log('candidate', k, 'films', fl.length, JSON.stringify(fl.map((x) => +x.T.toFixed(1))));
    const ok = fl.filter((x) => x.T >= 1.5).sort((a, b) => Number(b.current) - Number(a.current));
    if (!ok.length) continue;
    // a short test export (6 frames) per shoot: the first one that really loads and draws is the one measured
    await F.evaluate(async () => { try { await window.__workshop.kitsSettled?.(30000); } catch {} }).catch(() => {});
    await sleep(5000);
    for (const [j, x] of ok.entries()) {
      const t = await F.evaluate(async (x) => { try { const o = await window.__director.exportShoot({ scene: x.scene, shoot: x.shoot, t0: 0, t1: 0.25 }); return { ok: true, frames: o?.frames ?? null }; } catch (e) { return { ok: false, code: e?.code ?? null }; } }, x).catch((e) => ({ ok: false, code: 'eval' }));
      log('candidate', k, 'shoot', j, JSON.stringify(t));
      result.tried.at(-1)[`test${j}`] = t.ok ? 'ok' : t.code;
      if (t.ok) { films = ok; film = x; chosen = id; break; }
    }
    if (chosen) break;
  }
  if (!chosen) throw new Error('no world with a director shoot that exports among the newest worlds');
  fs.writeFileSync(KEEP, chosen + '\n');
  }
  result.shot = { T: +film.T.toFixed(2), t0: 0, t1: Math.min(film.T, SPAN), cuts: film.cuts, filmsInWorld: films.length };
  await sleep(3000); await dismiss(page);
  result.inst = await F.evaluate(instrument); log('instrument', JSON.stringify(result.inst));
  result.env = await F.evaluate(() => ({ dpr: devicePixelRatio, w: innerWidth, h: innerHeight, renderer: window.__workshop.renderer.isWebGPURenderer ? 'webgpu' : 'webgl', director: window.__director.mode, split: window.__director.split }));
  log('env', JSON.stringify(result.env), 'shot', JSON.stringify(result.shot));
  await shot(page, 'editor');

  const runs = {}; let cells = null;
  for (const vv of ONLY) {
    // 'a@6-12' = variant a over shot seconds 6..12 (default: 0..SPAN)
    const [v, rg] = vv.split('@'); const [ra, rb] = (rg ?? '').split('-').map(Number);
    const t0 = Number.isFinite(ra) ? Math.max(0, Math.min(film.T, ra)) : 0, t1 = Number.isFinite(rb) ? Math.max(t0 + 0.5, Math.min(film.T, rb)) : Math.min(film.T, SPAN);
    const sw = await F.evaluate((v) => window.__xf.setVariant(v), v);
    const r = await F.evaluate(async ({ film, t0, t1 }) => {
      const X = window.__xf; X.frames = []; X.ev = null; X.on = true; X.reset();
      const ts = performance.now();
      try {
        const out = await window.__director.exportShoot({ scene: film.scene, shoot: film.shoot, t0, t1 });
        return { ok: true, ms: Math.round(performance.now() - ts), frames: out?.frames ?? null, w: out?.width ?? null, h: out?.height ?? null, look: !!window.__director.filmLook };
      } catch (e) { return { ok: false, err: String(e?.message ?? e).slice(0, 160), code: e?.code ?? null }; }
      finally { X.on = false; }
    }, { film, t0, t1 });
    const frames = await F.evaluate(() => window.__xf.frames);
    await F.evaluate(() => window.__xf.setVariant('a'));
    fs.writeFileSync(path.join(OUT, `frames-${vv.replace(/[^a-z0-9-]/gi, '_')}.json`), JSON.stringify(frames));
    if (!cells && frames.length > 12) {
      // the region that flickers: the cells with the strongest period-3 in the first variant (at least 6 levels of amplitude), else the lower half
      const scored = [...Array(144).keys()].map((k) => ({ k, ...period3(frames.map((f) => f.grid?.[k] ?? 0)) })).sort((a, b) => b.amp - a.amp);
      cells = scored.filter((s) => s.amp >= 3 && s.ratio >= 3).map((s) => s.k);
      result.region = { strongCells: cells.length, top: scored.slice(0, 8).map((s) => ({ cell: s.k, amp: s.amp, ratio: s.ratio })) };
      if (cells.length < 4) cells = [...Array(72).keys()].map((k) => k + 72);
    }
    runs[vv] = { switch: sw, range: [t0, t1], export: { ...r, err: r.err ? scrub(r.err) : undefined }, ...summarise(frames, cells ?? [...Array(72).keys()].map((k) => k + 72)) };
    log('variant', vv, JSON.stringify({ range: [t0, t1], export: runs[vv].export, whole: runs[vv].whole, region: runs[vv].region, ev_rafs: runs[vv].ev_rafs, ev_smExport: runs[vv].ev_smExport, ev_smMain: runs[vv].ev_smMain }));
    log('variant', vv, 'cyc3', (JSON.stringify(Object.fromEntries(Object.entries(runs[vv].cyc3 ?? {}).filter(([k]) => !/^rm\.|^ev\.smMain/.test(k)))) ?? 'none').slice(0, 9000));
    log('variant', vv, 'stats', (JSON.stringify(runs[vv].stats) ?? 'none').slice(0, 3000));
    log('variant', vv, 'first12', JSON.stringify(runs[vv].first12));
    await sleep(3000);
  }
  // per-cell period-3 amplitude in each variant over the chosen region
  result.runs = runs;
  result.errs = await F.evaluate(() => window.__xf.errs).catch(() => null);
  await shot(page, 'end');
} catch (e) { if (e?.done) log('done'); else { result.error = scrub(e?.message || e); log('ERROR', result.error); await shot(page, 'error'); } }
finally { result.pageErrors = consoleErr; result.dirLines = dirLines.slice(-20); save(); await ctx.close(); }
