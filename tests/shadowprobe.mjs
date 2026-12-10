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
const PROBE_S = Math.max(60, Number(cfg.seconds || 0)); // 6 camera moves 8 s apart + settle time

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
  let pre = null;
  const ob = scene.onBeforeRender, oa = scene.onAfterRender;
  scene.onBeforeRender = function (r, s, cam, rt) {
    try { if (cam === W.camera && !(rt ?? r.getRenderTarget?.())) { const sm = r.shadowMap; pre = { auto: sm.autoUpdate, need: sm.needsUpdate, mPre: idOf(key(sun.shadow.matrix)), busy: !!amb?.busy, film: !!amb?.film }; } } catch {}
    return ob?.apply(this, arguments);
  };
  scene.onAfterRender = function (r, s, cam, rt) {
    try {
      if (cam === W.camera && !(rt ?? r.getRenderTarget?.())) {
        const sh = sun.shadow, c = sh.camera;
        out.frames.push({ t: Date.now() - out.wall0, ...pre, m: idOf(key(sh.matrix)), size: sh.mapSize.x, mapW: sh.map?.width ?? sh.map?.texture?.image?.width ?? null, d: dir(), ext: [c.left, c.right, c.top, c.bottom, c.near, c.far].map((x) => +(+x).toFixed(1)), cam: [W.camera.position.x, W.camera.position.y, W.camera.position.z].map((x) => +x.toFixed(2)), full: st?.full, part: st?.part, frm: st?.frames, skip: st?.skipped, why: st?.lastWhy, texel: amb?.light?.texel ?? null, lum: lum(r.domElement) });
      } else out.other++;
    } catch (e) { out.err = String(e); }
    return oa?.apply(this, arguments);
  };
  setTimeout(() => {
    scene.onBeforeRender = ob; scene.onAfterRender = oa;
    out.whyEnd = st ? { ...st.why } : null; out.perf = cfg ? { on: cfg.on, sticky: cfg.sticky } : null; out.gpu = !!W.renderer?.isWebGPURenderer;
    out.mats = [...ids.keys()].map((k, i) => ({ i, m: k.split(',').map(Number) }));
    resolve(out);
  }, seconds * 1000);
});

