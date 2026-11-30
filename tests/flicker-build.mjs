// Sway 11-30 (CM-1025, 「严重闪屏问题」 re-test of the fix in the FE preview): while a film set builds on a busy canvas, do DOM
// 11-30 (FE ff6678d7): the hand-off runs twice, while it builds and in the linger / recording phase after done; then the card is watched until its new picture / turn video is in (or 200 s).
// layers still flash black, is the card's 3D viewer throttled when the canvas is still, does the viewer survive the card <->
// page stand-in hand-off without a reload, and what do Chrome's GPU / renderer processes cost now.
//
// Steps: clone SHARE_URL into the signed-in account (or open CANVAS_ID), measure a baseline (fit to screen, nothing building),
// add one 3D film set and send SENTENCE (one build), wait for the card's build viewer, fit to screen, then phases:
//   still      20 s, no screencast: page rAF intervals, viewer draws, style writes, Chrome process CPU / memory (ps);
//   still-cast 20 s with CDP screencast: the pane cut into a grid, a cell that turns mostly black against its own median = flash;
//   moving     12 s of small pans: the viewer should not draw at all;
//   handoff    pan the card far off the window and back, CYCLES times: the build viewer iframe element (tagged in the page),
//              where it stands (card / stand-in / keeper lot), its load events, navigations of node-viewer frames, the
//              viewer document's timeOrigin (a reload gives a new one);
//   after      20 s still with screencast again.
// Prints only numbers and short labels (public repo): no URLs with queries, no ids, no canvas content. Screenshots stay on the Mac.
import { execSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { FE, BFF, OUT, launch, dismiss, sleep, log, result, save, shot, typeIntoEmptyCard } from './lib.mjs';
import { startTrace } from './trace.mjs';

let CANVAS = process.env.CANVAS_ID || '';
const SHARE_URL = process.env.SHARE_URL || '';
const CM_HOST = process.env.CM_HOST || 'pr-11305.cinemap.space';
const SENTENCE = process.env.SENTENCE || 'A small classroom at dusk with rows of wooden desks and a blackboard';
const CYCLES = Math.max(1, Math.min(4, Number(process.env.CYCLES || 2)));
const AGENT_ENV = process.env.AGENT_ENV || ''; if (AGENT_ENV && !/^[a-z0-9-]+$/.test(AGENT_ENV)) throw new Error('bad agent_env');
const scrub = (s) => String(s ?? '').replace(/https?:\/\/[^\s"'<>]+/g, (u) => { try { const x = new URL(u); return `${x.host}${x.pathname.replace(/[0-9a-f]{6,}[0-9a-f-]*/gi, ':id')}`; } catch { return '<url>'; } }).replace(/[0-9a-f]{8}-[0-9a-f-]{27,}/gi, '<id>').slice(0, 300);

const { ctx, page } = await launch();
const t0 = Date.now(); const at = () => Math.round((Date.now() - t0) / 1000);

// ---- In every document (the canvas page and each CineMap frame), from before it loads --------------------------------------
await ctx.addInitScript(() => {
  if (window.__fb) return;
  const c = (window.__fb = { rafFrames: 0, gaps: [], last: -1, draws: 0, drawFrames: 0, lastDraw: -1e9, submits: 0, pause: 0, resume: 0, styleWrites: 0, long: 0, longMs: 0 });
  const raf = window.requestAnimationFrame.bind(window);
  let lastT = -1;
  window.requestAnimationFrame = (cb) => raf((t) => { if (t !== lastT) { lastT = t; c.rafFrames++; } return cb(t); });
  // WebGL draw calls: a "drawn frame" is a burst of draws more than 4 ms after the previous one.
  const wrap = (P) => { if (!P) return; for (const m of ['drawArrays', 'drawElements', 'drawArraysInstanced', 'drawElementsInstanced', 'drawRangeElements']) { const f = P.prototype[m]; if (typeof f !== 'function' || f.__fb) continue; const g = function (...a) { c.draws++; const n = performance.now(); if (n - c.lastDraw > 4) c.drawFrames++; c.lastDraw = n; return f.apply(this, a); }; g.__fb = 1; P.prototype[m] = g; } };
  wrap(window.WebGLRenderingContext); wrap(window.WebGL2RenderingContext);
  const Q = window.GPUQueue; if (Q && !Q.prototype.__fb) { const s = Q.prototype.submit; Q.prototype.submit = function (...a) { c.submits++; return s.apply(this, a); }; Q.prototype.__fb = 1; }
  // Messages the parent sends a CineMap node viewer.
  window.addEventListener('message', (e) => { const d = e.data; if (d && d.ns === 'cinemap.node.v1') { if (d.type === 'pause') c.pause++; else if (d.type === 'resume') c.resume++; } }, true);
  try { new PerformanceObserver((l) => { for (const e of l.getEntries()) { c.long++; c.longMs += e.duration; } }).observe({ type: 'longtask', buffered: true }); } catch {}
  // Inline style writes (the shimmer text) in the top page only.
  if (window === window.top) {
    // The node viewer's `media` word (recording / done) and which links it named (key names only).
    c.media = []; window.addEventListener('message', (e) => { const d = e.data; if (d && d.ns === 'cinemap.node.v1' && d.type === 'media' && c.media.length < 40) c.media.push({ t: Math.round(performance.now()), state: String(d.payload?.state ?? '').slice(0, 20), keys: Object.keys(d.payload || {}).filter((k) => k !== 'state' && d.payload[k]).join('+') }); });
    const start = () => new MutationObserver((l) => { c.styleWrites += l.length; }).observe(document.documentElement, { attributes: true, attributeFilter: ['style'], subtree: true });
    if (document.documentElement) start(); else addEventListener('DOMContentLoaded', start);
  }
});

const kindOf = (u) => { try { const x = new URL(u); if (!/cinemap/.test(x.host) || x.host === FE) return null; return x.searchParams.get('render') === 'clips' ? 'clipRender' : x.searchParams.get('embed') === 'node' ? 'nodeViewer' : [...x.searchParams.keys()].some((k) => /runner/.test(k)) ? 'runner' : 'other'; } catch { return null; } };
const navs = {}; page.on('framenavigated', (f) => { if (f === page.mainFrame()) return; const k = kindOf(f.url()); if (k) navs[k] = (navs[k] || 0) + 1; });

/** The build viewer iframe in the page: tagged once, its place and its load events. */
const viewerState = () => page.evaluate(() => {
  const all = [...document.querySelectorAll('iframe[data-testid="cinemap-world-build-viewer-frame"]')];
  window.__fbTag ||= 0;
  const out = all.map((el) => {
    if (!el.__fbTag) { el.__fbTag = ++window.__fbTag; el.__fbLoads = 0; el.addEventListener('load', () => { el.__fbLoads++; }); }
    const where = el.closest('[data-testid="cinemap-build-stand-in"]') ? 'standIn' : el.closest('[data-testid="cinemap-build-frame-keeper"]') ? 'lot' : el.closest('.react-flow__node') ? 'card' : el.isConnected ? 'elsewhere' : 'detached';
    const r = el.getBoundingClientRect();
    return { tag: el.__fbTag, where, loads: el.__fbLoads, opacity: Number(getComputedStyle(el).opacity), w: Math.round(r.width), h: Math.round(r.height) };
  });
  const bv = document.querySelector('[data-testid="cinemap-world-build-viewer"]');
  return { frames: out, standIns: document.querySelectorAll('[data-testid="cinemap-build-stand-in"]').length, shown: bv?.getAttribute('data-shown') ?? null, reloading: bv?.hasAttribute('data-reloading') ?? null, tagsEver: window.__fbTag };
}).catch((e) => ({ error: scrub(e.message) }));

/** The new card (found once through its build viewer): its picture, turn video, viewer and veil; links become indexes. */
const cardState = () => page.evaluate(() => {
  const bv0 = document.querySelector('[data-testid="cinemap-world-build-viewer"]');
  const n0 = bv0?.closest('.react-flow__node'); if (n0 && !window.__fbNode) window.__fbNode = n0.getAttribute('data-id');
  const node = window.__fbNode ? document.querySelector(`.react-flow__node[data-id="${CSS.escape(window.__fbNode)}"]`) : null;
  window.__fbSrc ||= {}; const idx = (u) => { if (!u) return null; const k = u.split('?')[0]; if (!(k in window.__fbSrc)) window.__fbSrc[k] = Object.keys(window.__fbSrc).length + 1; return window.__fbSrc[k]; };
  if (!node) return { node: false, media: (window.__fb?.media || []).length };
  const cover = node.querySelector('img[data-testid="cinemap-world-cover"]'); const vid = node.querySelector('video[data-testid="cinemap-world-turntable-video"], [data-testid="cinemap-world-turntable-video"]');
  const bv = node.querySelector('[data-testid="cinemap-world-build-viewer"]'); const fr = node.querySelector('iframe[data-testid="cinemap-world-build-viewer-frame"]');
  return { node: true, cover: cover ? idx(cover.currentSrc || cover.src) : (node.querySelector('[data-testid="cinemap-world-cover"][data-placeholder]') ? 'ph' : null), coverLoaded: cover ? cover.complete && cover.naturalWidth > 0 : null,
    coverLoading: !!node.querySelector('[data-testid="cinemap-world-cover-loading"]'), turnGrid: !!node.querySelector('[data-testid="cinemap-world-turntable"]'),
    video: vid ? idx(vid.currentSrc || vid.src || vid.querySelector('source')?.src) : null, videoReady: vid && vid.readyState != null ? vid.readyState : null, videoPlaying: vid && vid.paused != null ? !vid.paused : null,
    viewer: !!bv, shown: bv?.getAttribute('data-shown') ?? null, frameOpacity: fr ? Number(getComputedStyle(fr).opacity) : null, media: (window.__fb?.media || []).length };
}).catch((e) => ({ error: scrub(e.message) }));
const mediaLog = () => page.evaluate(() => (window.__fb?.media || []).map((m) => `${(m.t / 1000).toFixed(0)}s:${m.state}:${m.keys}`)).catch(() => []);

/** The build viewer's own document (through the element, so it is the frame now in the card or stand-in). */
async function viewerFrame() {
  const h = await page.$('iframe[data-testid="cinemap-world-build-viewer-frame"]').catch(() => null);
  return h ? h.contentFrame().catch(() => null) : null;
}
const readOne = (f) => f.evaluate(() => { const c = window.__fb || {}; return { rafFrames: c.rafFrames || 0, draws: c.draws || 0, drawFrames: c.drawFrames || 0, submits: c.submits || 0, pause: c.pause || 0, resume: c.resume || 0, long: c.long || 0, longMs: Math.round(c.longMs || 0), origin: Math.round(performance.timeOrigin), heapMB: performance.memory ? Math.round(performance.memory.usedJSHeapSize / 1048576) : 0 }; }).catch(() => null);
// The viewer's document and the frames inside it (CineMap's editor.html draws in a nested frame): counters summed, the
// outer document's timeOrigin plus each nested one's as the identity (any reload changes it).
async function readDoc(f) {
  const all = [f]; for (let i = 0; i < all.length && i < 10; i++) all.push(...all[i].childFrames());
  const rs = (await Promise.all(all.map(readOne))).filter(Boolean); if (!rs.length) return null;
  const sum = (k) => rs.reduce((a, r) => a + r[k], 0);
  return { rafFrames: sum('rafFrames'), draws: sum('draws'), drawFrames: Math.max(...rs.map((r) => r.drawFrames)), submits: sum('submits'), pause: rs[0].pause, resume: rs[0].resume, long: sum('long'), longMs: sum('longMs'), heapMB: sum('heapMB'), docs: rs.length, origin: rs.map((r) => r.origin).join('/') };
}

// ---- Chrome processes on the Mac (ps): CPU time deltas and RSS of this Chrome's GPU process and renderers ------------------
const cpuSecs = (s) => s.split(':').reverse().reduce((a, v, i) => a + Number(v.replace(/-.*/, '')) * [1, 60, 3600][i], 0);
function procs() {
  let out = ''; try { out = execSync('ps -axo pid=,ppid=,time=,rss=,command=', { encoding: 'utf8', maxBuffer: 32 << 20 }); } catch { return null; }
  const rows = out.split('\n').map((l) => l.trim().match(/^(\d+)\s+(\d+)\s+(\S+)\s+(\d+)\s+(.*)$/)).filter(Boolean).map((m) => ({ pid: +m[1], ppid: +m[2], cpu: cpuSecs(m[3]), rss: +m[4], cmd: m[5] }));
  const root = rows.find((r) => /profile-chrome|profile-chromium/.test(r.cmd) && !/--type=/.test(r.cmd));
  if (!root) return null;
  const mine = new Set([root.pid]); let grew = true;
  while (grew) { grew = false; for (const r of rows) if (!mine.has(r.pid) && mine.has(r.ppid)) { mine.add(r.pid); grew = true; } }
  const res = {};
  for (const r of rows) if (mine.has(r.pid)) { const type = r.pid === root.pid ? 'browser' : /--type=gpu-process/.test(r.cmd) ? 'gpu' : /--type=renderer/.test(r.cmd) ? 'renderer' : /--type=utility/.test(r.cmd) ? 'utility' : 'other'; res[r.pid] = { type, cpu: r.cpu, rssMB: Math.round(r.rss / 1024) }; }
  return { at: Date.now(), res };
}
function procDelta(a, b) {
  if (!a || !b) return null;
  const secs = (b.at - a.at) / 1000; const by = {};
  for (const [pid, y] of Object.entries(b.res)) { const x = a.res[pid]; const pct = x ? Math.round(((y.cpu - x.cpu) / secs) * 100) : null; (by[y.type] ||= []).push({ pct, rssMB: y.rssMB }); }
  const sum = (l, k) => l.reduce((s, v) => s + (v[k] || 0), 0);
  const o = {};
  for (const [t, l] of Object.entries(by)) { l.sort((p, q) => (q.pct || 0) - (p.pct || 0)); o[t] = { n: l.length, cpuPct: sum(l, 'pct'), rssMB: sum(l, 'rssMB'), top: l.slice(0, 3).map((v) => `${v.pct}%/${v.rssMB}MB`).join(' ') }; }
  return o;
}

// ---- One measuring window -----------------------------------------------------------------------------------------------
const pageStart = () => page.evaluate(() => { const c = window.__fb; c.gaps = []; c.on = true; let lt = -1; const tick = (t) => { if (!c.on) return; if (lt >= 0) c.gaps.push(t - lt); lt = t; requestAnimationFrame(tick); }; requestAnimationFrame(tick); return { raf: c.rafFrames, style: c.styleWrites, submits: c.submits, long: c.long, longMs: c.longMs }; });
const pageStop = (s) => page.evaluate((s) => { const c = window.__fb; c.on = false; const d = c.gaps.slice().sort((a, b) => a - b); const p = (q) => (d.length ? +d[Math.min(d.length - 1, Math.floor(q * d.length))].toFixed(1) : null);
  return { frames: d.length, medianMs: p(0.5), p95Ms: p(0.95), maxMs: d.length ? +d[d.length - 1].toFixed(1) : null, over50: d.filter((x) => x > 50).length, over25: d.filter((x) => x > 25).length, styleWrites: c.styleWrites - s.style, canvasGpuSubmits: c.submits - s.submits, longTasks: c.long - s.long, longMs: Math.round(c.longMs - s.longMs) }; }, s);
const census = () => page.evaluate(() => {
  const vis = (el) => { const r = el.getBoundingClientRect(); return r.width > 0 && r.height > 0 && r.bottom > 0 && r.right > 0 && r.top < innerHeight && r.left < innerWidth; };
  let backdrop = 0; for (const el of document.querySelectorAll('body *')) { const s = getComputedStyle(el); if (s.backdropFilter && s.backdropFilter !== 'none' && vis(el)) backdrop++; }
  const frames = {}; for (const f of document.querySelectorAll('iframe')) { let k = 'other'; try { const x = new URL(f.src, location.href); k = x.host === location.host ? 'same' : x.searchParams.get('render') === 'clips' ? 'clipRender' : x.searchParams.get('embed') === 'node' ? 'nodeViewer' : 'cinemapOther'; } catch {} frames[k] = (frames[k] || 0) + 1; }
  const canv = [...document.querySelectorAll('.react-flow__node canvas')].filter(vis).map((c) => { const r = c.getBoundingClientRect(); return `${c.width}x${c.height}@${Math.round(r.width * devicePixelRatio)}x${Math.round(r.height * devicePixelRatio)}`; }).slice(0, 6);
  const v = document.querySelector('.react-flow__viewport'); const zoom = v ? +new DOMMatrix(getComputedStyle(v).transform).a.toFixed(3) : null;
  return { backdropFilters: backdrop, iframes: frames, nodeCanvases: canv, domNodes: document.querySelectorAll('.react-flow__node').length, zoom };
}).catch((e) => ({ error: scrub(e.message) }));

// Screencast + black-cell detection.
let meter = null;
async function castStart() {
  meter ||= await ctx.newPage(); await meter.setContent('<canvas id=c></canvas>');
  await page.bringToFront();
  const cdp = await ctx.newCDPSession(page); const frames = [];
  cdp.on('Page.screencastFrame', (f) => { cdp.send('Page.screencastFrameAck', { sessionId: f.sessionId }).catch(() => {}); frames.push({ t: f.metadata.timestamp * 1000, data: f.data }); });
  await cdp.send('Page.startScreencast', { format: 'jpeg', quality: 55, maxWidth: 800, maxHeight: 500, everyNthFrame: 1 });
  return { cdp, frames };
}
async function castStop(cast, exclude) {
  await cast.cdp.send('Page.stopScreencast').catch(() => {}); await cast.cdp.detach().catch(() => {});
  const vp = page.viewportSize();
  const pane = await page.evaluate(() => { const r = document.querySelector('.react-flow')?.getBoundingClientRect(); return r && { x: r.x, y: r.y, w: r.width, h: r.height }; });
  if (!pane || !cast.frames.length) return { frames: cast.frames.length };
  const COLS = 8, ROWS = 5; const cells = [];
  for (let j = 0; j < ROWS; j++) for (let i = 0; i < COLS; i++) { const c = { x: pane.x + (pane.w * i) / COLS, y: pane.y + (pane.h * j) / ROWS, w: pane.w / COLS, h: pane.h / ROWS }; const ov = exclude && !(c.x + c.w < exclude.x || exclude.x + exclude.w < c.x || c.y + c.h < exclude.y || exclude.y + exclude.h < c.y); if (!ov) cells.push(c); }
  const per = []; // per frame: [mean, darkFrac] per cell
  for (const f of cast.frames) {
    per.push(await meter.evaluate(async ({ data, cells, vw }) => {
      const img = new Image(); img.src = `data:image/jpeg;base64,${data}`; await img.decode();
      const k = img.naturalWidth / vw; const c = document.getElementById('c'); c.width = img.naturalWidth; c.height = img.naturalHeight;
      const g = c.getContext('2d', { willReadFrequently: true }); g.drawImage(img, 0, 0);
      return cells.map((r) => { const x = Math.max(0, Math.round(r.x * k)), y = Math.max(0, Math.round(r.y * k)), w = Math.max(1, Math.round(r.w * k)), h = Math.max(1, Math.round(r.h * k)); const d = g.getImageData(x, y, w, h).data; let s = 0, dark = 0, n = 0; for (let i = 0; i < d.length; i += 12) { const v = (d[i] + d[i + 1] + d[i + 2]) / 3; s += v; if (v < 18) dark++; n++; } return [s / n, dark / n]; });
    }, { data: f.data, cells, vw: vp.width }).catch(() => null));
  }
  const ok = per.filter(Boolean); const med = (a) => { const s = a.slice().sort((x, y) => x - y); return s[Math.floor(s.length / 2)] ?? 0; };
  const base = cells.map((_, i) => ({ lum: med(ok.map((p) => p[i][0])), dark: med(ok.map((p) => p[i][1])) }));
  let blackFrames = 0, blackCells = 0; const runs = []; let run = 0; const worst = [];
  ok.forEach((p) => { let hit = 0; p.forEach(([lum, dark], i) => { if (dark - base[i].dark > 0.4 && lum < base[i].lum * 0.6) { hit++; if (worst.length < 12) worst.push(`c${i}:${Math.round(base[i].lum)}->${Math.round(lum)}`); } }); if (hit) { blackFrames++; blackCells += hit; run++; } else if (run) { runs.push(run); run = 0; } });
  if (run) runs.push(run);
  const ts = cast.frames.map((f) => f.t); const gaps = ts.slice(1).map((t, i) => t - ts[i]).sort((a, b) => a - b);
  return { frames: ok.length, cells: cells.length, castFps: +(ok.length / ((ts[ts.length - 1] - ts[0]) / 1000 || 1)).toFixed(1), castGapP95: gaps.length ? Math.round(gaps[Math.floor(gaps.length * 0.95)]) : null, castGapMax: gaps.length ? Math.round(gaps[gaps.length - 1]) : null, blackFrames, blackCells, blackRuns: runs.slice(0, 20), examples: worst };
}

async function phase(name, { seconds = 20, cast = false, during = null } = {}) {
  const vf0 = await viewerFrame(); const v0 = vf0 ? await readDoc(vf0) : null; const vs0 = await viewerState();
  const p0 = procs(); const s = await pageStart().catch(() => null); const c0 = await census();
  const card = await page.evaluate(() => { const el = document.querySelector('[data-testid="cinemap-world-build-viewer"]'); const r = el?.getBoundingClientRect(); return r && r.width > 0 ? { x: r.x, y: r.y, w: r.width, h: r.height } : null; }).catch(() => null);
  const cs = cast ? await castStart() : null; const tStart = Date.now();
  if (during) await during(); const left = seconds * 1000 - (Date.now() - tStart); if (left > 0) await sleep(left);
  const secs = (Date.now() - tStart) / 1000;
  const pg = s ? await pageStop(s).catch(() => null) : null; const p1 = procs();
  const vf1 = await viewerFrame(); const v1 = vf1 ? await readDoc(vf1) : null; const vs1 = await viewerState();
  const out = { seconds: +secs.toFixed(1), page: pg, procs: procDelta(p0, p1), census: c0, buildCardPx: card && `${Math.round(card.w)}x${Math.round(card.h)}` };
  if (v0 && v1 && v0.origin === v1.origin) out.viewer = { docs: v1.docs, rafFps: +((v1.rafFrames - v0.rafFrames) / secs).toFixed(1), drawnFps: +((v1.drawFrames - v0.drawFrames) / secs).toFixed(1), drawsPerS: Math.round((v1.draws - v0.draws) / secs), pauseMsgs: v1.pause - v0.pause, resumeMsgs: v1.resume - v0.resume, longTasks: v1.long - v0.long, longMs: v1.longMs - v0.longMs, heapMB: v1.heapMB };
  else out.viewer = { present: [!!v0, !!v1], sameDocument: v0 && v1 ? v0.origin === v1.origin : null };
  out.viewerElement = { before: vs0.frames, after: vs1.frames, standIns: vs1.standIns, shown: vs1.shown };
  if (cs) out.cast = await castStop(cs, card && { x: card.x - 8, y: card.y - 8, w: card.w + 16, h: card.h + 16 });
  log(name, JSON.stringify(out)); await shot(page, `p-${name}`);
  return out;
}

const stopCount = () => page.getByRole('button', { name: /^Stop$/ }).count().catch(() => -1);
const pane = () => page.evaluate(() => { const r = document.querySelector('.react-flow')?.getBoundingClientRect(); return r && { x: r.x + r.width / 2, y: r.y + r.height / 2 }; });
async function fit() { const p = await pane(); if (!p) return; await page.mouse.move(p.x + 200, p.y + 150); await page.keyboard.press('f').catch(() => {}); await sleep(3000); log('fit zoom', await page.evaluate(() => { const v = document.querySelector('.react-flow__viewport'); return v ? +new DOMMatrix(getComputedStyle(v).transform).a.toFixed(3) : null; }).catch(() => null)); }

try {
  // Vercel share cookies for both previews (masked inputs; never logged).
  if (process.env.VERCEL_SHARE) await page.goto(`https://${FE}/?_vercel_share=${process.env.VERCEL_SHARE}`, { waitUntil: 'domcontentloaded', timeout: 60000 }).catch(() => {});
  if (process.env.CM_SHARE) await page.goto(`https://${CM_HOST}/?_vercel_share=${process.env.CM_SHARE}`, { waitUntil: 'domcontentloaded', timeout: 60000 }).catch(() => {});
  await sleep(2000);
  // MODE=reuse: the newest clone an earlier flicker-build run on this Mac made, instead of cloning again.
  if (process.env.MODE === 'reuse' && !CANVAS) {
    const root = path.dirname(OUT);
    const found = fs.readdirSync(root).filter((d) => /flicker-build/.test(d)).map((d) => path.join(root, d, 'cloned-canvas.txt')).filter((f) => fs.existsSync(f)).sort((a, b) => fs.statSync(b).mtimeMs - fs.statSync(a).mtimeMs)[0];
    if (found) { CANVAS = fs.readFileSync(found, 'utf8').trim().split(/\s+/)[0]; fs.writeFileSync(path.join(OUT, 'cloned-canvas.txt'), CANVAS + '\n'); result.reusedClone = true; log('reusing the last clone'); }
  }
  if (SHARE_URL && !CANVAS) {
    await page.goto(SHARE_URL, { waitUntil: 'domcontentloaded', timeout: 120000 }).catch(() => {});
    log('opened the share link; waiting up to 15 min for Clone Project (sign in in the Mac window if asked)');
    const btn = page.getByRole('button', { name: /^(克隆项目|Clone Project)$/ });
    const until = Date.now() + 15 * 60_000;
    while (Date.now() < until && !(await btn.count().catch(() => 0))) await sleep(3000);
    if (!(await btn.count().catch(() => 0))) throw new Error('no Clone Project button on the share page');
    await sleep(3000); await btn.first().click();
    const got = await page.waitForURL(/\/(canvas|p)\/[0-9a-f-]{36}/, { timeout: 120000 }).then(() => true).catch(() => false);
    const m = page.url().match(/\/(?:canvas|p)\/([0-9a-f-]{36})/);
    if (!got || !m) throw new Error('clone did not open a new canvas');
    CANVAS = m[1]; fs.writeFileSync(path.join(OUT, 'cloned-canvas.txt'), CANVAS + '\n'); result.cloned = true; log('cloned');
  }
  if (!CANVAS) throw new Error('SHARE_URL or CANVAS_ID is required');
  const url = `https://${FE}/p/${CANVAS}?t=c&bff_env=${BFF}${AGENT_ENV ? `&agent_team=project&agent_env=${AGENT_ENV}` : ''}`;
  await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 120000 }).catch(() => {});
  for (let i = 0; i < 100 && !(await page.locator('.react-flow__node').count().catch(() => 0)); i++) await sleep(3000);
  if (!(await page.locator('.react-flow__node').count().catch(() => 0))) throw new Error('canvas never showed its nodes');
  log('canvas loaded, settling 25 s'); await sleep(25000); await dismiss(page);
  result.env = await page.evaluate(() => ({ dpr: devicePixelRatio, w: innerWidth, h: innerHeight, moveBefore: typeof Element.prototype.moveBefore === 'function' }));
  log('env', JSON.stringify(result.env));

  // World job states as the canvas polls them (status / stage / code only).
  const states = []; let last = '';
  page.on('response', async (r) => { if (!/external-apps\/cinemap\/(jobs|worlds)\/[^/?]+(\?|$)/.test(r.url()) || r.request().method() !== 'GET') return; try { const d = await r.json(); const w = d?.data ?? d; const s = [/\/jobs\//.test(r.url()) ? 'job' : 'world', w?.status, w?.progress?.stage ?? w?.stage, w?.failure_code ?? w?.error_code].filter((x) => typeof x === 'string' && x.length < 40).join('/'); if (s && s !== last && states.length < 60) { last = s; states.push(`${at()}s ${s}`); } } catch {} });

  await fit();
  result.baseline = await phase('0-baseline-fit', { seconds: 15 });

  // One build: a new 3D film set with one sentence.
  await page.getByRole('button', { name: 'Add node' }).click(); await sleep(1500);
  await page.getByTestId('add-node-3d-world').click(); await sleep(4000); await dismiss(page);
  await typeIntoEmptyCard(page, SENTENCE);
  await page.keyboard.press('Enter'); const sent = at(); log('sent');
  let vs = null;
  for (let i = 0; i < 120; i++) { await sleep(5000); vs = await viewerState(); if (vs.frames?.length && vs.shown === 'true') break; if (i % 6 === 5) log('waiting for the build viewer', JSON.stringify({ frames: vs.frames?.length, shown: vs.shown, last })); }
  result.viewerShownAfterS = vs?.shown === 'true' ? at() - sent : null; log('viewer', JSON.stringify(vs), last, 'stop', await stopCount());
  if (vs?.shown !== 'true') throw new Error('build viewer never shown');
  await sleep(5000);
  await fit();
  const jobDone = () => states.some((x) => /job\/(done|succeeded|completed|success)/i.test(x)) || /(^|\/)(done|succeeded|completed)(\/|$)/i.test(last.replace(/^world.*/, ''));
  // Hand-off: the card far off the window (~10 s), back, then 30 s of samples.
  async function handoff(label) {
    const before = await viewerState(); const vf = await viewerFrame(); const d0 = vf ? await readDoc(vf) : null; const n0 = { ...navs }; const card0 = await cardState();
    log('handoff start', label, 'job', last, 'stop', await stopCount(), JSON.stringify(card0));
    const p = await pane(); await page.mouse.move(p.x, p.y);
    for (let i = 0; i < 6; i++) { await page.mouse.wheel(1500, 0); await sleep(150); }
    const away = []; for (let i = 0; i < 5; i++) { await sleep(1500); const s = await viewerState(); away.push(s.frames?.map((f) => `${f.tag}:${f.where}:${f.loads}`).join(',') + `|si${s.standIns}|${last}|stop${await stopCount()}`); }
    const awayFrame = await viewerFrame(); const dAway = awayFrame ? await readDoc(awayFrame) : null;
    await sleep(3000); const dAway2 = awayFrame ? await readDoc(awayFrame) : null;
    for (let i = 0; i < 6; i++) { await page.mouse.wheel(-1500, 0); await sleep(150); }
    await fit();
    const vb = await viewerFrame(); const dB0 = vb ? await readDoc(vb) : null; const tB = Date.now();
    const back = []; const p0 = procs();
    for (let i = 0; i < 20; i++) { await sleep(1500); const s = await viewerState(); const cs = await cardState(); back.push(s.frames?.map((f) => `${f.tag}:${f.where}:${f.loads}:${f.opacity}`).join(',') + `|si${s.standIns}|shown:${s.shown}|rl:${s.reloading}|cov:${cs.cover}|vid:${cs.video}|m${cs.media}`); }
    const p1 = procs();
    const vf2 = await viewerFrame(); const d1 = vf2 ? await readDoc(vf2) : null; const backSecs = (Date.now() - tB) / 1000;
    const navDelta = Object.fromEntries(Object.keys({ ...n0, ...navs }).map((k) => [k, (navs[k] || 0) - (n0[k] || 0)]));
    const after = await viewerState();
    const h = { label, jobAtStart: before && last, before: before.frames?.map((f) => `${f.tag}:${f.where}:${f.loads}`).join(','), after: after.frames?.map((f) => `${f.tag}:${f.where}:${f.loads}`).join(','), away, back,
      sameViewerDocument: d0 && d1 ? d0.origin === d1.origin : null, awayDocSame: d0 && dAway ? d0.origin === dAway.origin : null,
      awayDrawnFps: dAway && dAway2 ? +((dAway2.drawFrames - dAway.drawFrames) / 3).toFixed(1) : null,
      backDrawnFps: dB0 && d1 && dB0.origin === d1.origin ? +((d1.drawFrames - dB0.drawFrames) / backSecs).toFixed(1) : null,
      backRafFps: dB0 && d1 && dB0.origin === d1.origin ? +((d1.rafFrames - dB0.rafFrames) / backSecs).toFixed(1) : null,
      frameNavigations: navDelta, procsBack: procDelta(p0, p1), media: await mediaLog() };
    log('handoff', label, JSON.stringify(h)); return h;
  }
  result.handoff = [];
  // (1) While it builds.
  result.handoff.push(await handoff('building'));
  if (!jobDone()) result.stillCast = await phase('3-still-fit-screencast-building', { seconds: 20, cast: true });
  // (2) In the linger / recording phase: once the job is done and the viewer is still on the card.
  for (let i = 0; i < 120 && !jobDone(); i++) { await sleep(2000); if (i % 10 === 9) log('waiting for done', last, 'stop', await stopCount()); }
  result.doneAtS = jobDone() ? at() - sent : null; log('job done?', jobDone(), last, JSON.stringify(await cardState()));
  // Prefer the moment the viewer says it records; at most 10 s after done.
  for (let i = 0; i < 10; i++) { const cs = await cardState(); if (cs.media > 0 || !cs.viewer) break; await sleep(1000); }
  const pre = await cardState(); result.lingerStart = pre; log('linger start', JSON.stringify(pre), JSON.stringify(await mediaLog()));
  if (pre.viewer) result.handoff.push(await handoff('linger'));
  else { result.handoff.push({ label: 'linger', skipped: 'viewer already gone at done', card: pre }); log('linger hand-off skipped: viewer already gone'); }
  // (3) Until the card shows its new picture / turn video and the viewer retires, or 200 s.
  const tW = Date.now(); const watch = []; let lastKey = ''; let veiledS = 0, viewerS = 0; const firsts = {};
  while (Date.now() - tW < 200_000) {
    const cs = await cardState(); const t = Math.round((Date.now() - tW) / 1000);
    if (cs.viewer) viewerS += 2; if (cs.viewer && cs.shown === 'false') veiledS += 2;
    for (const k of ['video', 'cover']) if (cs[k] && cs[k] !== 'ph' && !(k in firsts)) firsts[k] = t;
    if (!cs.viewer && !('viewerGone' in firsts)) firsts.viewerGone = t;
    const key = JSON.stringify(cs); if (key !== lastKey && watch.length < 60) { watch.push(`${t}s ${key}`); lastKey = key; }
    if (!cs.viewer && cs.video && cs.videoPlaying) break;
    await sleep(2000);
  }
  result.recording = { watchedS: Math.round((Date.now() - tW) / 1000), firsts, viewerOnCardS: viewerS, veiledWhileViewerS: veiledS, media: await mediaLog(), final: await cardState(), covers: await page.evaluate(() => Object.keys(window.__fbSrc || {}).length).catch(() => null), timeline: watch };
  log('recording', JSON.stringify(result.recording));
  await fit();
  result.after = await phase('5-after-screencast', { seconds: 20, cast: true });
  log('job', last, 'stop', await stopCount(), JSON.stringify(states));
  if (process.env.FULL_TRACE === '1') { const stop = await startTrace(ctx, page); await sleep(15000); result.trace = await stop(); log('trace', JSON.stringify(result.trace).slice(0, 6000)); }
  result.navigations = navs; result.states = states;
  // End the build: this is a test canvas.
  await page.getByRole('button', { name: /^Stop$/ }).first().click({ timeout: 5000 }).then(() => log('stopped the build')).catch(() => log('no Stop button'));
  await sleep(3000);
} catch (e) { result.error = scrub(e?.message || e); log('ERROR', result.error); await shot(page, 'error'); }
finally { save(); await ctx.close(); }
