// CM-1371: do the film set's shot clips keep rendering while the tab is really in the background (Google Chrome on this Mac, no emulation)?
// The bundle holds the clip render page's code from the PR plus stand-in pages around it (a fake clip queue, a stand-in editor that
// settles on its main loop and renders each clip frame by frame through the real encoder). Served from 127.0.0.1; nothing goes online.
// Scenarios (each in a fresh Chrome window):
//  new-late  : the tab goes behind another tab at once; the clips only appear in the queue after 330 s (so they start once Chrome's
//              5-minute intensive throttling applies); 4 clips × 20 s. Pass = all done while hidden, no pause, no hand-back.
//  new-mid   : visible at first; hidden right after the first claim (mid open / settle); 3 clips × 30 s.
//  old-late  : the same page with ?keep=off (the behaviour before the PR): hidden at once, clips appear after 20 s; watched for 150 s.
import { chromium } from 'playwright';
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { openBundle } from './bundle.mjs';
const { OUT, log, result, save, sleep } = await import('./lib.mjs');

const ROOT = await openBundle('cm1371');
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.mjs': 'text/javascript', '.json': 'application/json' };
const srv = http.createServer((q, s) => { const p = path.join(ROOT, decodeURIComponent(new URL(q.url, 'http://x').pathname)); if (!p.startsWith(ROOT) || !fs.existsSync(p) || fs.statSync(p).isDirectory()) { s.writeHead(404); return s.end(); } s.writeHead(200, { 'content-type': TYPES[path.extname(p)] || 'application/octet-stream', 'cache-control': 'no-store' }); fs.createReadStream(p).pipe(s); });
await new Promise((r) => srv.listen(8765, '127.0.0.1', r));
const BASE = 'http://127.0.0.1:8765/bg-e2e/top.html?render=clips&canvas=c1&embed=node&auth=canvas&runner=1';

function mp4Info(buf) {
  const boxes = (b, s, e, out = {}) => { for (let p = s; p + 8 <= e;) { let size = b.readUInt32BE(p); const type = b.toString('latin1', p + 4, p + 8); let h = 8; if (size === 1) { size = Number(b.readBigUInt64BE(p + 8)); h = 16; } if (size < h) break; (out[type] ??= []).push([p + h, p + size]); p += size; } return out; };
  const top = boxes(buf, 0, buf.length), [ms, me] = top.moov[0], moov = boxes(buf, ms, me);
  const mvhd = moov.mvhd[0][0], v = buf[mvhd], mts = buf.readUInt32BE(mvhd + (v ? 20 : 12)), mdur = v ? Number(buf.readBigUInt64BE(mvhd + 24)) : buf.readUInt32BE(mvhd + 16);
  const tracks = moov.trak.map(([s, e]) => { const t = boxes(buf, s, e), md = boxes(buf, ...t.mdia[0]), mdhd = md.mdhd[0][0], vv = buf[mdhd];
    const ts = buf.readUInt32BE(mdhd + (vv ? 20 : 12)), dur = vv ? Number(buf.readBigUInt64BE(mdhd + 24)) : buf.readUInt32BE(mdhd + 16);
    const mi = boxes(buf, ...md.minf[0]), sb = boxes(buf, ...mi.stbl[0]), samples = buf.readUInt32BE(sb.stsz[0][0] + 8);
    return { duration_s: +(dur / ts).toFixed(3), samples }; });
  return { duration_s: +(mdur / mts).toFixed(3), tracks, bytes: buf.length };
}