let ctx = null;
try {
  let page; ({ ctx, page } = await launch('chromium'));
  await signInProd(page);
  // what the CineMap side answers (status only, no URLs with ids): a Vercel challenge, 401 / 403, or nothing
  const cmNet = []; ctx.on('response', (r) => { try { const u = new URL(r.url()); if (/cinemap\./.test(u.host) && (r.status() >= 400 || /^\/p\/|editor\.html|\/api\/(me|session|auth)/.test(u.pathname))) cmNet.push(`${r.status()} ${u.host}${u.pathname.replace(/[0-9a-f-]{36}/g, ':id').slice(0, 60)}`); } catch {} });
  ctx.on('console', (m) => { try { const u = m.location()?.url || ''; if (/cinemap\./.test(u) && m.type() === 'error') cmNet.push(`console ${m.text().slice(0, 140)}`); } catch {} });
  // one top-level visit to CineMap first (its own sign-in via TapNow, and Vercel's bot check), as a person who used CineMap before would have
  const cm = await ctx.newPage(); await cm.goto(`https://${cfg.cinemap || 'cinemap.tapnow.ai'}/?from=tapnow`, { waitUntil: 'domcontentloaded', timeout: 120000 }).catch(() => {}); await sleep(15000);
  result.cinemapTop = { host: (() => { try { return new URL(cm.url()).host; } catch { return ''; } })(), path: (() => { try { return new URL(cm.url()).pathname.slice(0, 30); } catch { return ''; } })(), title: (await cm.title().catch(() => '')).slice(0, 60) };
  await shot(cm, 'cinemap-top'); await cm.close();
  await page.goto(`https://${APP}/p/${cfg.canvas}?t=c`, { waitUntil: 'domcontentloaded', timeout: 120000 }); await sleep(20000); await dismiss(page);
  result.canvasOpened = /\/p\//.test(page.url());
  // the set's card, found by its node id; panned into the middle (the card's "Enter 3D film set" button opens the popup)
  const sel = `[data-id="${cfg.node}"]`;
  const rect = () => page.evaluate((s) => { const n = document.querySelector(s); if (!n) return null; const r = n.getBoundingClientRect(); return { x: r.x, y: r.y, w: r.width, h: r.height }; }, sel);
  let r = await rect(); result.cardFound = !!r;
  if (!r) { await shot(page, 'no-card'); throw new Error('set card not found (no access to this canvas, or not drawn as DOM)'); }
  await page.mouse.move(800, 500);
  for (let i = 0; i < 30 && r; i++) { const dx = r.x + r.w / 2 - 800, dy = r.y + Math.min(r.h, 400) / 2 - 500; if (Math.abs(dx) < 40 && Math.abs(dy) < 40) break; await page.mouse.wheel(Math.max(-800, Math.min(800, dx / 1.2)), Math.max(-800, Math.min(800, dy / 1.2))); await sleep(400); r = await rect(); }
  await sleep(5000);
  await page.click(`${sel} button:has-text("Enter 3D film set")`, { timeout: 30000 });
  let ed = null;
  for (let i = 0; i < 150 && !ed; i++) {
    await sleep(1000);
    if (i === 60 || i === 105) { const rb = page.getByRole('button', { name: /^Retry$/ }); if (await rb.count().catch(() => 0)) { log('popup says it could not connect; Retry'); await shot(page, `retry-${i}`); await rb.first().click().catch(() => {}); } }
    for (const f of page.frames()) { if (!/editor\.html/.test(f.url())) continue; if (await f.evaluate(() => !!window.__workshop?.sun && !!window.__workshop?.ambience).catch(() => false)) { ed = f; break; } } }
  result.cmNet = cmNet.slice(-30); result.frames = page.frames().map((f) => { try { const u = new URL(f.url()); return `${u.host}${u.pathname.replace(/[0-9a-f-]{36}/g, ':id').slice(0, 40)}`; } catch { return ''; } }).filter(Boolean).slice(0, 12);
  result.editorFrame = !!ed; if (!ed) { await shot(page, 'no-editor'); throw new Error('editor frame never came up (3D view did not load)'); }
  await sleep(8000); await shot(page, 'popup-open');
  // read-only guard: moving the camera changes the scene's saved state (ui/save.js keeps the camera pose), so from here on EVERY write
  // request (anything but GET / HEAD / OPTIONS) to ANY host is aborted and counted per host: tapnow.ai, cinemap.tapnow.ai, Supabase,
  // storage, whatever the save path uses. Two layers: the browser context's router, and fetch / XHR / sendBeacon patched inside every
  // frame of the popup page (catches anything the router would not see). Reads still pass, so the view keeps rendering.
  const blocked = { byHost: {}, paths: [], inPage: [] }; result.blockedWrites = blocked;
  const mask = (u) => `${u.host}${u.pathname.replace(/[0-9a-f-]{36}/g, ':id').replace(/[0-9a-f]{20,}/g, ':h').slice(0, 60)}`;
  await ctx.route('**/*', (route) => { const q = route.request(); const m = q.method(); if (m === 'GET' || m === 'HEAD' || m === 'OPTIONS') return route.continue(); try { const u = new URL(q.url()); blocked.byHost[u.host] = (blocked.byHost[u.host] || 0) + 1; if (blocked.paths.length < 60) blocked.paths.push(`${m} ${mask(u)}`); } catch {} return route.abort(); });
  const GUARD = () => { if (window.__roGuard) return 0; window.__roGuard = []; const note = (m, u) => { try { const x = new URL(u, location.href); window.__roGuard.push(`${m} ${x.host}`); } catch {} };
    const f0 = window.fetch; window.fetch = function (i, o) { const m = String(o?.method || (i && i.method) || 'GET').toUpperCase(); if (!['GET', 'HEAD', 'OPTIONS'].includes(m)) { note(m, i?.url || i); return Promise.reject(new TypeError('read-only probe')); } return f0.apply(this, arguments); };
    const o0 = XMLHttpRequest.prototype.open, s0 = XMLHttpRequest.prototype.send; XMLHttpRequest.prototype.open = function (m, u) { this.__ro = [String(m).toUpperCase(), u]; return o0.apply(this, arguments); };
    XMLHttpRequest.prototype.send = function () { const [m, u] = this.__ro || ['GET']; if (!['GET', 'HEAD', 'OPTIONS'].includes(m)) { note(m, u); this.abort(); return; } return s0.apply(this, arguments); };
    if (navigator.sendBeacon) navigator.sendBeacon = (u) => { note('BEACON', u); return false; };
    // multi-person rooms / scene sync (scene-transport.js, scene-sync.js, Supabase realtime) write over WebSocket / DataChannel, not HTTP:
    // every send is dropped and counted (the prototype patch also covers sockets that were already open)
    window.__roWs = { ws: 0, dc: 0, hosts: {} };
    if (window.WebSocket) WebSocket.prototype.send = function () { window.__roWs.ws++; try { const h = new URL(this.url).host; window.__roWs.hosts[h] = (window.__roWs.hosts[h] || 0) + 1; } catch {} };
    if (window.RTCDataChannel) RTCDataChannel.prototype.send = function () { window.__roWs.dc++; };
    return 1; };
  // sockets opened from here on (also from workers): connect through Playwright, pass server -> page, drop page -> server
  blocked.wsRouted = 0; blocked.wsRoutedHosts = {};
  if (ctx.routeWebSocket) await ctx.routeWebSocket(/.*/, (ws) => { const server = ws.connectToServer(); let h = '?'; try { h = new URL(ws.url()).host; } catch {}
    ws.onMessage(() => { blocked.wsRouted++; blocked.wsRoutedHosts[h] = (blocked.wsRoutedHosts[h] || 0) + 1; }); server.onMessage((m) => ws.send(m)); }).catch((e) => log('routeWebSocket unavailable', String(e).slice(0, 100)));
  for (const f of page.frames()) await f.evaluate(GUARD).catch(() => {});
  page.on('framenavigated', (f) => { f.evaluate(GUARD).catch(() => {}); });
  // probe + screenshots side by side
  const probe = ed.evaluate(PROBE, PROBE_S);
  // still at first, then like a person looking around: zoom in / turn, let go, watch (the flicker may come when the view settles)
  const box = await page.evaluate(() => { const f = [...document.querySelectorAll('iframe')].find((x) => /cinemap/.test(x.src)); const r = f?.getBoundingClientRect(); return r ? { x: r.x + r.width / 2, y: r.y + r.height / 2 } : null; });
  const acts = []; const shotsAt = []; const t0 = Date.now(); let nextAct = 8000, k = 0;
  const steps = [['wheel', -250], ['wheel', -250], ['turn', 140], ['wheel', 200], ['turn', -200], ['wheel', -300]];
  while (Date.now() - t0 < PROBE_S * 1000 - 500) {
    const n = shotsAt.length; await page.screenshot({ path: path.join(OUT, `p${String(n).padStart(3, '0')}.png`) }).catch(() => {}); shotsAt.push(Date.now());
    if (box && Date.now() - t0 > nextAct && k < steps.length) {
      const [kind, v] = steps[k++]; acts.push({ t: Date.now(), kind, v }); await page.mouse.move(box.x, box.y);
      if (kind === 'wheel') { for (let j = 0; j < 4; j++) { await page.mouse.wheel(0, v / 4); await sleep(60); } }
      else { await page.mouse.down({ button: 'right' }); for (let j = 1; j <= 8; j++) { await page.mouse.move(box.x + (v * j) / 8, box.y); await sleep(40); } await page.mouse.up({ button: 'right' }); }
      nextAct = Date.now() - t0 + 8000;
    }
    await sleep(300);
  }
  const P = await probe; P.acts = acts.map((a) => ({ ...a, t: a.t - P.wall0 }));
  fs.writeFileSync(path.join(OUT, 'probe.json'), JSON.stringify({ ...P, shotsAt }, null, 1));
  // summary: matrices used, how often the frame's matrix differs from the one before, brightness jumps and what changed with them
  const F = P.frames || [];
  const jumps = [];
  for (let i = 1; i < F.length; i++) {
    const a = F[i - 1], b = F[i]; const dl = b.lum?.[1] ?? null, camMoved = a.cam.some((x, j) => Math.abs(x - b.cam[j]) > 0.01);
    if (a.m !== b.m || a.size !== b.size || a.mapW !== b.mapW || (dl != null && dl > 2 && !camMoved)) jumps.push({ t: b.t, dLum: dl, camMoved, m: `${a.m}→${b.m}`, size: `${a.size}→${b.size}`, mapW: `${a.mapW}→${b.mapW}`, auto: b.auto, need: b.need, mPre: b.mPre, full: `${a.full}→${b.full}`, skip: `${a.skip}→${b.skip}`, why: b.why, busy: b.busy, d: b.d });
  }
  result.probe = { frames: F.length, other: P.other, gpu: P.gpu, perf: P.perf, matrices: (P.mats || []).length, matrixChanges: F.slice(1).filter((f, i) => f.m !== F[i].m).length, sizeChanges: F.slice(1).filter((f, i) => f.size !== F[i].size || f.mapW !== F[i].mapW).length, stillJumps: jumps.filter((j) => j.dLum != null && j.dLum > 2 && !j.camMoved).length, acts: P.acts, whyEnd: P.whyEnd, sizes: [...new Set(F.map((f) => `${f.size}/${f.mapW}`))], dirs: [...new Set(F.map((f) => f.d.join(',')))].slice(0, 6), autoNeed: [...new Set(F.map((f) => `${f.auto}/${f.need}`))], jumps: jumps.slice(0, 60), err: P.err };
  blocked.wsDropped = 0; blocked.dcDropped = 0; blocked.wsHosts = {};
  for (const f of page.frames()) { const g = await f.evaluate(() => window.__roGuard || []).catch(() => []); blocked.inPage.push(...g);
    const w = await f.evaluate(() => window.__roWs || null).catch(() => null); if (w) { blocked.wsDropped += w.ws; blocked.dcDropped += w.dc; for (const [h, n] of Object.entries(w.hosts)) blocked.wsHosts[h] = (blocked.wsHosts[h] || 0) + n; } }
  blocked.inPage = blocked.inPage.slice(0, 60); log('BLOCKED WRITES', JSON.stringify({ byHost: blocked.byHost, inPage: blocked.inPage.length, ws: blocked.wsDropped, dc: blocked.dcDropped, wsHosts: blocked.wsHosts, wsRouted: blocked.wsRouted, wsRoutedHosts: blocked.wsRoutedHosts }));
  log('PROBE', JSON.stringify(result.probe).slice(0, 4000));
  await shot(page, 'popup-end');
} catch (e) { result.error = String(e?.message || e).slice(0, 400); log('ERROR', result.error); }
finally { save(); await ctx?.close().catch(() => {}); process.exit(0); } // always end the job (an open browser kept the last run alive)
