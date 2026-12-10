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
const PROBE_S = Number(cfg.seconds || 25);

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
  const lum = (src) => { try { c2.drawImage(src, 0, 0, 64, 36); const d = c2.getImageData(0, 18, 64, 18).data; let s = 0; for (let i = 0; i < d.length; i += 4) s += d[i] * 0.299 + d[i + 1] * 0.587 + d[i + 2] * 0.114; return +(s / (d.length / 4)).toFixed(2); } catch { return null; } };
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
        out.frames.push({ t: Date.now() - out.wall0, ...pre, m: idOf(key(sh.matrix)), size: sh.mapSize.x, mapW: sh.map?.width ?? sh.map?.texture?.image?.width ?? null, d: dir(), ext: [c.left, c.right, c.top, c.bottom, c.near, c.far].map((x) => +(+x).toFixed(1)), full: st?.full, part: st?.part, frm: st?.frames, skip: st?.skipped, why: st?.lastWhy, texel: amb?.light?.texel ?? null, lum: lum(r.domElement) });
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
  // probe + screenshots side by side
  const probe = ed.evaluate(PROBE, PROBE_S);
  const shotsAt = []; const t0 = Date.now();
  while (Date.now() - t0 < PROBE_S * 1000 - 500) { const n = shotsAt.length; await page.screenshot({ path: path.join(OUT, `p${String(n).padStart(3, '0')}.png`) }).catch(() => {}); shotsAt.push(Date.now()); await sleep(400); }
  const P = await probe;
  fs.writeFileSync(path.join(OUT, 'probe.json'), JSON.stringify({ ...P, shotsAt }, null, 1));
  // summary: matrices used, how often the frame's matrix differs from the one before, brightness jumps and what changed with them
  const F = P.frames || [];
  const jumps = [];
  for (let i = 1; i < F.length; i++) {
    const a = F[i - 1], b = F[i]; const dl = a.lum != null && b.lum != null ? +(b.lum - a.lum).toFixed(2) : null;
    if (a.m !== b.m || a.size !== b.size || a.mapW !== b.mapW || (dl != null && Math.abs(dl) > 1.5)) jumps.push({ t: b.t, dLum: dl, m: `${a.m}→${b.m}`, size: `${a.size}→${b.size}`, mapW: `${a.mapW}→${b.mapW}`, auto: b.auto, need: b.need, mPre: b.mPre, full: `${a.full}→${b.full}`, skip: `${a.skip}→${b.skip}`, why: b.why, busy: b.busy, d: b.d });
  }
  result.probe = { frames: F.length, other: P.other, gpu: P.gpu, perf: P.perf, matrices: (P.mats || []).length, matrixChanges: F.slice(1).filter((f, i) => f.m !== F[i].m).length, sizeChanges: F.slice(1).filter((f, i) => f.size !== F[i].size || f.mapW !== F[i].mapW).length, lumJumps: jumps.filter((j) => j.dLum != null && Math.abs(j.dLum) > 1.5).length, whyEnd: P.whyEnd, sizes: [...new Set(F.map((f) => `${f.size}/${f.mapW}`))], dirs: [...new Set(F.map((f) => f.d.join(',')))].slice(0, 6), autoNeed: [...new Set(F.map((f) => `${f.auto}/${f.need}`))], jumps: jumps.slice(0, 40), err: P.err };
  log('PROBE', JSON.stringify(result.probe).slice(0, 4000));
  await shot(page, 'popup-end');
} catch (e) { result.error = String(e?.message || e).slice(0, 400); log('ERROR', result.error); }
finally { save(); await ctx?.close().catch(() => {}); process.exit(0); } // always end the job (an open browser kept the last run alive)
