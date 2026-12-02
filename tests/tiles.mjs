// Ethan 12-02: on a busy canvas (several film set cards with live 3D, video thumbnails, many edges) rectangular patches of the
// canvas blink empty for a frame — the edges and icons inside the patch vanish, the rest of the page stays. Rectangular patches
// that drop out and come back look like Chrome's compositor tiles being evicted / not rastered in time (GPU tile memory budget).
// Question: is it GPU memory? The test opens the same canvas twice:
//   A  as is (the film set cards load CineMap: WebGL / WebGPU in iframes)
//   B  with every CineMap request blocked (no 3D at all; edges, icons, images only)
// and in each pass, for HOLD_S seconds of a still view plus a few mouse moves, records every compositor frame (CDP screencast)
// and counts "blinks": 48 px cells whose content (contrast) collapses to the plain background in one frame while the frames
// before and after both have it. Meanwhile a Chrome trace (cc / gpu / viz categories) is folded for tile-memory signals, and
// an init script in every frame counts WebGL / WebGPU contexts created and lost.
// If A blinks and B does not, and A shows tile memory running out, the 3D cards are taking the GPU memory the tiles need.
// Prints only counts (public repo); nothing of the canvas is saved but the usual screenshots on this Mac.
//
// CANVAS_ID: a canvas id (opened as /p/<id>?t=c) or view:<id> (opened as /tapflow/view/<id>, a shared view).
import { FE, BFF, launch, signIn, dismiss, sleep, log, result, save, shot } from './lib.mjs';

const CANVAS = process.env.CANVAS_ID || '';
const HOLD_S = Math.max(10, Math.min(120, Number(process.env.CYCLES || 6) * 5)); // the workflow's `cycles` input × 5 s
const CM_HOST = /^(pr-\d+\.cinemap\.space|cinemap\.tapnow\.ai|.*cinemaptapnow.*\.vercel\.app)$/;
const CATS = ['cc', 'gpu', 'viz', 'disabled-by-default-cc.debug', 'disabled-by-default-gpu.service', 'memory'].join(',');
const SIGNAL = /OutOfMemory|OOM|Evict|MemoryPressure|ContextLost|LoseContext|Checkerboard|NotEnoughMemory|OverBudget|ReduceMemory|PurgeMemory|SetMemoryPolicy|DidLoseLayerTreeFrameSink/i;

const url = () => CANVAS.startsWith('view:') ? `https://${FE}/tapflow/view/${CANVAS.slice(5)}?bff_env=${BFF}` : `https://${FE}/p/${CANVAS}?t=c&bff_env=${BFF}`;

