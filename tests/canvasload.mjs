// Sway 11-28 (Ethan's report: a canvas with many shot clips gets laggy): what on the canvas page actually costs. Opens CANVAS_ID,
// then for each view (as loaded, then fit to screen with F) samples for PLAY_SECONDS:
//   - <video> elements: on the page, playing, with a decoded frame, preload=auto; poster images shown / failed to load;
//   - iframes: all, CineMap ones by kind (clip render = render=clips, node viewer = embed=node, other), and hidden or not;
//   - the page's rAF rate (p50 / p95 / frames over 50 ms), long tasks, JS heap; each CineMap frame's own rAF rate and long tasks;
//   - video bytes fetched while sampling.
// Then, as a check of cause, the same sample with every CineMap iframe hidden (display:none: Chromium stops drawing them).
// Only numbers and short labels are printed (public repo); screenshots stay on the Mac.
import { FE, BFF, OUT, launch, dismiss, sleep, log, result, save, shot, centreNode, focusBySearch } from './lib.mjs';

let CANVAS = process.env.CANVAS_ID; const CLONE_PREFIX = /^[0-9a-f]{8}$/.test(CANVAS || '') ? CANVAS : ''; if (CLONE_PREFIX) CANVAS = ''; // 8 hex: reuse that earlier clone of this Mac
const SHARE_URL = process.env.SHARE_URL || '';
const AGENTBUILD = process.env.MODE === 'agentbuild';
if (!CANVAS && !SHARE_URL && !(AGENTBUILD && CLONE_PREFIX)) throw new Error('CANVAS_ID or SHARE_URL input is required');
const cloneIds = { src: new Set(), copy: new Set() };
const LOCKED = process.env.MODE === 'locked';
const SECONDS = Math.max(6, Number(process.env.PLAY_SECONDS || 20));