async function scenario(name, { query, hideAtStart, hideAfterClaim, wantDone, limitS }) {
  const browser = await chromium.launch(process.env.CHROME_PATH ? { executablePath: process.env.CHROME_PATH, headless: true } : { channel: process.env.CHROME_CHANNEL || 'chrome', headless: process.env.HEADLESS === '1' });
  const ctx = await browser.newContext({ viewport: { width: 1000, height: 700 } });
  const page = await ctx.newPage();
  const errors = []; page.on('pageerror', (e) => errors.push(e.message.slice(0, 200)));
  page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text().slice(0, 200)); });
  const t0 = Date.now(), at = () => Math.round((Date.now() - t0) / 1000);
  await page.goto(`${BASE}&${query}`);
  let cover = null, hidMethod = null;
  const hide = async () => {
    cover = await ctx.newPage(); await cover.goto('about:blank'); await cover.bringToFront(); await sleep(1500);
    let vis = await page.evaluate(() => document.visibilityState); hidMethod = 'tab';
    if (vis !== 'hidden') { // a new page may open as its own window: minimise the test window instead
      const cdp = await ctx.newCDPSession(page); const { windowId } = await cdp.send('Browser.getWindowForTarget'); await cdp.send('Browser.setWindowBounds', { windowId, bounds: { windowState: 'minimized' } }); await sleep(1500);
      vis = await page.evaluate(() => document.visibilityState); hidMethod = 'minimised';
    }
    log(name, 'hidden via', hidMethod, '→', vis); return vis;
  };
  let hidAt = null, hiddenOk = null;
  if (hideAtStart) { await sleep(1000); hiddenOk = (await hide()) === 'hidden'; hidAt = at(); }
  const sample = () => page.evaluate(() => {
    const L = window.__log ?? [], last = [...L].reverse().find((x) => x.msg === 'rendering' && x.pct != null);
    let kr = null, ef = null, now = null; try { const st = document.getElementById('studio').contentWindow; kr = st.__keepRunning?.state?.() ?? null; const ed = st.document.getElementById('ws').contentWindow; ef = ed.__workshop.frames; now = ed.__now ? { ...ed.__now } : null; } catch {}
    return { vis: document.visibilityState, done: L.filter((x) => x.msg === 'done').length, doneHidden: L.filter((x) => x.msg === 'done' && x.hidden).length, pct: last?.pct ?? null, paused: L.filter((x) => x.msg === 'paused').length, claims: L.filter((x) => x.call === 'claim').length, releases: L.filter((x) => x.call === 'release').length, fails: L.filter((x) => x.call === 'fail').length, ef, clip: now && `${String(now.id || '').slice(-2)}:${now.stage}:${now.i}/${now.n}`, kr: kr && `${kr.active ? 'active' : 'idle'}/${kr.holds}/${kr.worker ? 'w' : '-'}` };
  });
  const timeline = [];
  while (at() < limitS) {
    await sleep(5000);
    const s = await sample().catch((e) => ({ err: String(e?.message || e).slice(0, 80) })); s.t = at(); timeline.push(s);
    if (hideAfterClaim && hidAt == null && s.claims >= 1) { hiddenOk = (await hide()) === 'hidden'; hidAt = at(); }
    if (timeline.length % 6 === 0) log(name, JSON.stringify(s));
    if (s.done >= wantDone) break;
  }
  const final = await sample().catch(() => null);
  const clips = await page.evaluate(() => { try { const ed = document.getElementById('studio').contentWindow.document.getElementById('ws').contentWindow; return Object.entries(ed.__clips ?? {}).map(([k, c]) => { const u = new Uint8Array(c.buf); let x = ''; for (let i = 0; i < u.length; i += 0x8000) x += String.fromCharCode.apply(null, u.subarray(i, i + 0x8000)); return { id: k.slice(-2), frames: c.frames, T: c.T, settleMs: c.settleMs, ms: c.ms, b64: btoa(x) }; }); } catch (e) { return String(e); } }).catch((e) => String(e));
  const L = await page.evaluate(() => window.__log).catch(() => []);
  const out = { name, hidMethod, hiddenOk, hidAt, final, seconds: at(), errors: errors.slice(0, 10), clips: [] };
  // each clip as Chrome sees it: written to disk, its MP4 boxes read, then played in a visible tab (duration, size, decoded frames)
  if (Array.isArray(clips)) for (const c of clips) {
    const buf = Buffer.from(c.b64, 'base64'), f = path.join(OUT, `${name}-${c.id}.mp4`); fs.writeFileSync(f, buf);
    out.clips.push({ id: c.id, expectFrames: c.frames, expectSeconds: c.T, settleMs: c.settleMs, renderMs: c.ms, mp4: mp4Info(buf) });
  }
  if (cover) await cover.close().catch(() => {});
  await page.bringToFront().catch(() => {});
  for (const c of out.clips) {
    c.play = await page.evaluate(async (b64) => {
      const bin = atob(b64), u = new Uint8Array(bin.length); for (let i = 0; i < bin.length; i++) u[i] = bin.charCodeAt(i);
      const v = document.createElement('video'); v.muted = true; v.src = URL.createObjectURL(new Blob([u], { type: 'video/mp4' })); document.body.append(v);
      await new Promise((r) => { v.onloadedmetadata = r; v.onerror = r; setTimeout(r, 10000); });
      let n = 0; const cb = () => { n++; v.requestVideoFrameCallback(cb); }; v.requestVideoFrameCallback(cb); v.playbackRate = 4; await v.play().catch(() => {});
      await new Promise((r) => { v.onended = r; setTimeout(r, 30000); });
      const o = { duration: +(v.duration || 0).toFixed(3), w: v.videoWidth, h: v.videoHeight, err: v.error?.code ?? null, presented: v.getVideoPlaybackQuality?.().totalVideoFrames ?? null, callbacks: n }; v.remove(); return o;
    }, (clips.find((x) => x.id === c.id) || {}).b64 || '').catch((e) => ({ err: String(e?.message || e).slice(0, 80) }));
  }
  fs.writeFileSync(path.join(OUT, `${name}.json`), JSON.stringify({ ...out, timeline, log: L }, null, 1));
  log(name, 'RESULT', JSON.stringify(out));
  await browser.close();
  return out;
}

try {
  result.chrome = 'Google Chrome (channel chrome), headed, real background';
  const Q = process.env.QUICK === '1'; // local dry run of this script only
  result.newLate = await scenario('new-late', { query: `n=${Q ? 2 : 4}&seconds=${Q ? 2 : 20}&avail=${Q ? 3 : 330}`, hideAtStart: true, wantDone: Q ? 2 : 4, limitS: Q ? 60 : 660 });
  result.newMid = await scenario('new-mid', { query: `n=${Q ? 2 : 3}&seconds=${Q ? 2 : 30}`, hideAfterClaim: true, wantDone: Q ? 2 : 3, limitS: Q ? 60 : 300 });
  result.oldLate = await scenario('old-late', { query: `n=2&seconds=4&avail=${Q ? 3 : 20}&keep=off`, hideAtStart: true, wantDone: 2, limitS: Q ? 40 : 150 });
} catch (e) { result.error = String(e?.stack || e).slice(0, 600); log('ERROR', result.error); }
finally { save(); srv.close(); }
