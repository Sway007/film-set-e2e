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
const CATS = ['cc', 'gpu', 'viz', 'disabled-by-default-cc.debug', 'disabled-by-default-gpu.service', 'memory', 'disabled-by-default-memory-infra', 'blink.user_timing'].join(',');
const SIGNAL = /OutOfMemory|OOM|Evict|MemoryPressure|ContextLost|LoseContext|Checkerboard|NotEnoughMemory|OverBudget|ReduceMemory|PurgeMemory|SetMemoryPolicy|DidLoseLayerTreeFrameSink/i;

const url = () => CANVAS.startsWith('view:') ? `https://${FE}/tapflow/view/${CANVAS.slice(5)}?bff_env=${BFF}&perf=1` : `https://${FE}/p/${CANVAS}?t=c&bff_env=${BFF}&perf=1`;

/** One pass: open the canvas, hold still, measure. block = abort every CineMap request (no 3D). */
async function pass(name, block) {
  const { ctx, page } = await launch(process.env.BROWSER || 'chromium', { args: (process.env.CHROME_ARGS || '').split(/\s+/).filter(Boolean) });
  const out = { name, block, chromeArgs: process.env.CHROME_ARGS || '' };
  try {
    // contexts in every frame (iframes included): WebGL / WebGPU made, lost
    await ctx.addInitScript(() => {
      const top = window === window.top;
      const send = (k) => { try { (top ? window : window.top).postMessage({ __tiles: k }, '*'); } catch {} };
      if (top) { window.__tiles = { webgl: 0, webgpu: 0, glLost: 0, gpuLost: 0, lost: [] }; addEventListener('message', (e) => { const k = e.data?.__tiles; if (k && k in window.__tiles) window.__tiles[k]++; if (e.data?.__lost && window.__tiles.lost.length < 10) window.__tiles.lost.push(e.data.__lost); }); }
      const where = () => { try { return location.host.split('.')[0] + (top ? ' top' : ' frame'); } catch { return '?'; } };
      const gc = HTMLCanvasElement.prototype.getContext;
      HTMLCanvasElement.prototype.getContext = function (type, ...a) { const c = gc.call(this, type, ...a); if (c && !this.__t) { if (/webgl/.test(type)) { this.__t = 1; send('webgl'); this.addEventListener('webglcontextlost', () => send('glLost')); } else if (type === 'webgpu') { this.__t = 1; send('webgpu'); try { (top ? window : window.top).postMessage({ __lost: { at: Math.round(performance.now()), where: where(), reason: 'webgpu-context-made', msg: `${this.width}x${this.height}` } }, '*'); } catch {} } } return c; };
      if (window.OffscreenCanvas) { const og = OffscreenCanvas.prototype.getContext; OffscreenCanvas.prototype.getContext = function (type, ...a) { const c = og.call(this, type, ...a); if (c && !this.__t && /webgl|webgpu/.test(type)) { this.__t = 1; send(type === 'webgpu' ? 'webgpu' : 'webgl'); } return c; }; }
      const rd = window.GPUAdapter?.prototype?.requestDevice;
      if (rd) window.GPUAdapter.prototype.requestDevice = async function (...a) { const d = await rd.apply(this, a); d.lost?.then((info) => { send('gpuLost'); try { (top ? window : window.top).postMessage({ __lost: { at: Math.round(performance.now()), where: where(), reason: String(info?.reason ?? ''), msg: String(info?.message ?? '').slice(0, 120) } }, '*'); } catch {} }); return d; };
    });
    await ctx.addInitScript(() => { try { localStorage.setItem('tap_canvas_perf', '1'); } catch {} }); // the FE perf hook survives the mode switch's navigation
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
    const tr = { events: 0, byName: {}, signals: {}, tileMem: [], pname: {}, dumps: [], marks: [] };
    browserCdp.on('Tracing.dataCollected', ({ value }) => {
      for (const e of value) {
        tr.events++;
        const n = e.name || '';
        if (e.ph === 'M' && n === 'process_name') tr.pname[e.pid] = e.args?.name;
        if (n.startsWith('tiles-') && e.ts) tr.marks.push({ ts: e.ts / 1000, n });
        // memory-infra dumps: per process, MB per top-level allocator (gpu, shared_image, skia, dawn, cc, partition_alloc, v8, ...)
        if (e.ph === 'v' && e.args?.dumps?.allocators) {
          const al = e.args.dumps.allocators; const by = {};
          const size = (x) => { const v = x?.attrs?.size?.value; return v ? parseInt(v, 16) : 0; };
          for (const [name, x] of Object.entries(al)) { const seg = name.split('/'); if (seg.length === 1) by[seg[0]] = Math.max(by[seg[0]] || 0, size(x)); else if (seg.length === 2 && !(seg[0] in al)) by[seg[0] + '*'] = (by[seg[0] + '*'] || 0) + size(x); }
          tr.dumps.push({ ts: e.ts / 1000, pid: e.pid, by });
        }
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
    try { await browserCdp.send('Tracing.start', { transferMode: 'ReportEvents', traceConfig: { includedCategories: CATS.split(','), memoryDumpConfig: { triggers: [{ mode: 'light', periodic_interval_ms: 2000 }] } } }); traced = true; } catch (e) { out.traceError = String(e?.message || e).slice(0, 120); }

    // every compositor frame of the page, as small grey grids
    const cdp = await ctx.newCDPSession(page);
    if (process.env.MODE === 'a-slow') { const r = Math.max(1, Number(process.env.THROTTLE || 4)); await cdp.send('Emulation.setCPUThrottlingRate', { rate: r }).catch(() => {}); out.cpuThrottle = r; }
    const meter = await ctx.newPage(); await meter.setContent('<canvas id=c></canvas>');
    const vp = page.viewportSize();
    const raw = [];
    cdp.on('Page.screencastFrame', (f) => { cdp.send('Page.screencastFrameAck', { sessionId: f.sessionId }).catch(() => {}); if (raw.length < 12000) raw.push({ t: f.metadata.timestamp * 1000, data: f.data }); });
    await page.bringToFront();
    await cdp.send('Page.startScreencast', { format: 'jpeg', quality: 60, maxWidth: 800, maxHeight: 500, everyNthFrame: 1 });
    const pane = await page.evaluate(() => { const r = document.querySelector('.react-flow')?.getBoundingClientRect(); return r ? { x: r.x, y: r.y, w: r.width, h: r.height } : { x: 0, y: 0, w: innerWidth, h: innerHeight }; });
    // Ethan 12-02: it blinks while a node is dragged, zoomed out to about a third, not every time. Per zoom level: drags from
    // points spread over the pane (a point on a node drags the node, on empty canvas it pans: told apart by the viewport
    // transform), each out and back so the canvas ends where it started. A memory dump every 2 s.
    const vt = () => page.evaluate(() => { const v = document.querySelector('.react-flow__viewport'); const m = v && getComputedStyle(v).transform; if (!m || m === 'none') return null; const a = new DOMMatrix(m); return { k: +a.a.toFixed(3), x: Math.round(a.e), y: Math.round(a.f) }; }).catch(() => null);
    const cx = pane.x + pane.w / 2, cy = pane.y + pane.h / 2;
    // The FE's perf hook (?perf=1 → window.__TAP_CANVAS_PERF__, canvas-v2 core/perf/canvas-perf-probe.tsx): exact zoom,
    // a real node under the mouse, its position to check the drag moved it. Per zoom level: an idle layer-tree sample, then
    // drags of real nodes, one of them held still mid-drag for a layer-tree sample. A "huge" layer draws content and covers
    // more than 10 viewports: the FE's own notes (brain/knowledge/architecture/large-canvas-camera-cost.md) tie those to
    // Chrome's tile budget running out and the canvas going gray / blank in bands.
    // The canvas mode is an account setting: the button reads "Agent Canvas" when the classic (React Flow, no WebGPU) canvas is
    // on. Ethan's canvas runs the Agent canvas (the button reads 经典画布 / Classic Canvas): switch to it first.
    for (const label of [/^Agent Canvas$/, /^Agent 画布$/]) { const b = page.getByRole('button', { name: label }); if (await b.count().catch(() => 0)) { log(name, 'switching to the Agent canvas'); out.switchedMode = true; await b.first().click().catch(() => {}); await sleep(8000); await page.goto(url(), { waitUntil: 'domcontentloaded', timeout: 120000 }); await sleep(25000); await dismiss(page); break; } }
    const P = (fn, arg) => page.evaluate(({ fn, arg }) => { const p = window.__TAP_CANVAS_PERF__; if (!p) return null; return p[fn](arg); }, { fn, arg }).catch(() => null);
    for (let i = 0; i < 30 && !(await P('gpuReady')); i++) await sleep(1000);
    out.gpuReady = !!(await P('gpuReady')); out.perfHook = !!(await page.evaluate(() => !!window.__TAP_CANVAS_PERF__).catch(() => false));
    const vpArea = vp.width * vp.height;
    const layerSample = async (tag) => {
      try {
        const got = new Promise((res) => { const h = (e) => { if (e.layers) { cdp.off('LayerTree.layerTreeDidChange', h); res(e.layers); } }; cdp.on('LayerTree.layerTreeDidChange', h); setTimeout(() => res(null), 3000); });
        await cdp.send('LayerTree.enable'); const layers = await got; await cdp.send('LayerTree.disable').catch(() => {});
        if (!layers) return { tag, error: 'no layer tree' };
        const drawing = layers.filter((l) => l.drawsContent);
        const huge = drawing.filter((l) => l.width * l.height > 10 * vpArea).sort((x, y) => y.width * y.height - x.width * x.height);
        const top = [];
        for (const l of huge.slice(0, 4)) {
          let who = l.backendNodeId ? '' : 'no-dom';
          if (l.backendNodeId) { try {
            const { object } = await cdp.send('DOM.resolveNode', { backendNodeId: l.backendNodeId });
            const r = await cdp.send('Runtime.callFunctionOn', { objectId: object.objectId, returnByValue: true, functionDeclaration: `function () {
              const d = (e) => e ? (e.localName + (e.id ? '#' + e.id : '') + (e.getAttribute && e.getAttribute('data-testid') ? '[' + e.getAttribute('data-testid') + ']' : '') + (e.getAttribute && e.getAttribute('class') ? '.' + String(e.getAttribute('class')).trim().split(/\\s+/).slice(0, 3).join('.') : '')) : '';
              const chain = []; let e = this; for (let i = 0; e && i < 6; i++, e = e.parentElement) chain.push(d(e));
              const b = this.getBBox ? (() => { try { const x = this.getBBox(); return Math.round(x.width) + 'x' + Math.round(x.height); } catch { return ''; } })() : '';
              return (this.getAttribute && this.getAttribute('mask') ? 'mask=' + this.getAttribute('mask').slice(0, 40) + ' ' : '') + 'kids=' + this.childElementCount + ' bbox=' + b + ' < ' + chain.join(' < ');
            }` });
            who = String(r.result?.value || '').slice(0, 400);
          } catch (e) { who = 'dom? ' + String(e?.message || e).slice(0, 60); } }
          top.push(`${Math.round(l.width * l.height / vpArea)}vp ${Math.round(l.width)}x${Math.round(l.height)} ${who}`);
        }
        return { tag, layers: layers.length, drawing: drawing.length, huge: huge.length, hugeVp: Math.round(huge.reduce((t, l) => t + l.width * l.height, 0) / vpArea), drawingVp: Math.round(drawing.reduce((t, l) => t + l.width * l.height, 0) / vpArea), top };
      } catch (e) { return { tag, error: String(e?.message || e).slice(0, 100) }; }
    };
    await cdp.send('DOM.enable').catch(() => {});
    const pageNow = () => page.evaluate(() => performance.timeOrigin + performance.now());
    const drags = []; const dumpTimes = []; out.layers = [];
    const ZOOMS = (process.env.ZOOMS || '0.3,0.2,0.45').split(',').map(Number).filter((z) => z > 0);
    const PER = Math.max(4, Math.round(HOLD_S / 2));
    out.zooms = [];
    await P('fitView'); await sleep(1500);
    const fit = await P('getViewport');
    for (const z of ZOOMS) {
      const pr = await P('paneRect') || { left: pane.x, top: pane.y, width: pane.w, height: pane.h };
      // keep the view's centre while changing zoom
      const v0 = await P('getViewport') || fit || { x: 0, y: 0, zoom: 1 };
      const fcx = (pr.width / 2 - v0.x) / v0.zoom, fcy = (pr.height / 2 - v0.y) / v0.zoom;
      await P('setViewport', { x: pr.width / 2 - fcx * z, y: pr.height / 2 - fcy * z, zoom: z }); await sleep(2500);
      const v1 = await P('getViewport'); const c = await P('counts');
      out.zooms.push({ want: z, got: v1 ? +v1.zoom.toFixed(3) : null, fitZoom: fit ? +fit.zoom.toFixed(3) : null, counts: c });
      await page.evaluate((z) => performance.mark('tiles-zoom-' + z), z).catch(() => {});
      await shot(page, `${name}-zoom-${z}`);
      out.layers.push(await layerSample(`idle@${z}`));
      for (let d = 0; d < PER; d++) {
        const qx = pr.left + pr.width * (0.15 + 0.7 * ((d * 41 + Math.round(z * 100) * 13) % 100) / 100), qy = pr.top + pr.height * (0.15 + 0.7 * ((d * 67 + Math.round(z * 100) * 37) % 100) / 100);
        const node = await page.evaluate(({ x, y }) => window.__TAP_CANVAS_PERF__?.nodeCenterNear(x, y) ?? null, { x: qx, y: qy }).catch(() => null);
        if (!node || node.y < pr.top + 90 || node.y > pr.top + pr.height - 140 || node.x < pr.left + 40 || node.x > pr.left + pr.width - 60) continue; // clear of the top bar, the input bar and the edges
        const c0 = await P('counts');
        const p0 = await page.evaluate((id) => window.__TAP_CANVAS_PERF__?.nodePosition(id) ?? null, node.id).catch(() => null);
        const dx = 90 + (d % 3) * 40, dy = (d % 2 ? 1 : -1) * 50;
        await page.mouse.move(node.x, node.y); await page.mouse.down(); const t0d = await pageNow();
        await page.mouse.move(node.x + dx, node.y + dy, { steps: 18 });
        if (d === 2) out.layers.push(await layerSample(`drag@${z}`)); else await sleep(250);
        const p1 = await page.evaluate((id) => window.__TAP_CANVAS_PERF__?.nodePosition(id) ?? null, node.id).catch(() => null);
        await page.mouse.move(node.x, node.y, { steps: 18 }); await page.mouse.up(); const t1d = await pageNow();
        const moved = !!(p0 && p1 && (Math.abs(p0.x - p1.x) > 1 || Math.abs(p0.y - p1.y) > 1));
        await sleep(300); const c1 = await P('counts');
        if (c0 && c1 && (c1.nodes > c0.nodes || c1.edges > c0.edges)) { out.created = out.created || []; out.created.push({ z, d, nodes: c1.nodes - c0.nodes, edges: c1.edges - c0.edges, id: node.id.slice(0, 6) }); await page.keyboard.press('Meta+z').catch(() => {}); await sleep(800); }
        drags.push({ z, t0: t0d, t1: t1d, kind: moved ? 'node' : 'other' });
        await sleep(600);
      }
      out.layers.push(await layerSample(`after@${z}`));
    }
    out.drags = { node: drags.filter((d) => d.kind === 'node').length, pan: drags.filter((d) => d.kind === 'pan').length };
    out.dumpRequests = { ok: dumpTimes.filter((x) => x === 1).length, failed: dumpTimes.filter((x) => x !== 1).length };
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
        const cs = Math.round(cell * s), x0 = Math.round(p.x * s), y0 = Math.round(p.y * s), cols = Math.floor(Math.min(p.w * s, img.naturalWidth - x0) / cs), rows = Math.floor(Math.min(p.h * s, img.naturalHeight - y0) / cs);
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
      const g = grids[i]; if (grids[i - 1].v.length !== g.v.length) continue;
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
    const inDrag = (t) => { const d = drags.find((x) => t >= x.t0 - 100 && t <= x.t1 + 500); return d ? `${d.kind}@${d.z}` : 'idle'; };
    for (const p of patches) p.during = inDrag(grids[0].t + p.ms);
    out.blinkDuring = patches.reduce((a, p) => ((a[p.during] = (a[p.during] || 0) + 1), a), {});
    // GPU process memory over the run: MB per allocator at first / max / last dump, and during drags vs idle
    const gpuPid = Object.entries(tr.pname).find(([, n]) => /gpu/i.test(n || ''))?.[0];
    const mb = (b) => Math.round(b / 1048576);
    const series = (pid) => tr.dumps.filter((d) => String(d.pid) === String(pid));
    const summ = (pid) => { const s = series(pid); if (!s.length) return null; const keys = new Set(s.flatMap((d) => Object.keys(d.by))); const o = {}; for (const k of keys) { const v = s.map((d) => d.by[k] || 0); const mx = Math.max(...v); if (mx < 4 * 1048576) continue; o[k] = `${mb(v[0])}→max ${mb(mx)}→${mb(v.at(-1))}`; } return { dumps: s.length, mb: o }; };
    out.gpuProcess = gpuPid ? summ(gpuPid) : { note: 'no GPU process dumps', processes: Object.values(tr.pname).slice(0, 12) };
    out.renderers = Object.entries(tr.pname).filter(([, n]) => /renderer/i.test(n || '')).map(([pid]) => summ(pid)).filter(Boolean).slice(0, 6);
    { const fs = await import('node:fs'); const path = await import('node:path'); const { OUT } = await import('./lib.mjs'); const dir = path.join(OUT, `${name}-blinks`); fs.mkdirSync(dir, { recursive: true });
      [...blinkFrames].slice(0, 25).forEach((i, n) => { for (const [j, tag] of [[i - 1, 'a'], [i, 'b'], [i + 1, 'c']]) if (raw[j]) fs.writeFileSync(path.join(dir, `${String(n).padStart(2, '0')}-${tag}.jpg`), Buffer.from(raw[j].data, 'base64')); }); }
    if (gpuPid) { const m0 = tr.marks[0]?.ts ?? 0; out.gpuSeries = series(gpuPid).filter((_, i, a) => a.length <= 40 || i % Math.ceil(a.length / 40) === 0).map((d) => { const ph = [...tr.marks].reverse().find((m) => m.ts <= d.ts)?.n || 'before'; return `${Math.round((d.ts - m0) / 1000)}s ${ph} gpu ${mb(d.by.gpu || 0)} iosurface ${mb(d.by.iosurface || 0)} skia ${mb(d.by.skia || 0)}`; }); }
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
  result.withoutCinemap = /^a/.test(process.env.MODE || '') ? { skipped: true, blinkFrames: 0 } : await pass('B-no3d', true);
  const a = result.withCinemap, b = result.withoutCinemap;
  result.verdict = a.error || b.error ? 'incomplete'
    : a.blinkFrames > 0 && b.blinkFrames === 0 ? (Object.keys(a.trace?.signals || {}).length ? 'blinks only with 3D, tile memory signals in A: GPU memory' : 'blinks only with 3D (no memory signal caught in the trace)')
      : a.blinkFrames === 0 && b.blinkFrames === 0 ? 'no blinks in either pass (not reproduced on this Mac)'
        : 'blinks without 3D too: not (only) GPU memory';
  log('verdict', result.verdict);
} catch (e) { result.error = String(e?.message || e).slice(0, 300); log('ERROR', result.error); }
finally { save(); }