const { ctx, page } = await launch();
// Sway 12-01 (run 176: agent gateway 401 from a dead agent env kept in this Mac's profile): agentbuild starts with no agent-env cookie left
// over; the canvas URL's agent_env sets the new one. Only counts are printed.
if (AGENTBUILD) { const old = (await ctx.cookies()).filter((c) => c.name === 'tapnow-agent-env'); for (const c of old) await ctx.clearCookies({ name: c.name, domain: c.domain }).catch(() => {}); result.agentEnvCookiesCleared = old.length; console.log('agent-env cookies cleared', old.length); }
// Every node stamped data.cinemap, as the canvas's overview answers carry them (latest answer wins).
const cmNodes = { list: [] };
page.on('response', async (r) => { if (!/\/canvases\/[^/]+\/overview/.test(r.url())) return; try { const d = await r.json(); const out = []; const walk = (o) => { if (Array.isArray(o)) o.forEach(walk); else if (o && typeof o === 'object') { if (o.data?.cinemap && (o.id || o.node_id)) out.push(o); if (o.id && o.type && o.position) all.push(o); Object.values(o).forEach(walk); } }; const all = []; walk(d); if (out.length) { cmNodes.list = out; cmNodes.first ||= out; cmNodes.all = all; } } catch {} });
// Sway 12-01 (CM-1025 #11832 / #2313 regression): in locked mode, every CineMap job / world read the page makes through the BFF, as
// field names, statuses and counts only (is there an `unfinished`?), and the headers of one BFF call to repeat the reads ourselves.
const ufReads = []; let bffHdr = null;
if (LOCKED) page.on('response', async (r) => { const u = r.url(); let x; try { x = new URL(u); } catch { return; } if (x.host !== FE || !/^\/api\//.test(x.pathname)) return;
  if (!bffHdr && /\/api\/bff\//.test(x.pathname)) { try { bffHdr = await r.request().allHeaders(); } catch {} }
  const jm = /\/external-apps\/cinemap\/(jobs|worlds)\/[0-9a-zA-Z_-]+(\?|$)/.exec(x.pathname + (x.search ? '?' : '')); if (!jm || r.request().method() !== 'GET' || ufReads.length >= 30) return;
  let d = null; try { d = await r.json(); } catch {} ufReads.push({ via: 'page', ...ufShape(jm[1], r.status(), d) }); });
const ufShape = (what, status, d) => { const w = d?.data ?? d; const o = { what, http: status };
  if (w && typeof w === 'object') { o.keys = Object.keys(w).filter((k) => /^[\w-]{1,32}$/.test(k)).slice(0, 40); o.status = typeof w.status === 'string' ? w.status.slice(0, 20) : null; o.errorCode = typeof w.error_code === 'string' ? w.error_code.slice(0, 30) : w.error_code ?? null;
    o.resultKeys = w.result && typeof w.result === 'object' ? Object.keys(w.result).filter((k) => /^[\w-]{1,32}$/.test(k)).slice(0, 20) : null; o.shots = Array.isArray(w.result?.shots) ? w.result.shots.length : Array.isArray(w.shots) ? w.shots.length : null;
    o.unfinished = 'unfinished' in w || (w.result && typeof w.result === 'object' && 'unfinished' in w.result); o.code = typeof w.code === 'string' ? w.code.slice(0, 30) : undefined; }
  return o; };
// MODE=cardtimes: every node list / overview answer of the canvas, kept in memory (times and states are printed, nothing else)
const rawNodes = new Map();
if (process.env.MODE === 'cardtimes') page.on('response', async (r) => { if (!/\/canvases\/[^/]+\/(nodes|overview)(\?|$)/.test(r.url()) || r.status() >= 300) return; try { const d = await r.json(); const walk = (o) => { if (Array.isArray(o)) o.forEach(walk); else if (o && typeof o === 'object') { if (o.id && o.type && (o.position || o.data)) { const prev = rawNodes.get(o.id) || {}; rawNodes.set(o.id, { ...prev, ...o, data: { ...(prev.data || {}), ...(o.data || {}) } }); } Object.values(o).forEach(walk); } }; walk(d); } catch {} });
const kindOf = (u) => { try { const x = new URL(u); if (!/cinemap/.test(x.host)) return null; return x.searchParams.get('render') === 'clips' ? 'clipRender' : x.searchParams.get('embed') === 'node' ? 'nodeViewer' : 'other'; } catch { return null; } };
const cmFrames = () => page.frames().filter((f) => f !== page.mainFrame() && kindOf(f.url()));

const startProbe = (frame) => frame.evaluate(() => {
  const s = (window.__cl = { d: [], last: performance.now(), on: true, n: 0, ms: 0, max: 0 });
  const tick = (t) => { if (!s.on) return; s.d.push(t - s.last); s.last = t; requestAnimationFrame(tick); }; requestAnimationFrame(tick);
  try { s.o = new PerformanceObserver((l) => { for (const e of l.getEntries()) { s.n++; s.ms += e.duration; s.max = Math.max(s.max, e.duration); } }); s.o.observe({ type: 'longtask', buffered: false }); } catch {}
  s.res0 = performance.getEntriesByType('resource').length;
}).catch(() => {});
const stopProbe = (frame) => frame.evaluate(() => {
  const s = window.__cl; if (!s) return null; s.on = false; s.o?.disconnect();
  const d = s.d.slice(1).sort((a, b) => a - b); const sum = d.reduce((a, b) => a + b, 0); const p = (q) => (d.length ? +d[Math.min(d.length - 1, Math.floor(q * d.length))].toFixed(1) : null);
  const vids = performance.getEntriesByType('resource').slice(s.res0).filter((r) => r.initiatorType === 'video' || /\.(mp4|webm|mov)(\?|$)/.test(r.name));
  return { fps: d.length ? +(d.length / (sum / 1000)).toFixed(1) : null, p50: p(0.5), p95: p(0.95), over50: d.filter((x) => x > 50).length, longTasks: s.n, longMs: Math.round(s.ms), longMax: Math.round(s.max),
    videoFetches: vids.length, videoKB: Math.round(vids.reduce((a, r) => a + (r.transferSize || 0), 0) / 1024), heapMB: performance.memory ? Math.round(performance.memory.usedJSHeapSize / 1048576) : null };
}).catch((e) => ({ error: e.message.slice(0, 80) }));

const census = () => page.evaluate(() => {
  const v = [...document.querySelectorAll('video')];
  const posters = [...document.querySelectorAll('img[data-testid="video-poster"]')];
  const frames = [...document.querySelectorAll('iframe')].map((f) => { let kind = 'other'; try { const x = new URL(f.src, location.href); if (/cinemap/.test(x.host)) kind = x.searchParams.get('render') === 'clips' ? 'clipRender' : x.searchParams.get('embed') === 'node' ? 'nodeViewer' : 'cinemapOther'; else kind = 'nonCinemap'; } catch {} const r = f.getBoundingClientRect(); return { kind, w: Math.round(r.width), h: Math.round(r.height), hidden: getComputedStyle(f).display === 'none' }; });
  const byKind = {}; for (const f of frames) { const k = (byKind[f.kind] ||= { n: 0, sizes: [] }); k.n++; if (k.sizes.length < 4) k.sizes.push(`${f.w}x${f.h}${f.hidden ? ' hidden' : ''}`); }
  return { videos: v.length, playing: v.filter((x) => !x.paused).length, decoded: v.filter((x) => x.readyState >= 2).length, preloadAuto: v.filter((x) => x.preload === 'auto').length,
    videoSizes: v.slice(0, 6).map((x) => `${x.videoWidth}x${x.videoHeight}${x.paused ? '' : ' playing'}`),
    posters: posters.length, postersFailed: posters.filter((i) => i.complete && i.naturalWidth === 0).length,
    iframes: frames.length, byKind, nodes: document.querySelectorAll('.react-flow__node').length };
}).catch((e) => ({ error: e.message.slice(0, 80) }));

async function sample(name) {
  const frames = cmFrames();
  await startProbe(page.mainFrame()); for (const f of frames) await startProbe(f);
  const before = await census();
  await sleep(SECONDS * 1000);
  const out = { before, after: await census(), page: await stopProbe(page.mainFrame()), cinemapFrames: [] };
  for (const f of frames) out.cinemapFrames.push({ kind: kindOf(f.url()), ...(await stopProbe(f)) });
  log(name, JSON.stringify(out));
  await shot(page, name);
  return out;
}

// Sway 11-30 (joint-debug 4.1, "film set never loads"): MODE=diag records, from before the clone, what the canvas and its CineMap
// frames ask for and what goes wrong: BFF external-apps calls and CineMap calls (method, host label, path with ids cut, status, error
// code), failed requests, console errors/warnings and page errors (URLs, ids and quoted text taken out), and in the end the film set
// cards' state. Public repo: only labels, paths, statuses and codes.
const DIAG = /^diag/.test(process.env.MODE || '');
// Sway 11-30 (CM-1025 check): MODE=diag-untouched first leaves the canvas fully untouched for UNTOUCHED_S (90 s: no mouse, no keys, no
// popup dismissing, no node search) recording what it asks for, reloads once to read the saved node back, and only then opens the film set.
const UNTOUCHED = process.env.MODE === 'diag-untouched'; const UNTOUCHED_S = 90;
const diagLog = { calls: [], failed: [], console: [], pageErrors: [], images: [], t0: Date.now() };
// [director] console lines by label only (their text can carry object names): A = 编排没载上, B = 存着的脚本里有这一页认不出的物体编号, C = other 认不出, D = any other [director] line
const directorLines = { A: [], B: [], C: [], D: [] };
const scrub = (s) => String(s ?? '').replace(/https?:\/\/\S+/g, '<url>').replace(/[0-9a-f]{8}-[0-9a-f-]{27,}/gi, '<id>').replace(/\b[0-9a-f]{16,}\b/gi, '<hex>').replace(/"[^"]{24,}"/g, '"…"').replace(/\S+@\S+\.\S+/g, '<email>').slice(0, 220);
const hostLabel = (h) => (h === FE ? 'fe' : /^pr-\d+\.cinemap\.space$/.test(h) ? h.split('.')[0] : /cinemap/.test(h) ? `cm:${h}` : /supabase/.test(h) ? 'supabase' : /tapnow/.test(h) ? `tn:${h.split('.')[0]}` : 'other');
const pathCut = (u) => { try { const x = new URL(u); return { host: hostLabel(x.host), path: x.pathname.replace(/[0-9a-f]{8}-[0-9a-f-]{27,}/gi, '<id>').replace(/\/\d{5,}/g, '/<n>').replace(/\b[0-9a-f]{20,}\b/gi, '<hex>').slice(0, 90) }; } catch { return { host: '?', path: '?' }; } };
const sec = () => Math.round((Date.now() - diagLog.t0) / 1000);
if (DIAG) {
  page.on('response', async (r) => {
    const u = r.url(); const { host, path: p } = pathCut(u);
    const interesting = /external-apps|cinemap|canvases\/<id>\/(access|share|clone|duplicate)|clone|duplicate/.test(p) || host.startsWith('pr-') || host.startsWith('cm:');
    if ((!interesting && r.status() < 400) || (r.status() < 400 && /\.(js|css|png|jpg|webp|woff2?|svg|glb|bin|grd|json)$/.test(p)) || diagLog.calls.length > 400) return;
    let code = null; if (r.status() >= 300 && r.status() !== 304) { try { const b = await r.json(); code = typeof b?.code === 'string' ? b.code.slice(0, 40) : typeof b?.error?.code === 'string' ? b.error.code.slice(0, 40) : null; } catch {} }
    diagLog.calls.push(`${sec()}s ${r.request().method()} ${host} ${p} ${r.status()}${code ? ' ' + code : ''}${r.frame() && r.frame() !== page.mainFrame() ? ' [frame]' : ''}`);
  });
  // images not from the FE itself (covers: signed storage links): host label, status, at what second
  page.on('response', (r) => { if (r.request().resourceType() !== 'image' || diagLog.images.length > 80) return; const { host } = pathCut(r.url()); if (host === 'fe') return; diagLog.images.push(`${sec()}s ${host} ${r.status()}`); });
  page.on('requestfailed', (r) => { const { host, path: p } = pathCut(r.url()); if (diagLog.failed.length < 80) diagLog.failed.push(`${sec()}s ${r.method()} ${host} ${p} ${scrub(r.failure()?.errorText)}`); });
  const onConsole = (m) => { const tx = m.text(); if (/\[director\]/.test(tx)) { const k = /编排没载上/.test(tx) ? 'A' : /存着的脚本里有这一页认不出的物体编号/.test(tx) ? 'B' : /认不出/.test(tx) ? 'C' : 'D'; if (directorLines[k].length < 20) directorLines[k].push(`${sec()}s ${m.type()}${k === 'D' ? ' ' + scrub(tx).replace(/「[^」]*」/g, '「…」').slice(0, 40) : ''}`); }
    if (!['error', 'warning'].includes(m.type()) || diagLog.console.length > 150) return; // CineMap's own [tag] notes carry world content (object names, kit ids, script text): keep only the tag
    const tag = /^\[([\w-]{1,24})\]/.exec(tx); diagLog.console.push(`${sec()}s ${m.type()} ${tag ? `[${tag[1]}] <text omitted>` : scrub(tx).replace(/「[^」]*」/g, '「…」').replace(/\bkit:\S+/g, 'kit:…').replace(/wss?:\/\/\S+/g, '<url>')}`); };
  page.on('console', onConsole);
  page.on('pageerror', (e) => { if (diagLog.pageErrors.length < 40) diagLog.pageErrors.push(`${sec()}s ${scrub(e?.message)}`); });
  ctx.on('page', (p) => p.on('console', onConsole));
}

// Open the film set the way a person does: the card to the middle and a double-click (canvas-v2 may draw it on the GPU: then the node search).
async function openFilmSet() {
  const world = cmNodes.list.find((n) => n.type === 'cinemap-world'); const o = { world: !!world };
  let pt = world ? await centreNode(page, world, cmNodes.all || cmNodes.list).catch(() => null) : null; o.centred = !!pt;
  if (!pt && world) { const title = [world.data?.title, world.data?.label, world.data?.name, world.data?.cinemap?.title, world.data?.cinemap?.name].find((v) => typeof v === 'string' && v.trim());
    if (title) pt = await focusBySearch(page, title.trim().slice(0, 40)).catch(() => null); o.searched = !!pt; }
  if (world) { const d = world.data || {}; o.dataKeys = Object.keys(d).filter((k) => /^[\w-]{1,32}$/.test(k)).slice(0, 30); o.cinemapKeys = Object.keys(d.cinemap || {}).filter((k) => /^[\w-]{1,32}$/.test(k)).slice(0, 40); o.titleIn = ['title', 'label', 'name'].filter((k) => typeof d[k] === 'string' && d[k].trim()).concat(['title', 'name'].filter((k) => typeof d.cinemap?.[k] === 'string' && d.cinemap[k].trim()).map((k) => `cinemap.${k}`)); }
  o.cardTitleShown = await page.evaluate(() => { const n = [...document.querySelectorAll('.react-flow__node')].find((x) => /cinemap-world/.test(x.className) || x.querySelector('[data-testid^="cinemap-world"]')); if (!n) return null; const t = n.querySelector('[data-testid*="title"], [class*="title"]'); return t ? (t.textContent || '').trim().length > 0 : 'noTitleEl'; }).catch(() => null);
  if (!pt) { const b = page.locator('[data-testid="cinemap-world-enter"]').first(); if (await b.count().catch(() => 0)) { await b.click({ force: true }).catch(() => {}); o.enterButtonOnly = true; await sleep(3000); } }
  if (pt) { await sleep(4000); o.cardBeforeOpen = await lockedState(); }
  if (pt) { await page.mouse.dblclick(pt.x, pt.y); await sleep(3000); if (!(await page.locator('[data-testid="cinemap-world-detail-dialog"]').count().catch(() => 0))) { const b = page.locator('[data-testid="cinemap-world-enter"]').first(); if (await b.count().catch(() => 0)) { await b.click({ force: true }).catch(() => {}); o.enterButton = true; } } }
  o.dialog = (await page.locator('[data-testid="cinemap-world-detail-dialog"]').count().catch(() => 0)) > 0; return o;
}
// Sway 11-30 (#11717 check): what the page shows about the locked CineMap preview (numbers and labels only).
const lockedState = () => page.evaluate(() => {
  const L = [...document.querySelectorAll('[data-testid="cinemap-world-preview-locked"]')];
  const host = (src) => { try { return new URL(src, location.href).host; } catch { return '?'; } };
  const ifr = [...document.querySelectorAll('iframe')].map((f) => host(f.src));
  const d = document.querySelector('[data-testid="cinemap-world-detail-dialog"]');
  const imgs = [...document.querySelectorAll('[data-testid^="cinemap-world"] img, .react-flow__node img')].filter((i) => /cinemap/.test(host(i.currentSrc || i.src)));
  const cards = [...document.querySelectorAll('[data-testid="cinemap-world-face"], [data-testid="cinemap-world-cover"]')].length;
  return { worldCardEls: cards, worldTestids: [...new Set([...document.querySelectorAll('[data-testid^="cinemap-world"]')].map((e) => e.getAttribute('data-testid')))].slice(0, 15), locked: L.length, variants: L.map((e) => e.dataset.variant || '?'), openLink: document.querySelectorAll('[data-testid="cinemap-world-preview-locked-open"]').length,
    dialog: !!d, dialogIframes: d ? [...d.querySelectorAll('iframe')].map((f) => (/cinemap/.test(host(f.src)) ? 'cinemap' : /vercel\.com/.test(host(f.src)) ? 'vercel.com' : 'other')) : [],
    vercelIframes: ifr.filter((h) => /vercel\.com$/.test(h)).length, cinemapIframes: ifr.filter((h) => /cinemap/.test(h) && !h.startsWith('tapnow-')).length,
    loading3d: /Loading the 3D view|正在加载 3D/.test(d?.textContent || ''), refused: /refused to connect|拒绝了连接/.test(document.body.textContent || ''),
    cinemapImgs: imgs.map((i) => (i.complete ? (i.naturalWidth ? 'ok' : 'broken') : 'loading')).join(',') };
}).catch((e) => ({ error: e.message.slice(0, 80) }));
const vercelFrames = () => page.frames().filter((f) => { try { return /vercel\.com$/.test(new URL(f.url()).host); } catch { return false; } }).length;

try {
  if (process.env.CM_SHARE && !LOCKED) { await page.goto(`https://pr-11305.cinemap.space/?_vercel_share=${process.env.CM_SHARE}`, { waitUntil: 'domcontentloaded', timeout: 60000 }).catch(() => {}); await sleep(3000); }
  // Sway 11-28: a share link instead of a canvas id: clone it into the signed-in account (克隆项目 / Clone Project) and measure the copy.
  // RESHOOT reuses the newest clone this Mac made (cloned-canvas.txt of an earlier run) instead of cloning again.
  if ((SHARE_URL || (AGENTBUILD && CLONE_PREFIX)) && ['reshoot', 'clipwait', 'clipfetch', 'locked', 'reshootwait', 'cardtimes', 'agentbuild'].includes(process.env.MODE) && !CANVAS) {
    const fs = await import('node:fs'), path = await import('node:path'); const root = path.dirname(OUT);
    const found = fs.readdirSync(root).map((d) => path.join(root, d, 'cloned-canvas.txt')).filter((f) => fs.existsSync(f) && (!CLONE_PREFIX || fs.readFileSync(f, 'utf8').trim().startsWith(CLONE_PREFIX))).sort((a, b) => fs.statSync(b).mtimeMs - fs.statSync(a).mtimeMs)[0];
    if (found) { CANVAS = fs.readFileSync(found, 'utf8').trim().split(/\s+/)[0]; result.reusedClone = CANVAS.slice(0, 8); log('reusing clone', CANVAS.slice(0, 8)); }
  }
  if (AGENTBUILD && !CANVAS && !SHARE_URL) { const fs = await import('node:fs'), path = await import('node:path'); const root = path.dirname(OUT); let dirs = []; try { dirs = fs.readdirSync(root); } catch {}
    const clones = dirs.map((d) => path.join(root, d, 'cloned-canvas.txt')).filter((f) => fs.existsSync(f)).map((f) => fs.readFileSync(f, 'utf8').trim().slice(0, 8));
    log('clones on this Mac', JSON.stringify({ resultDirs: dirs.length, clones }));
    // no clone left on this Mac: a canvas of the signed-in account from its home page (the first canvas link), and with NEW_CANVAS=1 a new
    // canvas made from that canvas's sidebar (Canvases "+"), so the build lands on an empty canvas
    await page.goto(`https://${FE}/home?bff_env=${BFF}`, { waitUntil: 'domcontentloaded', timeout: 120000 }).catch(() => {});
    const tH = Date.now(); let href = null; while (Date.now() - tH < 30000 && !href) { await sleep(3000); href = await page.evaluate(() => { const a = [...document.querySelectorAll('a[href*="/p/"]')].map((x) => x.getAttribute('href')).find((h) => /\/p\/[0-9a-f-]{36}/.test(h)); return a || null; }).catch(() => null); }
    if (!href) { const np = page.getByRole('button', { name: /^(New Project|新建项目)$/ }); if (await np.count().catch(() => 0)) { await np.first().click().catch(() => {}); for (let i = 0; i < 60 && !/\/p\/[0-9a-f-]{36}/.test(page.url()); i++) await sleep(1000); const q = page.url().match(/\/p\/[0-9a-f-]{36}/); if (q) { href = q[0]; result.newProject = true; log('new project from home'); } } }
    const m = href && href.match(/\/p\/([0-9a-f-]{36})/); if (!m) { result.home = await page.evaluate(() => ({ path: location.pathname.slice(0, 20), links: document.querySelectorAll('a').length, buttons: [...document.querySelectorAll('button')].map((b) => (b.getAttribute('aria-label') || b.textContent || '').trim().slice(0, 20)).filter(Boolean).slice(0, 25) })).catch(() => null); log('home', JSON.stringify(result.home)); await shot(page, 'ab-home'); throw new Error('agentbuild: no canvas link on the home page'); }
    CANVAS = m[1]; result.pickedFromHome = true;
    if (process.env.NEW_CANVAS === '1' && !result.newProject) {
      await page.goto(`https://${FE}/p/${CANVAS}?t=c&bff_env=${BFF}`, { waitUntil: 'domcontentloaded', timeout: 120000 }).catch(() => {}); await sleep(15000);
      const sw = page.getByRole('button', { name: /^Switch to / }); if (await sw.count().catch(() => 0)) { await sw.first().click().catch(() => {}); await sleep(15000); }
      await dismiss(page); const u0 = page.url();
      const plus = page.getByText('Canvases', { exact: true }).locator('xpath=..').locator('button').first();
      await plus.click({ timeout: 20000 }).catch((e) => log('no Canvases +', String(e?.message).slice(0, 60)));
      for (let i = 0; i < 30 && page.url() === u0; i++) await sleep(1000);
      const n = page.url().match(/\/p\/([0-9a-f-]{36})/); if (page.url() !== u0 && n) { CANVAS = n[1]; result.newCanvas = true; } else result.newCanvas = false; log('new canvas', result.newCanvas);
    } }
  if (AGENTBUILD && process.env.VERCEL_SHARE) { await page.goto(`https://${FE}/?_vercel_share=${process.env.VERCEL_SHARE}&bff_env=${BFF}`, { waitUntil: 'domcontentloaded', timeout: 120000 }).catch(() => {}); await sleep(4000); }
  if (SHARE_URL && !CANVAS) {
    await page.goto(SHARE_URL, { waitUntil: 'domcontentloaded', timeout: 120000 }).catch(() => {});
    log('opened the share link — sign in in this window if asked; waiting up to 30 min for the Clone Project button');
    const btn = page.getByRole('button', { name: /^(克隆项目|Clone Project)$/ });
    const until = Date.now() + 30 * 60_000;
    while (Date.now() < until && !(await btn.count().catch(() => 0))) await sleep(3000);
    if (!(await btn.count().catch(() => 0))) throw new Error('no Clone Project button on the share page within 30 min');
    await sleep(3000);
    // Sway 11-30 (#11722 check): when the clone's film set copy happens relative to the :clone call and the canvas opening (ms after the
    // click), and whether the cloned canvas's first answer already points its film set cards at the copy. Ids stay in memory.
    const ct = (result.cloneTrace = { events: [] }); const tc = Date.now(); const ms = () => Date.now() - tc;
    const ev = (x) => { if (ct.events.length < 120) ct.events.push(`${ms()}ms ${x}`); };
    const kindOfUrl = (u) => /:clone(\?|$)/.test(u) ? 'clone' : /\/cinemap\/worlds\/[^/?]+\/copy/.test(u) ? 'copy' : /\/nodes:batchActions/.test(u) ? 'nodesBatch' : /\/canvases?\/[^/]+\/nodes(\?|$)/.test(u) ? 'nodesList' : /\/nodes\/update|updateNodes|\/v2\/.*\/nodes/.test(u) ? 'nodesV2' : /\/cinemap\/worlds\/[^/?]+(\?|$)/.test(u) ? 'worldGet' : /\/canvases\/[^/]+\/overview/.test(u) ? 'overview' : null;
    page.on('request', (r) => { const k = kindOfUrl(r.url()); if (!k) return; if (k === 'copy') { const m = r.url().match(/worlds\/([^/?]+)\/copy/); if (m) cloneIds.src.add(m[1]); } ev(`req ${r.method()} ${k}`); });
    page.on('response', async (r) => { const k = kindOfUrl(r.url()); if (!k) return; let extra = '';
      if (k === 'copy' && r.status() < 300) { try { const b = await r.json(); const w = b?.world?.scene_id ?? b?.data?.world?.scene_id; if (w) cloneIds.copy.add(w); const c = b?.copy ?? b?.data?.copy; if (c) extra = ` copied=${!!c.copied} existed=${!!c.existed}`; } catch {} }
      if (k === 'worldGet' && r.status() === 404) ct.world404 = (ct.world404 || 0) + 1;
      const cur = page.url().match(/\/(?:canvas|p)\/([0-9a-f-]{36})/)?.[1]; if (k === 'overview' && cur && r.url().includes(cur) && !ct.firstOverview) { try { const d = await r.json(); const ws = []; const walk = (o) => { if (Array.isArray(o)) o.forEach(walk); else if (o && typeof o === 'object') { if (o.type === 'cinemap-world' && o.data?.cinemap) ws.push(o.data.cinemap.scene_id); Object.values(o).forEach(walk); } }; walk(d);
        ct.firstOverview = { at: ms(), worldCards: ws.length, atCopy: ws.filter((x) => cloneIds.copy.has(x)).length, atSource: ws.filter((x) => cloneIds.src.has(x)).length }; } catch {} }
      ev(`res ${r.request().method()} ${k} ${r.status()}${extra}`); });
    page.on('framenavigated', (f) => { if (f !== page.mainFrame()) return; try { const u = new URL(f.url()); ev(`nav ${u.pathname.replace(/[0-9a-f]{8}-[0-9a-f-]{27,}/gi, '<id>').replace(/\/view\/[^/]+/, '/view/<share>').slice(0, 40)}`); } catch {} });
    const bffCookie = () => page.evaluate(() => { const m = document.cookie.match(/(?:^|;\s*)tapnow-bff-env=([^;]*)/); const v = m ? decodeURIComponent(m[1]) : null; return v == null ? 'none' : /^pr-\d+$/.test(v) ? v : 'other'; }).catch(() => '?');
    ct.bffEnvAtShare = await bffCookie();
    page.on('response', async (r) => { if (kindOfUrl(r.url()) !== 'copy' || r.status() < 400) return; try { const t = await r.text(); let j = null; try { j = JSON.parse(t); } catch {} ct.copyRefusals = ct.copyRefusals || []; if (ct.copyRefusals.length < 4) ct.copyRefusals.push({ at: ms(), status: r.status(), json: !!j, keys: j && typeof j === 'object' ? Object.keys(j).slice(0, 6) : null, code: j ? String(j.code ?? j.error?.code ?? '').slice(0, 40) : null, msg: j ? scrub(String(j.message ?? j.msg ?? j.error?.message ?? '')).slice(0, 80) : scrub(t).slice(0, 60), via: r.headers()['x-vercel-cache'] ? 'vercel' : null, server: (r.headers()['server'] || '').slice(0, 20) }); } catch {} });
    ev('click Clone Project'); await btn.first().click();
    const got = await page.waitForURL(/\/(canvas|p)\/[0-9a-f-]{36}/, { timeout: 120000 }).then(() => true).catch(() => false);
    const m = page.url().match(/\/(?:canvas|p)\/([0-9a-f-]{36})/);
    if (!got || !m) throw new Error('clone did not open a new canvas');
    CANVAS = m[1];
    (await import('node:fs')).writeFileSync((await import('node:path')).join(OUT, 'cloned-canvas.txt'), CANVAS + '\n');
    result.clonedCanvas = CANVAS.slice(0, 8); log('cloned into canvas', CANVAS.slice(0, 8));
    await sleep(1500); ct.bffEnvAfterClone = await bffCookie();
  }
  if (LOCKED) {
    const waitCalls = (result.waitCalls = []); const tw = Date.now();
    page.on('response', async (r) => { const { host, path: p } = pathCut(r.url()); if (waitCalls.length >= 60 || r.request().resourceType() === 'image') return; const api = host === 'fe' && /^\/api\//.test(p);
      if (!api || (r.status() < 400 && !/overview|\/nodes|access|join|canvases\/<id>$/.test(p))) return; let extra = '';
      if (/overview/.test(p) && r.status() < 300) { try { const d = await r.json(); let n = 0; const walk = (o) => { if (Array.isArray(o)) o.forEach(walk); else if (o && typeof o === 'object') { if (o.id && o.type && o.position) n++; Object.values(o).forEach(walk); } }; walk(d); extra = ` nodes=${n}`; } catch {} }
      if (r.status() >= 400) { try { const b = await r.json(); const c = b?.code ?? b?.error?.code; if (c != null) extra = ` code=${String(c).slice(0, 30)}`; } catch {} }
      waitCalls.push(`${Math.round((Date.now() - tw) / 1000)}s ${r.request().method()} ${p.slice(0, 70)} ${r.status()}${extra}`); });
    // a browser that has the FE preview's share but not CineMap's: drop every cookie of the CineMap preview host (only that host), then the FE share
    const all = await ctx.cookies(); const cmc = all.filter((c) => /^\.?pr-\d+\.cinemap\.space$/.test(c.domain));
    const keep = process.env.OPEN_VIEW === 'keep'; // control: the same path with the CineMap cookies kept
    if (!keep) for (const c of cmc) await ctx.clearCookies({ name: c.name, domain: c.domain }).catch(() => {});
    result.waitErrors = []; page.on('pageerror', (e) => { if (result.waitErrors.length < 15) result.waitErrors.push(`pageerror ${scrub(e?.message).slice(0, 160)}`); });
    page.on('console', (m) => { if (m.type() !== 'error' || result.waitErrors.length >= 15) return; const tx = m.text(); if (/Failed to load resource|Permissions policy|Document policy|ERR_/.test(tx)) return; result.waitErrors.push(`console ${scrub(tx).replace(/「[^」]*」/g, '「…」').slice(0, 160)}`); });
    const left = (await ctx.cookies()).filter((c) => /^\.?pr-\d+\.cinemap\.space$/.test(c.domain)).length;
    result.locked = { control: keep, cmCookiesDropped: keep ? 0 : cmc.length, cmCookiesLeft: left, feJwt: all.some((c) => c.domain.replace(/^\./, '') === FE && c.name === '_vercel_jwt') };
    if (process.env.VERCEL_SHARE && !result.locked.feJwt) { await page.goto(`https://${FE}/?_vercel_share=${process.env.VERCEL_SHARE}&bff_env=${BFF}`, { waitUntil: 'domcontentloaded', timeout: 120000 }).catch(() => {}); await sleep(4000); }
    { const tn = (globalThis.__tn = Date.now()); const cmNet = (result.cmNet = []); const lab = (u) => { try { const x = new URL(u); return /^pr-\d+\.cinemap\.space$/.test(x.host) ? 'cm' : x.host.endsWith('vercel.com') ? 'vercel.com' : null; } catch { return null; } };
      const sub = (r) => { try { return r.frame() !== page.mainFrame() && r.resourceType() !== 'document'; } catch { return false; } };
      page.on('response', (r) => { const h = lab(r.url()); if (!h || cmNet.length >= 60 || sub(r.request())) return; const loc = r.headers()['location']; let lh = null; try { lh = loc ? (lab(new URL(loc, r.url()).href) || 'other') : null; } catch {} cmNet.push(`${((Date.now() - tn) / 1000).toFixed(1)}s ${h} ${r.request().resourceType()} ${new URL(r.url()).pathname.replace(/[0-9a-f]{8}-[0-9a-f-]{27,}/gi, '<id>').slice(0, 30)} ${r.status()}${lh ? ' -> ' + lh : ''}${r.frame() && r.frame() !== page.mainFrame() ? ' [frame]' : ''}`); });
      // every preview-access probe (the favicon with tapnow_access), start time, type and how it ended; how many were in flight at once
      result.probes = []; result.probeMaxInflight = 0; result.mainCmTypes = {}; result.mainVercelFetch = 0; let inflight = 0; const pStart = new Map();
      const isProbe = (r) => { try { const u = new URL(r.url()); return /^pr-\d+\.cinemap\.space$/.test(u.host) && u.pathname === '/favicon.ico' && u.searchParams.has('tapnow_access'); } catch { return false; } };
      const rootReq = (r) => { let x = r; while (x.redirectedFrom()) x = x.redirectedFrom(); return x; };
      const endProbe = (r, how) => { const s0 = rootReq(r); const p = pStart.get(s0); if (!p) return; pStart.delete(s0); inflight--; if (result.probes.length < 40) result.probes.push(`${p.t}s ${p.type} ${how} ${((Date.now() - tn) / 1000 - p.t).toFixed(1)}s`); };
      result.probeStarts = [];
      page.on('request', (r) => { if (r.redirectedFrom()) return; const h = lab(r.url()); let main = false; try { main = r.frame() === page.mainFrame(); } catch {}
        if (main && h === 'cm') result.mainCmTypes[r.resourceType()] = (result.mainCmTypes[r.resourceType()] || 0) + 1; if (main && h === 'vercel.com' && r.resourceType() === 'fetch') result.mainVercelFetch++;
        if (!isProbe(r)) return; inflight++; result.probeMaxInflight = Math.max(result.probeMaxInflight, inflight); const t = +((Date.now() - tn) / 1000).toFixed(1); result.probeStarts.push(t); pStart.set(r, { t, type: r.resourceType() }); });
      page.on('requestfinished', async (r) => { const s0 = rootReq(r); if (!pStart.has(s0)) return; const resp = await r.response().catch(() => null); const st = resp ? resp.status() : 0; if (st >= 300 && st < 400) return; endProbe(r, `${lab(r.url()) || 'other'} ${st}`); });
      page.on('request', (r) => { const h = lab(r.url()); if (!h || cmNet.length >= 60 || r.isNavigationRequest() || sub(r)) return; let q = ''; try { q = new URL(r.url()).searchParams.has('tapnow_access') ? ' probe' : ''; } catch {} cmNet.push(`${((Date.now() - tn) / 1000).toFixed(1)}s req ${h} ${r.resourceType()} ${new URL(r.url()).pathname.slice(0, 30)}${q}`); });
      // the locked notice, sampled every second (a short-lived one would be missed by the checkpoints)
      result.lockedSeen = []; const tl = setInterval(async () => { const n = await page.locator('[data-testid="cinemap-world-preview-locked"]').count().catch(() => -1); const k = `${n}`; const last = result.lockedSeen[result.lockedSeen.length - 1]; if ((!last || last.split(' ')[1] !== k) && result.lockedSeen.length < 30) result.lockedSeen.push(`${((Date.now() - tn) / 1000).toFixed(1)}s ${k}`); }, 1000); globalThis.__lockedTimer = tl;
      page.on('requestfailed', (r) => endProbe(r, `${lab(r.url()) || 'other'} FAILED ${scrub(r.failure()?.errorText).slice(0, 30)}`));
      page.on('requestfailed', (r) => { const h = lab(r.url()); if (!h || cmNet.length >= 60 || sub(r)) return; cmNet.push(`${((Date.now() - tn) / 1000).toFixed(1)}s ${h} ${r.resourceType()} ${new URL(r.url()).pathname.slice(0, 30)} FAILED ${scrub(r.failure()?.errorText).slice(0, 40)}`); }); }
    log('locked setup', JSON.stringify(result.locked));
  }
  // Sway 11-28: no sign-in by script. The window opens on the canvas; whoever is at the Mac signs in to Vercel and TapNow there
  // (up to 30 min, coming back to the canvas once signed in). Measuring starts once the canvas shows its nodes.
  const AGENT_ENV = process.env.AGENT_ENV || ''; if (AGENT_ENV && !/^[a-z0-9-]+$/.test(AGENT_ENV)) throw new Error('bad agent_env');
  const url = `https://${FE}/p/${CANVAS}?t=c&bff_env=${BFF}${AGENT_ENV ? `&agent_team=project&agent_env=${AGENT_ENV}` : ''}`;
  await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 120000 }).catch(() => {});
  if (AGENTBUILD) setTimeout(async () => { const c = (await ctx.cookies().catch(() => [])).filter((x) => x.name === 'tapnow-agent-env'); let v = null; try { v = c.length ? decodeURIComponent(c[0].value) : null; } catch {} result.agentEnvCookie = v == null ? 'none' : v === AGENT_ENV ? 'same' : 'other'; log('agent-env cookie after the canvas opened', result.agentEnvCookie, c.length); }, 20000);
  log('opened the canvas — sign in to Vercel and TapNow in this window if asked; the test waits up to 30 min');
  const deadline = Date.now() + (LOCKED ? 3 : 30) * 60_000; let ready = false, lastNudge = 0, lastWhere = 0;
  while (Date.now() < deadline) {
    if (Date.now() - lastWhere > 45000) { lastWhere = Date.now(); const w = await page.evaluate(() => { const b = document.body?.innerText || ''; return { ready: document.readyState, iframes: document.querySelectorAll('iframe').length, nodes: document.querySelectorAll('.react-flow__node').length, canvasEls: document.querySelectorAll('canvas').length, textLen: b.length,
        signIn: /log ?in|sign ?in|登录|注册/i.test(b), vercel: /vercel/i.test(b), notFound: /404|not found|找不到|不存在/i.test(b), noAccess: /no access|permission|无权|没有权限|request access|申请/i.test(b), loading: /loading|加载中/i.test(b), testids: [...new Set([...document.querySelectorAll('[data-testid]')].map((e) => e.getAttribute('data-testid')))].slice(0, 25) }; }).catch((e) => ({ error: e.message.slice(0, 60) }));
      let where = '?'; try { const u = new URL(page.url()); where = `${hostLabel(u.host)}${u.pathname.replace(/[0-9a-f]{8}-[0-9a-f-]{27,}/gi, '<id>').slice(0, 40)}`; } catch {}
      log('waiting for the canvas', where, JSON.stringify(w)); if (result.waitCalls) log('canvas calls', JSON.stringify(result.waitCalls.slice(-25))); if (result.waitErrors?.length) log('page errors', JSON.stringify(result.waitErrors)); if (LOCKED) await shot(page, `l-wait-${Math.round((Date.now() - deadline) / 1000)}`); }
    const onCanvas = (() => { try { const u = new URL(page.url()); return u.host === FE && u.pathname.includes(`/p/${CANVAS}`); } catch { return false; } })();
    const nodes = onCanvas ? await page.locator('.react-flow__node').count().catch(() => 0) : 0;
    if (nodes > 0) { ready = true; break; }
    // MODE=reshootwait: the canvas untouched may open on a view with no node in it (the saved viewport): the overview answer and the flow
    // wrapper are enough, nothing is moved
    if (AGENTBUILD && onCanvas && Date.now() - (deadline - 30 * 60_000) > 30000 && (await page.locator('[data-testid="rf__wrapper"]').count().catch(() => 0))) { result.readyWithoutDomNodes = true; ready = true; break; }
    if (['reshootwait', 'cardtimes', 'agentbuild'].includes(process.env.MODE) && onCanvas && cmNodes.list.length && (await page.locator('[data-testid="rf__wrapper"]').count().catch(() => 0))) { result.readyWithoutDomNodes = true; ready = true; break; }
    // MODE=locked only: the canvas is up but shows no node (a viewport left off the nodes): fit the view once (F)
    if (LOCKED && onCanvas && !result.fitted && Date.now() - (deadline - 3 * 60_000) > 40000 && (await page.locator('[data-testid="rf__wrapper"]').count().catch(() => 0))) { result.fitted = true; await page.mouse.move(800, 500); await page.keyboard.press('f').catch(() => {}); await sleep(3000); log('pressed F (no nodes in view)', await page.locator('.react-flow__node').count().catch(() => -1)); }
    // signed in somewhere else on TapNow (home page): go back to the canvas, at most every 20 s
    try { const u = new URL(page.url()); if (u.host === FE && !onCanvas && !/login|auth/.test(u.pathname) && Date.now() - lastNudge > 20000) { lastNudge = Date.now(); await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 120000 }).catch(() => {}); } } catch {}
    await sleep(3000);
  }
  if (!ready) throw new Error('canvas never showed its nodes (not signed in within 30 min, or no access to this canvas)');
  if (UNTOUCHED) {
    const readyAt = sec(); diagLog.calls.push(`${readyAt}s --- canvas shows nodes (untouched from here) ---`);
    log('canvas loaded, leaving it untouched for', UNTOUCHED_S, 's');
    const cardsNow = () => page.evaluate(() => [...document.querySelectorAll('.react-flow__node')].filter((n) => /cinemap-world/.test(n.className) || n.querySelector('[data-testid^="cinemap-world"]')).slice(0, 6).map((n) => ({
      testids: [...new Set([...n.querySelectorAll('[data-testid]')].map((e) => e.getAttribute('data-testid')).filter((t) => /cinemap|cover|placeholder|error|fail|copy|load|empty|retry/i.test(t)))].slice(0, 25),
      imgs: [...n.querySelectorAll('img')].map((i) => (i.complete ? (i.naturalWidth ? 'ok' : 'broken') : 'loading')).join(','),
    }))).catch((e) => ({ error: e.message.slice(0, 80) }));
    const p1 = (result.phase1 = { readyAt, cardsMid: null });
    const t1 = Date.now() + UNTOUCHED_S * 1000; let mid = false;
    while (Date.now() < t1) { await sleep(5000); if (!mid && Date.now() > t1 - (UNTOUCHED_S * 1000) / 2) { mid = true; p1.cardsMid = await cardsNow(); await shot(page, 'p1-untouched-mid'); } }
    p1.cardsEnd = await cardsNow(); p1.domNodes = await page.locator('.react-flow__node').count().catch(() => null); await shot(page, 'p1-untouched-end');
    const firstScene = new Set((cmNodes.first || []).map((n) => n.data.cinemap?.scene_id));
    p1.worldCards = (cmNodes.first || []).filter((n) => n.type === 'cinemap-world').length;
    diagLog.calls.push(`${sec()}s --- untouched phase over, reloading ---`);
    await page.reload({ waitUntil: 'domcontentloaded' }).catch(() => {});
    const r1 = Date.now() + 120000; while (Date.now() < r1 && !(await page.locator('.react-flow__node').count().catch(() => 0))) await sleep(2000); await sleep(15000);
    p1.afterReload = cmNodes.list.filter((n) => n.type === 'cinemap-world').map((n) => ({ status: n.data.cinemap?.status ?? null, sceneChanged: !firstScene.has(n.data.cinemap?.scene_id), hasThumb: !!n.data.cinemap?.thumb_url }));
    p1.cardsAfterReload = await cardsNow();
    p1.directorLines = JSON.parse(JSON.stringify(directorLines));
    diagLog.calls.push(`${sec()}s --- reloaded; phase 2: opening the film set ---`); log('phase 1', JSON.stringify(p1));
  } else { log('canvas loaded, settling 25 s'); await sleep(25000); }
  if (!['clipwait', 'clipfetch', 'cardtimes'].includes(process.env.MODE)) await dismiss(page);
  if (LOCKED) {
    // Sway 11-30 (#11717 check): no CineMap cookie in this browser: the card and the opened view should say the preview is locked (no
    // vercel.com frame); then the CineMap share link in another tab, back to the canvas tab (no reload): the cover / view should load.
    const L = result.locked; let navs = 0;
    const frameHosts = () => page.frames().filter((f) => f !== page.mainFrame()).map((f) => { try { const u = new URL(f.url()); return u.protocol === 'https:' ? (/^pr-\d+\.cinemap\.space$/.test(u.host) ? 'cm' : u.host.endsWith('vercel.com') ? 'vercel.com' : u.host === FE ? 'fe' : 'other') : u.protocol.replace(':', ''); } catch { return '?'; } });
    L.frameHostsAtStart = frameHosts();
    L.cmNet = []; page.on('framenavigated', (f) => { if (f === page.mainFrame()) navs++; });
    const cmViewers = async () => { const out = []; for (const f of page.frames()) { let u; try { u = new URL(f.url()); } catch { continue; } if (!/^pr-\d+\.cinemap\.space$/.test(u.host)) continue;
      out.push(await f.evaluate(() => (window.cmNode ? `cmNode:${String(window.cmNode.state).slice(0, 16)}` : `doc:${document.readyState}`)).catch(() => 'err')); } return out; };
    L.onCanvas = await lockedState(); L.onCanvas.vercelFrames = vercelFrames(); await shot(page, 'l-canvas'); log('locked on canvas', JSON.stringify(L.onCanvas));
    L.open = await openFilmSet(); await sleep(10000);
    L.opened = await lockedState(); L.opened.vercelFrames = vercelFrames(); L.opened.frameHosts = frameHosts(); log('cm net so far', JSON.stringify(result.cmNet)); L.opened.viewers = await cmViewers(); await shot(page, 'l-opened'); log('locked opened', JSON.stringify({ open: L.open, ...L.opened }));
    // CM-1025 regression on a finished set: no「Not finished」tag on the card or in the opened view, what the opened view says, the world
    // card's data.cinemap fields; then the world and its latest job read again through the BFF (names / statuses / counts only)
    const U = (result.unfinishedCheck = {});
    U.dom = await page.evaluate(() => { const d = document.querySelector('[data-testid="cinemap-world-detail-dialog"]'); const txt = (d?.textContent || '');
      return { tag: document.querySelectorAll('[data-testid="cinemap-world-unfinished-tag"]').length, detailBar: document.querySelectorAll('[data-testid="cinemap-world-detail-unfinished"]').length,
        notFinishedText: /Not finished|未完成|Time ran out before the build/.test(document.body.textContent || ''), dialog: !!d, dialogReady: /Ready|已就绪|就绪/.test(txt),
        dialogStatusWords: (txt.match(/(Ready|Building|Failed|Queued|Cancelled|Not finished)/g) || []).slice(0, 8),
        statusEls: [...document.querySelectorAll('[data-testid="cinemap-world-status"], [data-testid^="cinemap-world-status-"]')].slice(0, 6).map((e) => `${e.getAttribute('data-testid').slice(14, 40)}:${(e.textContent || '').trim().replace(/\d+/g, '<n>').slice(0, 30)}${e.getAttribute('data-status') ? '/' + e.getAttribute('data-status').slice(0, 16) : ''}`) }; }).catch((e) => ({ error: String(e?.message).slice(0, 60) }));
    const worlds = cmNodes.list.filter((n) => n.type === 'cinemap-world');
    U.cards = worlds.slice(0, 6).map((n) => { const c = n.data.cinemap || {}; return { status: c.status ?? null, keys: Object.keys(c).filter((k) => /^[\w-]{1,32}$/.test(k)).slice(0, 40), unfinished: 'unfinished' in c, shots: Array.isArray(c.shots) ? c.shots.length : null, hasJob: !!c.job_id }; });
    if (bffHdr) { const h = Object.fromEntries(Object.entries(bffHdr).filter(([k]) => !/^(cookie|content-length|host|:)/i.test(k))); U.active = [];
      for (const n of worlds.slice(0, 4)) { const c = n.data.cinemap || {}; const q = `?bff_env=${BFF}`;
        const get = async (what, id) => { if (!id) return; try { const r = await ctx.request.get(`https://${FE}/api/bff/external-apps/cinemap/${what}/${id}${q}`, { headers: h, timeout: 30000 }); let d = null; try { d = await r.json(); } catch {} U.active.push(ufShape(what, r.status(), d)); return d?.data ?? d; } catch (e) { U.active.push({ what, error: scrub(e?.message).slice(0, 60) }); } };
        const w = await get('worlds', c.scene_id); await get('jobs', w?.latest_job_id || c.job_id); } } else U.active = 'no BFF call seen';
    U.pageReads = ufReads; await shot(page, 'l-unfinished'); log('unfinished check', JSON.stringify(U));
    // how the canvas tab sees the switch (counts only): its visibility while the other tab is in front, and focus / visibility events after
    await page.evaluate(() => { const c = (window.__lkEv = { focus: 0, vis: 0, blur: 0, hidden: 0 }); window.addEventListener('focus', () => c.focus++); window.addEventListener('blur', () => c.blur++); document.addEventListener('visibilitychange', () => (document.visibilityState === 'visible' ? c.vis++ : c.hidden++)); }).catch(() => {});
    const lkEv = () => page.evaluate(() => ({ ...window.__lkEv, state: document.visibilityState, hasFocus: document.hasFocus() })).catch(() => null);
    const tNow = () => +((Date.now() - globalThis.__tn) / 1000).toFixed(1);
    if (process.env.OPEN_VIEW === 'hidden') {
      // the tab reported hidden (getter override + visibilitychange, labelled synthetic): the periodic ask should stop; visible again: ask at once and start over
      const H = (L.hidden = {}); H.probesBefore = result.probeStarts.length; H.hiddenAt = tNow();
      await page.evaluate(() => { Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'hidden' }); Object.defineProperty(document, 'hidden', { configurable: true, get: () => true }); document.dispatchEvent(new Event('visibilitychange')); });
      await sleep(3000); H.probesAfter3s = result.probeStarts.length; await sleep(42000); H.probesWhileHidden = result.probeStarts.length - H.probesAfter3s; H.lockedStill = (await lockedState()).locked;
      H.visibleAt = tNow(); await page.evaluate(() => { delete document.visibilityState; delete document.hidden; document.dispatchEvent(new Event('visibilitychange')); });
      const nv = result.probeStarts.length; await sleep(35000); H.probesAfterVisible = result.probeStarts.slice(nv); H.ev = await lkEv();
      clearInterval(globalThis.__lockedTimer); log('hidden', JSON.stringify(H)); log('probes', JSON.stringify({ starts: result.probeStarts, ends: result.probes, maxInflight: result.probeMaxInflight, mainCmTypes: result.mainCmTypes, mainVercelFetch: result.mainVercelFetch }));
      throw Object.assign(new Error('locked done'), { done: true });
    }
    L.shareOpenAt = tNow(); const p2 = await ctx.newPage(); await p2.goto(`https://pr-11305.cinemap.space/?_vercel_share=${process.env.CM_SHARE}`, { waitUntil: 'domcontentloaded', timeout: 60000 }).catch(() => {}); L.shareLoadedAt = tNow(); await sleep(5000);
    L.cmJwtAfterShare = (await ctx.cookies()).some((c) => /^\.?pr-\d+\.cinemap\.space$/.test(c.domain) && c.name === '_vercel_jwt');
    L.evWhileAway = await lkEv();
    const navs0 = navs; const tb = Date.now(); L.backAt = tNow(); await page.bringToFront(); L.back = []; L.clearedAt = null; L.cinemapFrameAt = null; L.coverOkAt = null;
    while (Date.now() - tb < 90000) { const st = await lockedState(); const t = Math.round((Date.now() - tb) / 1000); const v = await cmViewers();
      if (!st.locked && L.clearedAt === null) L.clearedAt = t; if ((st.dialogIframes || []).includes('cinemap') && L.cinemapFrameAt === null) L.cinemapFrameAt = t; if (/ok/.test(st.cinemapImgs || '') && L.coverOkAt === null) L.coverOkAt = t;
      if (L.back.length < 30) L.back.push({ t, locked: st.locked, dialog: st.dialog, dialogIframes: st.dialogIframes, cinemapIframes: st.cinemapIframes, vercelIframes: st.vercelIframes, vercelFrames: vercelFrames(), imgs: st.cinemapImgs, viewers: v, frames: frameHosts() });
      // no focus / visibility event reached the tab within 30 s (automation tabs need not fire them): one synthetic window focus, labelled
      if (process.env.OPEN_VIEW === 'nosynth') L.synthFocusAt = 'off'; // nosynth: no synthetic event at all (the periodic ask alone must clear it)
      if (t >= 30 && L.synthFocusAt == null && L.clearedAt === null) { L.evBeforeSynth = await lkEv(); const e = L.evBeforeSynth || {}; if (!e.focus && !e.vis) { L.synthFocusAt = t; await page.evaluate(() => window.dispatchEvent(new Event('focus'))).catch(() => {}); } else L.synthFocusAt = -1; }
      if (L.clearedAt !== null && L.cinemapFrameAt !== null && t - Math.max(L.clearedAt, L.cinemapFrameAt) > 15) break; await sleep(3000); }
    L.reloadsAfterBack = navs - navs0; await shot(page, 'l-back');
    clearInterval(globalThis.__lockedTimer); log('cm net', JSON.stringify(result.cmNet)); log('locked seen (time, count)', JSON.stringify(result.lockedSeen)); log('probes', JSON.stringify({ shareOpenAt: L.shareOpenAt, shareLoadedAt: L.shareLoadedAt, backAt: L.backAt, starts: result.probeStarts, ends: result.probes, maxInflight: result.probeMaxInflight, mainCmTypes: result.mainCmTypes, mainVercelFetch: result.mainVercelFetch })); log('locked back', JSON.stringify({ evWhileAway: L.evWhileAway, evBeforeSynth: L.evBeforeSynth, synthFocusAt: L.synthFocusAt ?? null, evEnd: await lkEv(), cmJwtAfterShare: L.cmJwtAfterShare, clearedAt: L.clearedAt, cinemapFrameAt: L.cinemapFrameAt, coverOkAt: L.coverOkAt, reloads: L.reloadsAfterBack, last: L.back[L.back.length - 1] }));
    throw Object.assign(new Error('locked done'), { done: true });
  }
  if (AGENTBUILD) {
    // Sway 12-01 (CM-1025 4.3 speed check): ONE new film set built through the canvas agent, as a person asks for it (SENTENCE), then the
    // canvas left untouched until the job ends. Kept: the agent-gateway calls (status, method, path), every CineMap job / world read the
    // page makes (job label j1.., status, stage, pct, shots count, error / failure code), new canvas nodes, the shot clip cards' states and
    // the clip render frame. Job ids are replaced by labels (public repo); times are seconds after the sentence was sent.
    const ab = (result.agentbuild = { gateway: [], jobs: [], world: [], cards: [], timeline: [], frameAt: null, goneAt: null, firstNewNodeAt: null, firstJobAt: null, endedAt: null, final: null });
    let tS = null; const s = () => (tS ? Math.round((Date.now() - tS) / 1000) : -1);
    const firstScenes = new Set((cmNodes.first || []).map((n) => n.data.cinemap?.scene_id).filter(Boolean));
    const jobLab = new Map(); const lab = (id) => { if (!id) return null; if (!jobLab.has(id)) jobLab.set(id, `j${jobLab.size + 1}`); return jobLab.get(id); };
    const last = new Map();
    page.on('response', async (r) => { if (!tS) return; const u = r.url(); const { host, path: p } = pathCut(u); const m = r.request().method();
      if (/agent-gateway/.test(u) && m !== 'GET' && ab.gateway.length < 40) { ab.gateway.push(`${s()}s ${r.status()} ${m} ${p.replace(/^\/api\/agent-gateway(-stream)?\/v1/, '').slice(0, 60)}`); if (r.status() >= 400) log('gateway', ab.gateway[ab.gateway.length - 1]); return; }
      const jm = /\/external-apps\/cinemap\/(jobs|worlds)\/([0-9a-zA-Z_-]+)(\/[a-z-]+)?(\?|$)/.exec(u); if (!jm || host !== 'fe') return;
      if (m !== 'GET') { ab.world.push(`${s()}s ${r.status()} ${m} ${jm[1]}${jm[3] || ''}`); return; }
      if (r.status() >= 300) { const k = `${jm[1]}:${r.status()}`; if (last.get(k) == null && ab.world.length < 60) { last.set(k, 1); ab.world.push(`${s()}s ${r.status()} GET ${jm[1]}`); } return; }
      let d; try { d = await r.json(); } catch { return; } const w = d?.data ?? d; if (!w || typeof w !== 'object') return;
      const isJob = jm[1] === 'jobs'; if (!isJob && firstScenes.has(jm[2])) return;
      const id = isJob ? jm[2] : w.job_id || null; const pr = w.progress || {};
      const row = { t: s(), what: isJob ? 'job' : 'world', job: lab(id), status: w.status ?? null, stage: typeof (pr.stage ?? w.stage) === 'string' ? String(pr.stage ?? w.stage).slice(0, 24) : null, pct: typeof pr.pct === 'number' ? Math.round(pr.pct) : typeof pr.percent === 'number' ? Math.round(pr.percent) : null,
        shots: Array.isArray(w.result?.shots) ? w.result.shots.length : Array.isArray(w.shots) ? w.shots.length : null, code: w.error_code ? scrub(w.error_code).slice(0, 40) : null, failure: w.failure_code ? scrub(w.failure_code).slice(0, 40) : null, needsUser: w.needs_user ? true : undefined };
      if (isJob && ab.firstJobAt === null) { ab.firstJobAt = row.t; log('first job read at', row.t, 's'); }
      const key = `${row.what}:${row.job}`; const sig = JSON.stringify([row.status, row.stage, row.shots, row.code, row.failure, row.pct == null ? null : Math.floor(row.pct / 20)]);
      if (last.get(key) !== sig && ab.jobs.length < 200) { last.set(key, sig); ab.jobs.push(row); log('job', JSON.stringify(row)); }
      if (isJob && ['succeeded', 'failed', 'cancelled'].includes(row.status) && !ab.final) { ab.final = row; ab.endedAt = row.t; log('job ended', row.status, 'at', row.t, 's'); } });
    if (await page.getByText('Front desk', { exact: true }).nth(1).isVisible().catch(() => false)) { await page.mouse.click(631, 40); await sleep(1500); }
    const nodes0 = await page.locator('.react-flow__node').count().catch(() => 0); ab.nodes0 = nodes0; ab.worldCards0 = (cmNodes.first || []).filter((n) => n.type === 'cinemap-world').length;
    await page.keyboard.press('/'); await sleep(1500);
    const focused = () => page.evaluate(() => { const a = document.activeElement; return a ? `${a.tagName.toLowerCase()}${a.getAttribute('contenteditable') ? '[ce]' : ''}` : null; });
    ab.focus = await focused(); if (!/\[ce\]|textarea|input/.test(ab.focus || '')) { await page.mouse.click(700, 450); await page.keyboard.press('/'); await sleep(1500); ab.focus = `${await focused()} (after click)`; }
    if (!/\[ce\]|textarea/.test(ab.focus || '')) throw new Error('agentbuild: the agent input did not take focus; nothing sent');
    await page.keyboard.type(process.env.SENTENCE, { delay: 20 }); await sleep(500);
    ab.typed = await page.evaluate(() => { const a = document.activeElement; return a ? (a.value ?? a.textContent ?? '').length : 0; });
    await page.keyboard.press('Enter'); tS = Date.now(); ab.sentAtIso = new Date(tS).toISOString(); await shot(page, 'ab-sent'); log('sent the build sentence', JSON.stringify({ focus: ab.focus, typed: ab.typed, at: ab.sentAtIso }));
    const cardsNow = () => page.evaluate(() => [...document.querySelectorAll('[data-testid="cinemap-shot-clip"]')].map((e) => e.getAttribute('data-cinemap-clip-state') || '?').join(',')).catch(() => '');
    const WAIT_MS = Math.min(45, Number(process.env.CYCLES || 40)) * 60_000; let lastCards = null, quietSince = null;
    while (Date.now() - tS < WAIT_MS) {
      const c = await census(); const n = c.byKind?.clipRender?.n || 0; const t = s();
      if (n && ab.frameAt === null) { ab.frameAt = t; log('clip render frame up at', t, 's'); } if (!n && ab.frameAt !== null && ab.goneAt === null) { ab.goneAt = t; log('clip render frame gone at', t, 's'); }
      if (n) ab.goneAt = null;
      if (ab.firstNewNodeAt === null && (c.nodes || 0) > nodes0) { ab.firstNewNodeAt = t; log('new node on the canvas at', t, 's'); }
      const cards = await cardsNow(); if (cards !== lastCards && ab.cards.length < 80) { ab.cards.push(`${t}s ${cards}`); lastCards = cards; }
      if (ab.timeline.length < 400 && (ab.timeline.length === 0 || t - ab.timeline[ab.timeline.length - 1].t >= 30)) ab.timeline.push({ t, frame: n, nodes: c.nodes });
      // done: the job ended and no clip render frame / rendering card for 90 s (clips the job's shots start render in this page)
      const busy = n > 0 || /rendering|queued|pending|uploading/.test(cards);
      if (ab.final && !busy) { quietSince ??= Date.now(); if (Date.now() - quietSince > 90000) break; } else quietSince = null;
      if (t > 0 && t % 300 < 6) await shot(page, `ab-${t}s`);
      await sleep(5000);
    }
    ab.waitedS = s(); log('agentbuild', JSON.stringify(ab));
    await shot(page, 'ab-end');
    await page.reload({ waitUntil: 'domcontentloaded' }).catch(() => {});
    const r1 = Date.now() + 120000; while (Date.now() < r1 && !(await page.locator('.react-flow__node').count().catch(() => 0))) await sleep(2000); await sleep(15000);
    const clean = (v) => (typeof v === 'string' ? scrub(v).slice(0, 120) : v ?? null);
    result.cinemapNodesNew = cmNodes.list.filter((x) => !firstScenes.has(x.data.cinemap?.scene_id)).map((x) => { const c = x.data.cinemap; const clip = c.clip || null;
      return { type: x.type, role: c.role ?? (x.type === 'cinemap-world' ? 'world' : null), status: c.status ?? null, job: lab(c.job_id) ?? null, shots: Array.isArray(c.shots) ? c.shots.length : null, hasSrc: !!x.data.src, hasThumb: !!c.thumb_url, error: clean(c.error_code ?? null), failure: clean(c.failure_code ?? null), clip: clip ? { state: clip.state, code: clip.code ?? null, reason: clean(clip.reason), attempts: clip.attempts ?? null } : null }; });
    result.worldCardsAfter = cmNodes.list.filter((x) => x.type === 'cinemap-world').length;
    log('new cinemap nodes after reload', JSON.stringify(result.cinemapNodesNew)); await shot(page, 'ab-reloaded');
    throw Object.assign(new Error('agentbuild done'), { done: true });
  }
  if (process.env.MODE === 'reshootwait') {
    // Sway 11-30 (#11720 + #11727 + CineMap #2297 check): ONE reshoot, then the canvas left untouched (no mouse, no keys, no F): when the shot
    // card shows up, when the clip render frame comes up, the render's messages (state, pct, phase, upload_pct, reason), the shot cards' clip
    // state as the page shows them, and the clip render's `[clip-render] send <step> <pct>% <s>` lines (step, pct, seconds only).
    const rw = (result.reshootwait = { msgs: [], sendSteps: [], clipRenderLines: 0, timeline: [], cards: [], gateway: [], nodeCalls: [], frameAt: null, goneAt: null, ends: null, firstNewNodeAt: null, firstUploadingAt: null, firstCardUploadingAt: null, pausedSeen: 0 });
    await page.evaluate(() => { window.__clipMsgs = []; addEventListener('message', (e) => { const d = e.data; if (d && d.type === 'cinemap-clip-render' && window.__clipMsgs.length < 600) window.__clipMsgs.push({ at: Date.now(), state: String(d.state).slice(0, 12), pct: typeof d.pct === 'number' ? d.pct : null, phase: typeof d.phase === 'string' ? d.phase.slice(0, 12) : null, up: typeof d.upload_pct === 'number' ? d.upload_pct : null, reason: typeof d.reason === 'string' ? d.reason.slice(0, 20) : null }); }); });
    let tS = null; const s = () => (tS ? Math.round((Date.now() - tS) / 1000) : -1);
    const onCon = (m) => { const tx = m.text(); if (!/\[clip-render\]/.test(tx)) return; rw.clipRenderLines++; const q = /\bsend\s+([a-z_-]{1,16})\s+(-|\d{1,3})%\s+(\d+)s\b/.exec(tx); if (q && rw.sendSteps.length < 60) rw.sendSteps.push(`${s()}s send ${q[1]} ${q[2]}% ${q[3]}s`); };
    page.on('console', onCon);
    // canvas sync frames that carry a video / shot card (times only, no content)
    rw.wsCard = []; page.on('websocket', (ws) => { ws.on('framereceived', (f) => { if (!tS || rw.wsCard.length >= 30) return; const p = typeof f.payload === 'string' ? f.payload : ''; if (/"type"\s*:\s*"video"|shot_row|cinemap/.test(p)) rw.wsCard.push(`${s()}s ${p.length}B${/shot_row/.test(p) ? ' shot_row' : ''}${/"clip"/.test(p) ? ' clip' : ''}`); }); });
    page.on('response', (r) => { if (!tS) return; const u = r.url(); const { host, path: p } = pathCut(u);
      if (/agent-gateway/.test(u) && rw.gateway.length < 30 && r.request().method() !== 'GET') rw.gateway.push(`${s()}s ${r.status()} ${r.request().method()} ${p.replace(/^\/api\/agent-gateway(-stream)?\/v1/, '').slice(0, 60)}`);
      else if (host === 'fe' && /\/nodes|overview|clips/.test(p) && rw.nodeCalls.length < 40) rw.nodeCalls.push(`${s()}s ${r.status()} ${r.request().method()} ${p.replace(/^\/api\/[^/]+/, '').slice(0, 70)}`); });
    const cardsNow = () => page.evaluate(() => [...document.querySelectorAll('[data-testid="cinemap-shot-clip"]')].map((e) => ({ state: e.getAttribute('data-cinemap-clip-state'), up: e.getAttribute('data-cinemap-clip-uploading') === 'true', label: /Uploading clip|上传/.test(e.textContent || '') ? 'uploading' : /Rendering|渲染/.test(e.textContent || '') ? 'rendering' : /paused|暂停|background|后台/i.test(e.textContent || '') ? 'paused' : '' }))).catch(() => []);
    if (await page.getByText('Front desk', { exact: true }).nth(1).isVisible().catch(() => false)) { await page.mouse.click(631, 40); await sleep(1500); }
    const nodes0 = await page.locator('.react-flow__node').count().catch(() => 0); rw.nodes0 = nodes0;
    // the agent input: '/' first; a click on the canvas only when that does not focus it
    await page.keyboard.press('/'); await sleep(1500);
    const focused = () => page.evaluate(() => { const a = document.activeElement; return a ? `${a.tagName.toLowerCase()}${a.getAttribute('contenteditable') ? '[ce]' : ''}` : null; });
    rw.focus = await focused(); if (!/\[ce\]|textarea|input/.test(rw.focus || '')) { await page.mouse.click(700, 450); await page.keyboard.press('/'); await sleep(1500); rw.focus = `${await focused()} (after click)`; }
    if (!/\[ce\]|textarea/.test(rw.focus || '')) throw new Error('reshootwait: the agent input did not take focus; nothing sent');
    await page.keyboard.type(process.env.SENTENCE, { delay: 20 }); await sleep(500);
    rw.typed = await page.evaluate(() => { const a = document.activeElement; return a ? (a.value ?? a.textContent ?? '').length : 0; });
    await page.keyboard.press('Enter'); tS = Date.now(); await shot(page, 'rw-sent'); log('sent the reshoot sentence', JSON.stringify({ focus: rw.focus, typed: rw.typed }));
    const WAIT_MS = Number(process.env.CYCLES || 25) * 60_000; let lastLen = 0, endAt = null, lastCards = '';
    while (Date.now() - tS < WAIT_MS) {
      const c = await census(); const n = c.byKind?.clipRender?.n || 0; const t = s();
      if (n && rw.frameAt === null) { rw.frameAt = t; log('clip render frame up at', t, 's'); } if (!n && rw.frameAt !== null && rw.goneAt === null) { rw.goneAt = t; log('clip render frame gone at', t, 's'); }
      if (rw.firstNewNodeAt === null && (c.nodes || 0) > nodes0) { rw.firstNewNodeAt = t; log('new node on the canvas at', t, 's'); }
      const msgs = await page.evaluate(() => window.__clipMsgs || []).catch(() => []);
      for (const m of msgs.slice(lastLen)) { const row = { t: Math.round((m.at - tS) / 1000), state: m.state, pct: m.pct, phase: m.phase, up: m.up, reason: m.reason }; const prev = rw.msgs[rw.msgs.length - 1];
        if (m.state === 'paused') rw.pausedSeen++; if (m.phase === 'uploading' && rw.firstUploadingAt === null) { rw.firstUploadingAt = row.t; log('phase uploading at', row.t, 's'); }
        if (!prev || prev.state !== row.state || prev.phase !== row.phase || (row.pct ?? 0) - (prev.pct ?? 0) >= 10 || (row.up ?? 0) - (prev.up ?? 0) >= 25) { if (rw.msgs.length < 120) rw.msgs.push(row); }
        if (['done', 'failed'].includes(m.state) && !rw.ends) { rw.ends = { t: row.t, state: m.state }; endAt = Date.now(); log('clip', m.state, 'at', row.t, 's'); } }
      lastLen = msgs.length;
      const cards = await cardsNow(); const key = JSON.stringify(cards); if (key !== lastCards && rw.cards.length < 60) { rw.cards.push({ t, cards }); lastCards = key; }
      if (cards.some((x) => x.up) && rw.firstCardUploadingAt === null) rw.firstCardUploadingAt = t;
      if (rw.timeline.length < 300) rw.timeline.push({ t, frame: n, nodes: c.nodes });
      if (endAt && Date.now() - endAt > 20000) break;
      await sleep(3000);
    }
    log('reshootwait', JSON.stringify(rw));
    await shot(page, 'rw-end');
    await page.reload({ waitUntil: 'domcontentloaded' }).catch(() => {});
    const r1 = Date.now() + 120000; while (Date.now() < r1 && !(await page.locator('.react-flow__node').count().catch(() => 0))) await sleep(2000); await sleep(15000);
    const cut = (v) => (typeof v === 'string' ? v.slice(0, 8) : v ?? null); const clean = (v) => (typeof v === 'string' ? v.replace(/https?:\/\/\S+/g, '<url>').slice(0, 200) : v ?? null);
    result.cinemapNodes = cmNodes.list.map((n) => { const c = n.data.cinemap; const clip = c.clip || null;
      return { type: n.type, role: c.role ?? (n.type === 'cinemap-world' ? 'world' : null), status: c.status ?? null, hasSrc: !!n.data.src, clip: clip ? { state: clip.state, code: clip.code ?? null, reason: clean(clip.reason), pct: clip.pct ?? null, attempts: clip.attempts ?? null } : null }; });
    log('cinemap nodes after reload', JSON.stringify(result.cinemapNodes)); void cut;
    throw Object.assign(new Error('reshootwait done'), { done: true });
  }
  if (DIAG) {
    // Watch the film set cards for up to PLAY_SECONDS (default 20 → at least 120 s here) and print what they show, then the logs.
    const cards = () => page.evaluate(() => [...document.querySelectorAll('.react-flow__node')].filter((n) => /cinemap-world/.test(n.className) || n.querySelector('[data-testid^="cinemap-world"]')).slice(0, 6).map((n) => ({
      testids: [...new Set([...n.querySelectorAll('[data-testid]')].map((e) => e.getAttribute('data-testid')).filter((t) => /cinemap|error|fail|copy|load|empty|retry/i.test(t)))].slice(0, 25),
      iframes: [...n.querySelectorAll('iframe')].map((f) => { try { const x = new URL(f.src); return `${x.host.split('.')[0]}${x.pathname.replace(/[0-9a-f]{8}-[0-9a-f-]{27,}/gi, '<id>')} ${x.searchParams.get('embed') || ''}`; } catch { return '?'; } }),
      imgs: [...n.querySelectorAll('img')].map((i) => (i.complete ? (i.naturalWidth ? 'ok' : 'broken') : 'loading')).join(','),
    }))).catch((e) => ({ error: e.message.slice(0, 80) }));
    const until = Date.now() + Math.max(120, SECONDS) * 1000; result.cardTimeline = [];
    // Open the film set the way a person does: bring the card to the middle and double-click it (it may be drawn by the GPU, no DOM).
    const world = cmNodes.list.find((n) => n.type === 'cinemap-world');
    const at = world ? await centreNode(page, world, cmNodes.all || cmNodes.list).catch(() => null) : null;
    result.opened = { centred: !!at, zoom: at?.zoom ?? null };
    let pt = at;
    if (!pt && world) { // canvas-v2 draws on the GPU (no .react-flow__viewport): jump with the canvas's own node search by the card's title
      const title = [world.data?.title, world.data?.label, world.data?.name, world.data?.cinemap?.name].find((v) => typeof v === 'string' && v.trim());
      result.opened.hasTitle = !!title;
      if (title) pt = await focusBySearch(page, title.trim().slice(0, 40)).catch((e) => { result.opened.searchError = e.message.slice(0, 60); return null; });
      result.opened.searched = !!pt;
    }
    const at2 = pt;
    if (at2) { await page.mouse.dblclick(at2.x, at2.y); await sleep(3000); if (!(await page.locator('[data-testid="cinemap-world-detail-dialog"]').count().catch(() => 0))) { const b = page.locator('[data-testid="cinemap-world-enter"]').first(); if (await b.count().catch(() => 0)) { await b.click({ force: true }).catch(() => {}); result.opened.enterButton = true; } } log('double-clicked the film set at', sec(), 's'); }
    const opened = () => page.evaluate(() => { const d = document.querySelector('[data-testid="cinemap-world-detail-dialog"]'); if (!d) return { dialog: false };
      const words = [...d.querySelectorAll('*')].filter((e) => e.children.length === 0).map((e) => e.textContent.trim()).filter((t) => t && t.length < 140 && /404|not ?found|fail|error|couldn|can't|cannot|unable|belongs|copy|load|失败|无法|找不到|加载|复制|别人/i.test(t));
      return { dialog: true, testids: [...new Set([...d.querySelectorAll('[data-testid]')].map((e) => e.getAttribute('data-testid')))].slice(0, 40), iframes: [...d.querySelectorAll('iframe')].map((f) => { try { const x = new URL(f.src); return `${x.host.split('.')[0]}${x.pathname.replace(/[0-9a-f]{8}-[0-9a-f-]{27,}/gi, '<id>')}`; } catch { return '?'; } }), words: [...new Set(words)].slice(0, 12) }; }).catch((e) => ({ error: e.message.slice(0, 80) }));
    // each CineMap node viewer's own state (window.cmNode): state, revision set, shots count, errors it posted to the canvas (codes only)
    const viewers = async () => { const out = []; for (const f of page.frames()) { let u; try { u = new URL(f.url()); } catch { continue; } if (!/^pr-\d+\.cinemap\.space$/.test(u.host) || !u.pathname.startsWith('/p/')) continue;
      out.push(await f.evaluate(() => { const n = window.cmNode; if (!n) return { cmNode: false, ready: document.readyState };
        const errs = n.sent.filter((m) => m?.type === 'error').map((m) => `${m.payload?.code}`); const types = [...new Set(n.sent.map((m) => m?.type))];
        let dir = null; try { const D = window.__director; dir = D ? { stage: typeof D.stage?.has === 'function' ? !!D.stage.has() : null, shoots: Array.isArray(D.shoot?.list?.()) ? D.shoot.list().length : null } : 'none'; } catch (e) { dir = 'err'; }
        return { dir, state: n.state, rev: n.revision != null, shots: n.shots.length, polling: n.polling, streaming: n.streaming, stream: n.stream, parentOrigin: n.parentOrigin ? new URL(n.parentOrigin).host.split('.')[0] : null, posted: types, errors: errs, status: (document.getElementById('nv-status')?.textContent || '').slice(0, 80) }; }).catch((e) => ({ error: e.message.slice(0, 60) }))); } return out; };
    // the director lives in the editor iframe inside the viewer: films (shoot list) it can play / export, numbers only
    const editors = async () => { const out = []; for (const f of page.frames()) { let u; try { u = new URL(f.url()); } catch { continue; } if (!/^pr-\d+\.cinemap\.space$/.test(u.host) || !/\/editor\.html$/.test(u.pathname)) continue;
      out.push(await f.evaluate(() => { const D = window.__director; if (!D) return { director: false, workshop: !!window.__workshop };
        let films = null; try { films = (D.films?.() ?? null)?.map((x) => ({ T: +(+x.T || 0).toFixed(1), cuts: x.cuts?.length ?? 0, cur: !!x.current })) ?? null; } catch (e) { films = 'err'; }
        let shoots = null; try { shoots = Array.isArray(D.shoot?.list?.()) ? D.shoot.list().length : null; } catch { shoots = 'err'; }
        return { director: true, mode: typeof D.mode === 'string' ? D.mode.slice(0, 20) : typeof D.mode, films, shoots, stage: typeof D.stage?.has === 'function' ? !!D.stage.has() : null, kinds: window.__workshop?.KINDS ? Object.keys(window.__workshop.KINDS).length : null }; }).catch((e) => ({ error: String(e?.message).slice(0, 60) }))); } return out; };
    while (Date.now() < until) { result.cardTimeline.push({ t: sec(), viewers: await viewers(), editors: await editors(), opened: await opened() }); if (result.cardTimeline.length === 2) await shot(page, 'diag-opened'); await sleep(15000); }
    // scene ids as the canvas first loaded vs later: changed = the copy (adopt) happened
    const origSceneIds = new Set((cmNodes.first || []).map((n) => n.data.cinemap?.scene_id));
    result.cinemapNodes = cmNodes.list.map((n) => { const c = n.data.cinemap || {}; let oh = null; try { oh = c.origin ? new URL(c.origin).host : null; } catch {}
      return { type: n.type, sceneChanged: n.type === 'cinemap-world' ? !origSceneIds.has(c.scene_id) : null, status: c.status ?? null, originHost: oh ? hostLabel(oh) : null, hasThumb: !!c.thumb_url, hasTurntable: !!(c.turntable_url || c.turntable_video_url), job: c.job_id ? 'yes' : 'no', error: scrub(c.error_code ?? c.failure_code ?? c.error ?? '') || null, clip: c.clip ? { state: c.clip.state, code: c.clip.code ?? null } : null }; });
    // the node data as the canvas holds it now (the same overview read again)
    await page.reload({ waitUntil: 'domcontentloaded' }).catch(() => {}); await sleep(25000);
    result.afterReload = cmNodes.list.filter((n) => n.type === 'cinemap-world').map((n) => ({ status: n.data.cinemap?.status ?? null, sceneChanged: !origSceneIds.has(n.data.cinemap?.scene_id) }));
    result.afterReloadCards = await cards();
    Object.assign(result, { calls: diagLog.calls, failed: diagLog.failed, console: diagLog.console, pageErrors: diagLog.pageErrors, images: diagLog.images, directorLines });
    await shot(page, 'diag');
    throw Object.assign(new Error('diag done'), { done: true });
  }
  if (process.env.MODE === 'clipfetch') {
    // Sway 11-30 (Lark 4.4 flicker check): the delivered shot clips of the canvas's shot cards (data.src as the overview answers it), saved
    // on this Mac as clip-<i>.mp4 for the workflow to encrypt with the one-time video_key. Prints only index, render id prefix, bytes, status.
    const fs = await import('node:fs'), path = await import('node:path');
    // video nodes of the overview answer with an https src (data.src / url / video_url), else the page's <video> sources
    const srcOf = (d) => [d?.src, d?.url, d?.video_url, d?.videoUrl].find((v) => typeof v === 'string' && /^https:/.test(v));
    let shots = (cmNodes.all || []).filter((n) => /video/i.test(n.type) && srcOf(n.data)).map((n) => ({ src: srcOf(n.data), node: String(n.id || '').slice(0, 8), render: typeof n.data?.cinemap?.render_id === 'string' ? n.data.cinemap.render_id.slice(0, 8) : null, cinemap: !!n.data?.cinemap, from: 'node' }));
    if (!shots.length) shots = (await page.evaluate(() => [...document.querySelectorAll('video')].map((v) => v.currentSrc || v.src).filter((u) => /^https:/.test(u))).catch(() => [])).map((src) => ({ src, node: null, render: null, cinemap: null, from: 'dom' }));
    shots = [...new Map(shots.map((x) => [x.src, x])).values()].slice(0, 6);
    result.clipfetch = [];
    for (const [i, n] of shots.entries()) {
      const row = { i, render: n.render, node: n.node, cinemap: n.cinemap, from: n.from };
      try { const r = await fetch(n.src); row.status = r.status; if (r.ok) { const b = Buffer.from(await r.arrayBuffer()); row.bytes = b.length; fs.writeFileSync(path.join(OUT, `clip-${i}.mp4`), b); } } catch (e) { row.error = String(e?.message).slice(0, 60); }
      result.clipfetch.push(row);
    }
    log('clipfetch', JSON.stringify(result.clipfetch));
    // Lark 4.4: the 3-frame-period flicker check of each fetched clip (tests/flicker3.mjs, numbers only)
    { const { analyse, findFfmpeg } = await import('./flicker3.mjs'); let ff = null; try { ff = findFfmpeg(); } catch (e) { log('no ffmpeg', String(e?.message).slice(0, 80)); }
      if (ff) for (const row of result.clipfetch) { if (!row.bytes) continue; try { row.flicker = analyse(path.join(OUT, `clip-${row.i}.mp4`), ff); log(`flicker3 clip-${row.i}`, JSON.stringify(row.flicker)); } catch (e) { log('flicker3 failed', String(e?.message).slice(0, 120)); } } }
    // the clips' links, AES-256-GCM sealed with sha256(video_key) (masked one-time input): base64(iv 12 | ciphertext | tag 16)
    if (process.env.VIDEO_KEY && shots.length) { const c = await import('node:crypto'); const k = c.createHash('sha256').update(process.env.VIDEO_KEY).digest(); const iv = c.randomBytes(12); const ci = c.createCipheriv('aes-256-gcm', k, iv);
      const ct = Buffer.concat([ci.update(JSON.stringify(shots.map((x) => x.src))), ci.final()]); log('sealed links', Buffer.concat([iv, ct, ci.getAuthTag()]).toString('base64')); }
    throw Object.assign(new Error('clipfetch done'), { done: true });
  }
  if (process.env.MODE === 'clipwait') {
    // Sway 11-30 (4.1 clip check): the canvas left untouched (no mouse, no keys, no popup dismissing) while a shot card waits for its clip:
    // when the hidden clip render frame comes up, the render's own messages to the canvas (state, pct, reason: background), until it says
    // done / failed or the frame goes (or CYCLES minutes), then one reload and the cards' clip state as clipinfo prints it. Numbers only.
    const t0 = Date.now(); const WAIT_MS = Number(process.env.CYCLES || 20) * 60_000; const s = () => Math.round((Date.now() - t0) / 1000);
    await page.evaluate(() => { window.__clipMsgs = []; addEventListener('message', (e) => { const d = e.data; if (d && d.type === 'cinemap-clip-render' && window.__clipMsgs.length < 400) window.__clipMsgs.push({ at: Date.now(), state: String(d.state).slice(0, 12), pct: typeof d.pct === 'number' ? d.pct : null, reason: typeof d.reason === 'string' ? d.reason.slice(0, 20) : null }); }); });
    const cw = (result.clipwait = { frameAt: null, goneAt: null, ends: null, msgs: [], timeline: [], frameConsole: [] });
    page.on('console', (m) => { const f = m.location?.()?.url || ''; if (!/render=clips/.test(f) && !/clip-render/.test(f)) return; if (cw.frameConsole.length >= 40) return; const tx = m.text(); const tag = /^\[([\w-]{1,24})\]/.exec(tx); cw.frameConsole.push(`${s()}s ${m.type()} ${tag ? `[${tag[1]}] ` : ''}${scrub(tx.replace(/^\[[\w-]{1,24}\]\s*/, '')).replace(/「[^」]*」/g, '「…」').slice(0, 120)}`); });
    let seen = false, lastLen = 0, endAt = null;
    while (Date.now() - t0 < WAIT_MS) {
      const c = await census(); const n = c.byKind?.clipRender?.n || 0;
      if (n && cw.frameAt === null) { cw.frameAt = s(); seen = true; log('clip render frame up at', cw.frameAt, 's'); }
      if (!n && seen && cw.goneAt === null) { cw.goneAt = s(); log('clip render frame gone at', cw.goneAt, 's'); }
      const msgs = await page.evaluate(() => window.__clipMsgs || []).catch(() => []);
      for (const m of msgs.slice(lastLen)) { const row = { t: Math.round((m.at - t0) / 1000), state: m.state, pct: m.pct, reason: m.reason }; const prev = cw.msgs[cw.msgs.length - 1]; if (!prev || prev.state !== row.state || row.state !== 'rendering' || (row.pct ?? 0) - (prev.pct ?? 0) >= 10) cw.msgs.push(row); if (['done', 'failed'].includes(m.state) && !cw.ends) { cw.ends = { t: row.t, state: m.state }; endAt = Date.now(); log('clip', m.state, 'at', row.t, 's'); } }
      lastLen = msgs.length;
      if (cw.timeline.length < 200) cw.timeline.push({ t: s(), frame: n, nodes: c.nodes });
      if (endAt && Date.now() - endAt > 20000) break;
      if (seen && cw.goneAt !== null && Date.now() - t0 > (cw.goneAt + 30) * 1000) break;
      await sleep(10000);
    }
    log('clipwait', JSON.stringify(cw));
    await shot(page, 'clipwait-end');
    // the cards as the canvas reads them after a reload (the overview answer), as clipinfo prints them
    await page.reload({ waitUntil: 'domcontentloaded' }).catch(() => {});
    const r1 = Date.now() + 120000; while (Date.now() < r1 && !(await page.locator('.react-flow__node').count().catch(() => 0))) await sleep(2000); await sleep(15000);
    const cut = (v) => (typeof v === 'string' ? v.slice(0, 8) : v ?? null);
    const clean = (v) => (typeof v === 'string' ? v.replace(/https?:\/\/\S+/g, '<url>').slice(0, 200) : v ?? null);
    result.cinemapNodes = cmNodes.list.map((n) => { const c = n.data.cinemap; const clip = c.clip || null;
      return { node: cut(n.id || n.node_id), type: n.type, role: c.role ?? (n.type === 'cinemap-world' ? 'world' : null), status: c.status ?? null, pending: c.pending ?? null, render: cut(c.render_id), hasSrc: !!n.data.src,
        clip: clip ? { state: clip.state, code: clip.code ?? null, reason: clean(clip.reason), pct: clip.pct ?? null, attempts: clip.attempts ?? null } : null, error: clean(c.error ?? c.error_code ?? null) }; });
    log('cinemap nodes', JSON.stringify(result.cinemapNodes));
    throw Object.assign(new Error('clipwait done'), { done: true });
  }
  if (process.env.MODE === 'cardtimes') {
    // Sway 11-30: when each video / shot card was written and last changed (server times, ISO), its clip state and times; no ids, no content
    await sleep(20000);
    const iso = (v) => (typeof v === 'string' && /^\d{4}-\d\d-\d\dT/.test(v) ? v.slice(0, 23) : typeof v === 'number' ? new Date(v > 1e12 ? v : v * 1000).toISOString().slice(0, 23) : null);
    result.cardTimes = [...rawNodes.values()].filter((n) => /video/i.test(n.type) || n.data?.cinemap?.clip || n.data?.cinemap?.role === 'shot').map((n) => { const c = n.data?.cinemap || {}; const clip = c.clip || null;
      return { type: n.type, created: iso(n.created_at ?? n.createdAt), updated: iso(n.updated_at ?? n.updatedAt), version: typeof n.version === 'number' || /^\d+$/.test(String(n.version)) ? Number(n.version) : null, hasSrc: !!n.data?.src, role: c.role ?? null, hasCinemap: !!n.data?.cinemap, status: c.status ?? null,
        clip: clip ? { state: clip.state ?? null, at: iso(clip.at), pct: clip.pct ?? null, attempts: clip.attempts ?? null, code: clip.code ?? null, keys: Object.keys(clip).filter((k) => /^[\w-]{1,24}$/.test(k)).slice(0, 15) } : null,
        cinemapTimes: Object.fromEntries(Object.entries(c).filter(([k, v]) => /(_at|At)$/.test(k) && iso(v)).map(([k, v]) => [k, iso(v)])) }; }).sort((a, b) => String(a.created).localeCompare(String(b.created)));
    result.nodesSeen = rawNodes.size; log('now', new Date().toISOString()); log('card times', JSON.stringify(result.cardTimes));
    throw Object.assign(new Error('cardtimes done'), { done: true });
  }
  if (process.env.MODE === 'clipinfo') {
    // Sway 11-28: what the shot cards say about their clips (state, code, the runner's reason), the groups per job. Ids cut to 8, no names,
    // URLs taken out of the reasons.
    const cut = (v) => (typeof v === 'string' ? v.slice(0, 8) : v ?? null);
    const clean = (v) => (typeof v === 'string' ? v.replace(/https?:\/\/\S+/g, '<url>').slice(0, 200) : v ?? null);
    result.cinemapNodes = cmNodes.list.map((n) => { const c = n.data.cinemap; const clip = c.clip || null;
      return { node: cut(n.id || n.node_id), type: n.type, role: c.role ?? (n.type === 'cinemap-world' ? 'world' : null), status: c.status ?? null, pending: c.pending ?? null, job: cut(c.job_id), shot: cut(c.shot_id), render: cut(c.render_id), scene: cut(c.scene_id), parent: cut(n.parent_id || n.parentId),
        hasSrc: !!n.data.src, clip: clip ? { state: clip.state, code: clip.code ?? null, reason: clean(clip.reason), pct: clip.pct ?? null, at: clip.at ?? null, attempts: clip.attempts ?? null } : null,
        error: clean(c.error ?? c.error_code ?? null) }; });
    log('cinemap nodes', JSON.stringify(result.cinemapNodes));
    await shot(page, 'clipinfo');
    throw Object.assign(new Error('clipinfo done'), { done: true });
  }
  result.env = await page.evaluate(() => ({ dpr: devicePixelRatio, cores: navigator.hardwareConcurrency, w: innerWidth, h: innerHeight })).catch(() => null);
  result.asLoaded = await sample('1-as-loaded');
  if (process.env.MODE === 'reshoot') {
    // Sway 11-28: measure while a clip renders. Ask the canvas agent (SENTENCE) to reshoot one shot, then sample back to back
    // (SECONDS each) until the clip render frame has come and gone (+1 sample), or 15 min.
    if (await page.getByText('Front desk', { exact: true }).nth(1).isVisible().catch(() => false)) { await page.mouse.click(631, 40); await sleep(1500); }
    // What happened after the sentence: agent-gateway calls (status, run id prefix) and CineMap / world API calls (method, path, status).
    const diag = (result.diag = { gateway: [], runs: [], cinemap: [] });
    const pathOf = (u) => { try { const x = new URL(u); return x.host.split('.')[0] + x.pathname.replace(/[0-9a-f]{8}-[0-9a-f-]{27,}/g, '<id>').slice(0, 80); } catch { return '?'; } };
    page.on('response', (r) => { const u = r.url(); const t = Math.round((Date.now() - (globalThis.__tSent || Date.now())) / 1000);
      if (/agent-gateway/.test(u) && diag.gateway.length < 40) diag.gateway.push(`${t}s ${r.status()} ${r.request().method()} ${pathOf(u)}`);
      else if (/cinemap|world/i.test(u) && !/\.(js|css|png|jpg|webp|woff2?)(\?|$)/.test(u) && diag.cinemap.length < 60) diag.cinemap.push(`${t}s ${r.status()} ${r.request().method()} ${pathOf(u)}`); });
    page.on('request', (r) => { const m = r.url().match(/runs\/([0-9a-f-]{36})/); if (m && !diag.runs.includes(m[1].slice(0, 8))) diag.runs.push(m[1].slice(0, 8)); });
    const input = page.locator('textarea, [contenteditable="true"]').last();
    await page.mouse.click(700, 450); await page.keyboard.press('/'); await sleep(1500);
    diag.focus = await page.evaluate(() => { const a = document.activeElement; return a ? `${a.tagName.toLowerCase()}${a.getAttribute('contenteditable') ? '[ce]' : ''}` : null; });
    await page.keyboard.type(process.env.SENTENCE, { delay: 20 }); await sleep(500);
    diag.typedChars = await page.evaluate(() => { const a = document.activeElement; return a ? (a.value ?? a.textContent ?? '').length : 0; });
    await page.keyboard.press('Enter'); await shot(page, 'r-sent');
    globalThis.__tSent = Date.now();
    const tSent = Date.now(); log('sent the reshoot sentence', JSON.stringify({ focus: diag.focus, typed: diag.typedChars }));
    void input;
    result.timeline = []; let seen = false, goneAfter = 0;
    const RESHOOT_MS = Number(process.env.CYCLES || 15) * 60_000; // reshoot mode: CYCLES = minutes to wait for the render
    while (Date.now() - tSent < RESHOOT_MS) {
      const o = await sample(`r-${Math.round((Date.now() - tSent) / 1000)}s`);
      const kinds = o.after?.byKind || {}; const render = (kinds.clipRender?.n || 0) > 0;
      const cr = o.cinemapFrames.find((f) => f.kind === 'clipRender');
      result.timeline.push({ t: Math.round((Date.now() - tSent) / 1000), render, iframes: Object.fromEntries(Object.entries(kinds).map(([k, v]) => [k, v.n])),
        fps: o.page?.fps, p95: o.page?.p95, over50: o.page?.over50, longMs: o.page?.longMs, longMax: o.page?.longMax, heapMB: o.page?.heapMB,
        renderFps: cr?.fps ?? null, renderLongMs: cr?.longMs ?? null });
      if (render) seen = true; else if (seen && ++goneAfter >= 2) break;
    }
    result.renderSeen = seen; log('diag', JSON.stringify(diag));
    await shot(page, 'r-end');
  }
  await page.mouse.move(result.env?.w ? result.env.w * 0.7 : 900, 400); await page.keyboard.press('f').catch(() => {}); await sleep(4000);
  result.fit = await sample('2-fit');
  // Cause check: hide every CineMap iframe and sample again.
  result.hiddenCount = await page.evaluate(() => { let n = 0; for (const f of document.querySelectorAll('iframe')) { try { if (/cinemap/.test(new URL(f.src, location.href).host)) { f.dataset.clHid = f.style.display; f.style.display = 'none'; n++; } } catch {} } return n; });
  await sleep(2000);
  result.cinemapHidden = await sample('3-cinemap-hidden');
  await page.evaluate(() => { for (const f of document.querySelectorAll('iframe[data-cl-hid]')) { f.style.display = f.dataset.clHid; delete f.dataset.clHid; } }).catch(() => {});
} catch (e) { if (e?.done) { log('done'); } else { result.error = String(e?.message || e); log('ERROR', result.error); await shot(page, 'error'); } }
finally { if (result.cloneTrace) log('cloneTrace', JSON.stringify(result.cloneTrace)); save(); await ctx.close(); }