/** One pass: open the canvas, hold still, measure. block = abort every CineMap request (no 3D). */
async function pass(name, block) {
  const { ctx, page } = await launch(process.env.BROWSER || 'chromium');
  const out = { name, block };
  try {
    // contexts in every frame (iframes included): WebGL / WebGPU made, lost
    await ctx.addInitScript(() => {
      const top = window === window.top;
      const send = (k) => { try { (top ? window : window.top).postMessage({ __tiles: k }, '*'); } catch {} };
      if (top) { window.__tiles = { webgl: 0, webgpu: 0, glLost: 0, gpuLost: 0 }; addEventListener('message', (e) => { const k = e.data?.__tiles; if (k && k in window.__tiles) window.__tiles[k]++; }); }
      const gc = HTMLCanvasElement.prototype.getContext;
      HTMLCanvasElement.prototype.getContext = function (type, ...a) { const c = gc.call(this, type, ...a); if (c && !this.__t) { if (/webgl/.test(type)) { this.__t = 1; send('webgl'); this.addEventListener('webglcontextlost', () => send('glLost')); } else if (type === 'webgpu') { this.__t = 1; send('webgpu'); } } return c; };
      if (window.OffscreenCanvas) { const og = OffscreenCanvas.prototype.getContext; OffscreenCanvas.prototype.getContext = function (type, ...a) { const c = og.call(this, type, ...a); if (c && !this.__t && /webgl|webgpu/.test(type)) { this.__t = 1; send(type === 'webgpu' ? 'webgpu' : 'webgl'); } return c; }; }
      const rd = window.GPUAdapter?.prototype?.requestDevice;
      if (rd) window.GPUAdapter.prototype.requestDevice = async function (...a) { const d = await rd.apply(this, a); d.lost?.then(() => send('gpuLost')); return d; };
    });
    let blocked = 0;
    if (block) await ctx.route('**/*', (r) => { let h = ''; try { h = new URL(r.request().url()).host; } catch {} if (CM_HOST.test(h)) { blocked++; return r.abort(); } return r.continue(); });

    await signIn(page);
    // a fresh profile cannot open the CineMap preview without its share cookie (CM_SHARE); only in the 3D pass
    if (!block && process.env.CM_SHARE) { const cm = page.context(); const p2 = await cm.newPage(); await p2.goto(`https://pr-11305.cinemap.space/?_vercel_share=${process.env.CM_SHARE}`, { timeout: 60000 }).catch(() => {}); await p2.close(); }
    const browserCdp = await ctx.browser()?.newBrowserCDPSession?.().catch(() => null) || await ctx.newCDPSession(page);
    try { const info = await browserCdp.send('SystemInfo.getInfo'); const g = info.gpu?.devices?.[0]; out.gpu = g ? `${g.vendorString || ''} ${g.deviceString || ''}`.trim() : null; out.gpuFeatures = Object.fromEntries(Object.entries(info.gpu?.featureStatus || {}).filter(([k]) => /raster|compositing|webgl|webgpu/i.test(k))); } catch (e) { out.gpuInfoError = String(e?.message || e).slice(0, 120); }

    await page.goto(url(), { waitUntil: 'domcontentloaded', timeout: 120000 });
    await sleep(15000);
    const sw = page.getByRole('button', { name: /^Switch to / });
    if (await sw.count().catch(() => 0)) { log(name, 'switching team'); await sw.first().click(); await sleep(15000); }
    await dismiss(page);
    await sleep(20000); // let the cards load their pictures / 3D
    await shot(page, `${name}-start`);
    out.cards = await page.locator('[data-testid="cinemap-world-face"]').count().catch(() => null);
    out.edges = await page.locator('.react-flow__edge').count().catch(() => null);
    out.nodes = await page.locator('.react-flow__node').count().catch(() => null);

    // trace (browser-wide: GPU process and renderers), folded as it streams
    const tr = { events: 0, byName: {}, signals: {}, tileMem: [] };
    browserCdp.on('Tracing.dataCollected', ({ value }) => {
      for (const e of value) {
        tr.events++;
        const n = e.name || '';
        if (SIGNAL.test(n)) tr.signals[n] = (tr.signals[n] || 0) + 1;
        // cc's tile manager reports its memory state in these; keep the numbers only
        if (/AssignGpuMemoryToTiles|PrepareTiles|TileManager/.test(n)) {
          tr.byName[n] = (tr.byName[n] || 0) + 1;
          const a = JSON.stringify(e.args || {});
          if (/had_enough_memory[^,}]*false|"all_tiles_that_need_to_be_rasterized_are_scheduled":false|over_budget|out_of_memory/i.test(a)) tr.signals['tile: not enough memory'] = (tr.signals['tile: not enough memory'] || 0) + 1;
          const m = a.match(/"(?:memory_usage|memory_limit|soft_memory_limit_bytes|hard_memory_limit_bytes|memory_required_bytes|memory_nice_to_have_bytes|memory_allocated_bytes|memory_used_bytes)[^"]*":\s*\{?[^}]*?(\d{6,})/g);
          if (m && tr.tileMem.length < 40) tr.tileMem.push(m.map((s) => s.replace(/[{}"\s]/g, '')).join(' '));
        }
      }
    });
    let traced = false;
    try { await browserCdp.send('Tracing.start', { categories: CATS, transferMode: 'ReportEvents' }); traced = true; } catch (e) { out.traceError = String(e?.message || e).slice(0, 120); }

    // every compositor frame of the page, as small grey grids
    const cdp = await ctx.newCDPSession(page);
    const meter = await ctx.newPage(); await meter.setContent('<canvas id=c></canvas>');
    const vp = page.viewportSize();
    const raw = [];
    cdp.on('Page.screencastFrame', (f) => { cdp.send('Page.screencastFrameAck', { sessionId: f.sessionId }).catch(() => {}); if (raw.length < 3000) raw.push({ t: f.metadata.timestamp * 1000, data: f.data }); });
    await page.bringToFront();
    await cdp.send('Page.startScreencast', { format: 'jpeg', quality: 70, maxWidth: vp.width, maxHeight: vp.height, everyNthFrame: 1 });
    const pane = await page.evaluate(() => { const r = document.querySelector('.react-flow')?.getBoundingClientRect(); return r ? { x: r.x, y: r.y, w: r.width, h: r.height } : { x: 0, y: 0, w: innerWidth, h: innerHeight }; });
    const holdEnd = Date.now() + HOLD_S * 1000;
    let k = 0;
    while (Date.now() < holdEnd) { // still view, the mouse wandering over it now and then (Ethan's recording: hovering, no pan)
      await page.mouse.move(pane.x + pane.w * (0.2 + 0.6 * ((k * 37) % 100) / 100), pane.y + pane.h * (0.2 + 0.6 * ((k * 53) % 100) / 100), { steps: 8 });
      k++; await sleep(1500);
    }
    await cdp.send('Page.stopScreencast');
    if (traced) { const done = new Promise((r) => browserCdp.once('Tracing.tracingComplete', r)); await browserCdp.send('Tracing.end'); await Promise.race([done, sleep(30000)]); }
    page.bringToFront().catch(() => {});

    // frames → per-cell contrast (std of grey), 48 px cells over the canvas pane
    const CELL = 48;
    const grids = [];
    for (const f of raw) {
      const g = await meter.evaluate(async ({ data, p, vw, cell }) => {
        const img = new Image(); img.src = `data:image/jpeg;base64,${data}`; await img.decode();
        const s = img.naturalWidth / vw; const c = document.getElementById('c'); c.width = img.naturalWidth; c.height = img.naturalHeight;
        const x2 = c.getContext('2d', { willReadFrequently: true }); x2.drawImage(img, 0, 0);
        const cs = Math.round(cell * s), x0 = Math.round(p.x * s), y0 = Math.round(p.y * s), cols = Math.floor(p.w * s / cs), rows = Math.floor(p.h * s / cs);
        const d = x2.getImageData(x0, y0, cols * cs, rows * cs).data, W = cols * cs; const out = new Array(cols * rows);
        for (let r = 0; r < rows; r++) for (let q = 0; q < cols; q++) { let n = 0, sum = 0, sq = 0; for (let y = 0; y < cs; y += 3) for (let x = 0; x < cs; x += 3) { const i = ((r * cs + y) * W + q * cs + x) * 4; const v = (d[i] + d[i + 1] + d[i + 2]) / 3; n++; sum += v; sq += v * v; } const m = sum / n; out[r * cols + q] = Math.sqrt(Math.max(0, sq / n - m * m)); }
        return { cols, rows, v: out };
      }, { data: f.data, p: pane, vw: vp.width, cell: CELL });
      grids.push({ t: f.t, ...g });
    }
    await meter.close();
    // a blink: a cell with content (std > 6) before and after, plain (std < 1.5) in between — within 3 frames
    const blinks = []; const blinkFrames = new Set();
    for (let i = 1; i < grids.length - 1; i++) {
      const g = grids[i];
      for (let c = 0; c < g.v.length; c++) {
        if (g.v[c] >= 1.5) continue;
        const before = grids[i - 1].v[c];
        let after = -1; for (let j = i + 1; j <= Math.min(grids.length - 1, i + 3); j++) if (grids[j].v[c] > 6) { after = grids[j].v[c]; break; }
        if (before > 6 && after > 6) { blinks.push({ i, c }); blinkFrames.add(i); }
      }
    }
    // group cells of a frame into patches (bounding box in cells)
    const patches = [];
    for (const i of blinkFrames) { const cs = blinks.filter((b) => b.i === i).map((b) => b.c); const cols = grids[i].cols; const xs = cs.map((c) => c % cols), ys = cs.map((c) => Math.floor(c / cols)); patches.push({ ms: Math.round(grids[i].t - grids[0].t), cells: cs.length, box: `${Math.min(...xs)},${Math.min(...ys)}-${Math.max(...xs)},${Math.max(...ys)}` }); }
    out.frames = grids.length; out.holdS = HOLD_S;
    out.fps = grids.length > 1 ? Math.round((grids.length - 1) / ((grids.at(-1).t - grids[0].t) / 1000)) : 0;
    out.blinkCells = blinks.length; out.blinkFrames = blinkFrames.size; out.patches = patches.slice(0, 30);
    out.contexts = await page.evaluate(() => window.__tiles).catch(() => null);
    out.blockedRequests = blocked;
    out.trace = { events: tr.events, signals: tr.signals, tileManagerEvents: tr.byName, tileMemSamples: tr.tileMem.slice(0, 12) };
    try { const m = await cdp.send('Memory.getDOMCounters'); out.dom = m; } catch {}
    await shot(page, `${name}-end`);
    log(name, JSON.stringify({ frames: out.frames, fps: out.fps, blinkFrames: out.blinkFrames, blinkCells: out.blinkCells, contexts: out.contexts, signals: tr.signals }));
  } catch (e) { out.error = String(e?.message || e).slice(0, 300); log(name, 'ERROR', out.error); await shot(page, `${name}-error`); }
  finally { await ctx.close(); }
  return out;
}

try {
  if (!CANVAS) throw new Error('CANVAS_ID input is required (a canvas id, or view:<id>)');
  // B first would leave CineMap routes blocked in no shared state (each pass is its own browser), order kept A then B
  result.withCinemap = await pass('A-3d', false);
  result.withoutCinemap = await pass('B-no3d', true);
  const a = result.withCinemap, b = result.withoutCinemap;
  result.verdict = a.error || b.error ? 'incomplete'
    : a.blinkFrames > 0 && b.blinkFrames === 0 ? (Object.keys(a.trace?.signals || {}).length ? 'blinks only with 3D, tile memory signals in A: GPU memory' : 'blinks only with 3D (no memory signal caught in the trace)')
      : a.blinkFrames === 0 && b.blinkFrames === 0 ? 'no blinks in either pass (not reproduced on this Mac)'
        : 'blinks without 3D too: not (only) GPU memory';
  log('verdict', result.verdict);
} catch (e) { result.error = String(e?.message || e).slice(0, 300); log('ERROR', result.error); }
finally { save(); }
