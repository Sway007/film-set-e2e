// CM-1342: quick drags on a zoomed-out WebGPU canvas repainted the whole page every frame (sidebar title, Classic Canvas
// button, pile blinked on slower GPUs). Same canvas, same drags, on two front-end builds: A (FE_HOST_B, the build before
// the fix) and B (FE_HOST, the fix). Per pass: paints per frame and how many cover the whole viewport, layerizes,
// checkerboard and tile-memory signals (Chrome's compositor), mask rect remounts and Launchpad width changes (DOM).
// Prints only counts (public repo).
import { BFF, launch, sleep, log, result, save, shot, dismiss } from './lib.mjs';

const CANVAS = process.env.CANVAS_ID || '';
const DRAGS = Math.max(2, Math.min(10, Number(process.env.CYCLES || 4)));
const builds = [
  { name: 'A-before', host: process.env.FE_HOST_B, share: process.env.VERCEL_SHARE_B },
  { name: 'B-fix', host: process.env.FE_HOST, share: process.env.VERCEL_SHARE },
];

async function signInHere(page, host) {
  const needs = async () => /auth-login|\/login/.test(page.url()) || (await page.getByPlaceholder(/Email address/i).count().catch(() => 0)) > 0 || (await page.locator('text=Try Free').count().catch(() => 0)) > 0;
  if (!(await needs())) return;
  log(host, 'signing in');
  const tf = page.locator('text=Try Free'); if (await tf.count().catch(() => 0)) { await tf.last().click(); await sleep(3000); }
  await page.getByPlaceholder(/Email address/i).fill(process.env.T_USER, { timeout: 60000 });
  await page.getByRole('button', { name: /^Continue$/ }).click();
  await page.locator('input[type=password]').first().waitFor({ timeout: 60000 });
  await page.locator('input[type=password]').first().fill(process.env.T_PASS);
  await page.keyboard.press('Enter'); await sleep(12000);
}

async function pass(b) {
  const out = { name: b.name, host: b.host };
  const { ctx, page } = await launch(process.env.BROWSER || 'chromium');
  try {
    await ctx.addInitScript(() => { try { localStorage.setItem('tap_canvas_perf', '1'); localStorage.setItem('tap_canvas_renderer', 'webgpu'); } catch {} });
    await ctx.addInitScript(() => {
      window.__m = { maskRect: 0, shellW: 0, nodeMount: 0 };
      const start = () => new MutationObserver((list) => { for (const m of list) for (const n of [...m.addedNodes, ...m.removedNodes]) { if (n.nodeType !== 1) continue; if (n.localName === 'rect' && m.target.localName === 'mask') window.__m.maskRect++; if (n.classList?.contains('react-flow__node')) window.__m.nodeMount++; } }).observe(document.documentElement, { childList: true, subtree: true });
      if (document.documentElement) start(); else addEventListener('DOMContentLoaded', start);
      let lw = -1; const tick = () => { const sh = document.querySelector('[data-testid="canvas-launchpad-shell"]'); const w = sh ? Math.round(sh.getBoundingClientRect().width) : -1; if (window.__on && w !== lw) window.__m.shellW++; lw = w; requestAnimationFrame(tick); }; requestAnimationFrame(tick);
    });
    const url = `https://${b.host}/p/${CANVAS}?t=c&bff_env=${BFF}&renderer=webgpu`;
    if (process.env.CM_SHARE) await page.goto(`https://pr-11305.cinemap.space/?_vercel_share=${process.env.CM_SHARE}`, { timeout: 60000 }).catch(() => {});
    await page.goto(`https://${b.host}/?_vercel_share=${b.share}`, { timeout: 120000, waitUntil: 'domcontentloaded' });
    await page.goto(url, { timeout: 120000, waitUntil: 'domcontentloaded' }); await sleep(15000);
    await signInHere(page, b.host);
    if (!/\/p\//.test(page.url())) await page.goto(url, { timeout: 120000, waitUntil: 'domcontentloaded' });
    await sleep(10000);
    for (const label of [/^Agent Canvas$/, /^Agent 画布$/]) { const x = page.getByRole('button', { name: label }); if (await x.count().catch(() => 0)) { out.switchedMode = true; await x.first().click().catch(() => {}); await sleep(8000); await page.goto(url, { timeout: 120000, waitUntil: 'domcontentloaded' }); await sleep(20000); break; } }
    if (/\/canvas\//.test(page.url())) { const x = page.getByRole('button', { name: 'Switch canvas' }); if (await x.count().catch(() => 0)) { out.switchedMode = true; await x.first().click(); await sleep(15000); } }
    await dismiss(page);
    const P = (fn, ...a) => page.evaluate(({ fn, a }) => window.__TAP_CANVAS_PERF__?.[fn]?.(...a) ?? null, { fn, a }).catch(() => null);
    for (let i = 0; i < 60 && !(await P('gpuReady')); i++) await sleep(1000);
    out.gpuReady = !!(await P('gpuReady'));
    if (!out.gpuReady) { out.diag = await page.evaluate(() => ({ url: location.pathname.slice(0, 40), hook: !!window.__TAP_CANVAS_PERF__, rt: window.__TAP_CANVAS_PERF__?.gpuRuntime ?? null, attr: document.documentElement.getAttribute('data-canvas-webgpu'), gpu: !!navigator.gpu, btns: [...document.querySelectorAll('button')].map((e) => (e.innerText || '').trim()).filter((t) => /Canvas|画布/.test(t)).slice(0, 5) })).catch((e) => String(e)); await shot(page, `${b.name}-nogpu`); throw new Error('WebGPU canvas not ready ' + JSON.stringify(out.diag)); }
    const pr = await P('paneRect'); await P('fitView'); await sleep(1500);
    const v0 = await P('getViewport'); const z = 0.28; const fcx = (pr.width / 2 - v0.x) / v0.zoom, fcy = (pr.height / 2 - v0.y) / v0.zoom;
    await P('setViewport', { x: pr.width / 2 - fcx * z, y: pr.height / 2 - fcy * z, zoom: z }); await sleep(3000);
    await shot(page, `${b.name}-start`);
    // real nodes clear of the bars, spread over the pane
    const targets = [];
    for (let gx = 0.3; gx <= 0.8; gx += 0.25) for (let gy = 0.3; gy <= 0.7; gy += 0.2) {
      const n = await P('nodeCenterNear', pr.left + pr.width * gx, pr.top + pr.height * gy);
      if (n && n.y > pr.top + 90 && n.y < pr.top + pr.height - 140 && n.x > pr.left + 40 && n.x < pr.left + pr.width - 60 && !targets.find((t) => t.id === n.id)) targets.push(n);
    }
    out.targets = targets.length;
    const cdp = await ctx.newCDPSession(page); const cnt = {}; let frames = 0; const paintsBig = { n: 0 }; let paints = 0;
    cdp.on('Tracing.dataCollected', ({ value }) => { for (const e of value) { const n = e.name || ''; if (n === 'DrawFrame') frames++; if (n === 'Paint') { paints++; const c = e.args?.data?.clip; if (c && (c[2] - c[0]) * (c[5] - c[1]) > 600 * 400) paintsBig.n++; } if (/Layerize|checkerboard|AppendQuads/i.test(n)) cnt[n] = (cnt[n] || 0) + 1; if (/AssignGpuMemoryToTiles|TileManager/.test(n) && /had_enough_memory[^,}]*false|over_budget|out_of_memory/i.test(JSON.stringify(e.args || {}))) cnt['tile memory short'] = (cnt['tile memory short'] || 0) + 1; } });
    const done = new Promise((r) => cdp.once('Tracing.tracingComplete', r));
    await page.evaluate(() => { for (const k of Object.keys(window.__m)) window.__m[k] = 0; window.__on = true; });
    await cdp.send('Tracing.start', { transferMode: 'ReportEvents', traceConfig: { includedCategories: ['devtools.timeline', 'disabled-by-default-devtools.timeline', 'cc', 'disabled-by-default-cc.debug', 'viz'] } });
    for (let r = 0; r < DRAGS; r++) for (const n of targets) {
      await page.mouse.move(n.x, n.y); await page.mouse.down();
      for (let k = 1; k <= 8; k++) await page.mouse.move(n.x + k * 25, n.y + (k % 2 ? 30 : -30), { steps: 1 });
      for (let k = 7; k >= 0; k--) await page.mouse.move(n.x + k * 25, n.y, { steps: 1 });
      await page.mouse.up(); await sleep(120);
    }
    await sleep(800);
    await cdp.send('Tracing.end'); await Promise.race([done, sleep(30000)]);
    const m = await page.evaluate(() => { window.__on = false; return window.__m; });
    Object.assign(out, { drags: DRAGS * targets.length, frames, paints, paintsPerFrame: frames ? +(paints / frames).toFixed(2) : null, bigPaints: paintsBig.n, bigPaintsPerFrame: frames ? +(paintsBig.n / frames).toFixed(2) : null, signals: cnt, maskRectAddRemove: m.maskRect, nodeMountUnmount: m.nodeMount, launchpadWidthChanges: m.shellW });
    log(b.name, JSON.stringify(out));
  } catch (e) { out.error = String(e?.message || e).slice(0, 200); log(b.name, 'ERROR', out.error); }
  finally { await ctx.close(); }
  return out;
}

try {
  if (!CANVAS || !builds[0].host || !builds[1].host) throw new Error('CANVAS_ID, FE_HOST and FE_HOST_B are required');
  result.before = await pass(builds[0]);
  result.fix = await pass(builds[1]);
} catch (e) { result.error = String(e?.message || e).slice(0, 200); log('ERROR', result.error); }
finally { save(); }
