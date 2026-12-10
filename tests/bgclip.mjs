// CM-1371: do the film set's shot clips keep rendering while the tab is really in the background (Google Chrome on this Mac, no emulation)?
// The bundle holds the clip render page's code from the PR plus stand-in pages around it (a fake clip queue, a stand-in editor that
// settles on its main loop and renders each clip frame by frame through the real encoder). Served from 127.0.0.1; nothing goes online.
// Scenarios (each in a fresh Chrome window):
//  new-mid       : claimed in front, hidden right after the claim (mid open / settle); 3 clips × 30 s. Pass = all done hidden, no hand-back.
//  new-warm-late : first clip done in front, then hidden; clips 2-4 enter the queue 330 s later (past the 5-minute throttling); claim delay recorded.
//  new-cold      : hidden from the start: no claim expected until back in front (keep-running not up yet), then all done.
//  old-mid       : ?keep=off (before the PR), hidden after the claim: paused / handed back.
import { chromium } from 'playwright';
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { openBundle } from './bundle.mjs';
const { OUT, log, result, save, sleep } = await import('./lib.mjs');

const ROOT = await openBundle('cm1371');
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.mjs': 'text/javascript', '.json': 'application/json' };
// /__visprobe: a bare page that reports its own visibility (and a 1 s timer tick count) to /__vis; used by rawHideCheck, no Playwright in the way
const visLog = [];
const VISPROBE = `<!doctype html><title>vis probe</title><script>const id=new URLSearchParams(location.search).get('id');let ticks=0;const say=(why)=>fetch('/__vis?id='+id+'&why='+why+'&state='+document.visibilityState+'&ticks='+ticks,{cache:'no-store'}).catch(()=>{});document.addEventListener('visibilitychange',()=>say('change'));setInterval(()=>{ticks++;if(ticks%2===0)say('tick');},1000);say('load');</script>`;
// Playwright-free driving (scenarioRaw): the page reports itself. /__reporter.js is added to top.html when it carries ?scen=<name>;
// every 2 s (and on each visibility change) it POSTs its sample + __log to /__report and takes back one command (batch2 / clips / play).
const REP = {}; // scen → { last, log, at, cmds: [], clips, play, batch2Wall }
const REPORTER = `const scen=new URLSearchParams(location.search).get('scen');let busy=false;
const sample=()=>{const L=window.__log??[],last=[...L].reverse().find((x)=>x.msg==='rendering'&&x.pct!=null);let kr=null,ef=null,now=null;try{const st=document.getElementById('studio').contentWindow;kr=st.__keepRunning?.state?.()??null;const ed=st.document.getElementById('ws').contentWindow;ef=ed.__workshop.frames;now=ed.__now?{...ed.__now}:null;}catch{}
return{wall0:window.__wall0,vis:document.visibilityState,done:L.filter((x)=>x.msg==='done').length,doneHidden:L.filter((x)=>x.msg==='done'&&x.hidden).length,pct:last?.pct??null,paused:L.filter((x)=>x.msg==='paused').length,claims:L.filter((x)=>x.call==='claim').length,releases:L.filter((x)=>x.call==='release').length,fails:L.filter((x)=>x.call==='fail').length,ef,clip:now&&String(now.id||'').slice(-2)+':'+now.stage+':'+now.i+'/'+now.n,kr:kr&&((kr.active?'active':'idle')+'/'+kr.holds+'/'+(kr.worker?'w':'-'))};};
const post=(what,body)=>fetch('/__'+what+'?scen='+scen,{method:'POST',body:JSON.stringify(body)}).then((r)=>r.json()).catch(()=>({}));
const clips=()=>{try{const ed=document.getElementById('studio').contentWindow.document.getElementById('ws').contentWindow;return Object.entries(ed.__clips??{}).map(([k,c])=>{const u=new Uint8Array(c.buf);let x='';for(let i=0;i<u.length;i+=0x8000)x+=String.fromCharCode.apply(null,u.subarray(i,i+0x8000));return{id:k.slice(-2),frames:c.frames,T:c.T,settleMs:c.settleMs,ms:c.ms,b64:btoa(x)};});}catch(e){return String(e);}};
const play=async()=>{const out=[];let ed=null;try{ed=document.getElementById('studio').contentWindow.document.getElementById('ws').contentWindow;}catch{}
for(const [k,c] of Object.entries(ed?.__clips??{})){const v=document.createElement('video');v.muted=true;v.src=URL.createObjectURL(new Blob([c.buf],{type:'video/mp4'}));document.body.append(v);
await new Promise((r)=>{v.onloadedmetadata=r;v.onerror=r;setTimeout(r,10000);});let n=0;const cb=()=>{n++;v.requestVideoFrameCallback(cb);};v.requestVideoFrameCallback(cb);v.playbackRate=4;await v.play().catch(()=>{});
await new Promise((r)=>{v.onended=r;setTimeout(r,30000);});out.push({id:k.slice(-2),duration:+(v.duration||0).toFixed(3),w:v.videoWidth,h:v.videoHeight,err:v.error?.code??null,presented:v.getVideoPlaybackQuality?.().totalVideoFrames??null,callbacks:n});v.remove();}return out;};
const tick=async()=>{if(busy)return;busy=true;try{const c=await post('report',{s:sample(),log:window.__log??[]});
if(c.do==='batch2'){window.__startBatch2();await post('ack',{batch2Wall:Date.now()});}
if(c.do==='clips')await post('clips',{clips:clips()});
if(c.do==='play')await post('play',{play:await play()});}finally{busy=false;}};
document.addEventListener('visibilitychange',tick);setInterval(tick,2000);tick();`;
const readBody = (q) => new Promise((r) => { const b = []; q.on('data', (c) => b.push(c)); q.on('end', () => { try { r(JSON.parse(Buffer.concat(b).toString() || '{}')); } catch { r({}); } }); });
const srv = http.createServer(async (q, s) => { { const u = new URL(q.url, 'http://x'), scen = u.searchParams.get('scen');
  if (u.pathname === '/__reporter.js') { s.writeHead(200, { 'content-type': 'text/javascript' }); return s.end(REPORTER); }
  if (scen && /^\/__(report|ack|clips|play)$/.test(u.pathname)) { const R = REP[scen] ??= { cmds: [] }, b = await readBody(q), what = u.pathname.slice(3);
    if (what === 'report') { R.last = { ...b.s, at: Date.now() }; R.log = b.log; } else if (what === 'ack') R.batch2Wall = b.batch2Wall; else R[what] = b[what];
    s.writeHead(200, { 'content-type': 'application/json' }); return s.end(JSON.stringify(what === 'report' && R.cmds.length ? { do: R.cmds.shift() } : {})); }
  if (scen && u.pathname === '/bg-e2e/top.html') { const html = fs.readFileSync(path.join(ROOT, 'bg-e2e/top.html'), 'utf8'); s.writeHead(200, { 'content-type': 'text/html' }); return s.end(html + '<script type="module" src="/__reporter.js"></script>'); } }
  { const u = new URL(q.url, 'http://x'); if (u.pathname === '/__vis') { visLog.push({ t: Date.now(), ...Object.fromEntries(u.searchParams) }); s.writeHead(204); return s.end(); } if (u.pathname === '/__visprobe') { s.writeHead(200, { 'content-type': 'text/html' }); return s.end(VISPROBE); } } const p = path.join(ROOT, decodeURIComponent(new URL(q.url, 'http://x').pathname)); if (!p.startsWith(ROOT) || !fs.existsSync(p) || fs.statSync(p).isDirectory()) { s.writeHead(404); return s.end(); } s.writeHead(200, { 'content-type': TYPES[path.extname(p)] || 'application/octet-stream', 'cache-control': 'no-store' }); fs.createReadStream(p).pipe(s); });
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

// A real person's Chrome: Playwright's defaults switch off background timer throttling, renderer backgrounding and occluded-window
// detection, and emulate focus on every page (a tab put behind another one still reads 'visible'). All of that is undone here.
const REAL_ARGS_OFF = ['--disable-background-timer-throttling', '--disable-renderer-backgrounding', '--disable-backgrounding-occluded-windows', '--disable-ipc-flooding-protection'];
const launchReal = () => chromium.launch(process.env.CHROME_PATH
  ? { executablePath: process.env.CHROME_PATH, headless: true, ignoreDefaultArgs: REAL_ARGS_OFF }
  : { channel: process.env.CHROME_CHANNEL || 'chrome', headless: process.env.HEADLESS === '1', ignoreDefaultArgs: REAL_ARGS_OFF });
async function realVisibility(ctx, page) { try { const c = await ctx.newCDPSession(page); await c.send('Emulation.setFocusEmulationEnabled', { enabled: false }); return true; } catch (e) { log('focus emulation could not be turned off', String(e?.message || e).slice(0, 120)); return false; } }
// Before any scenario: can this machine really put the tab in the background? (cover tab, then minimised window) → which way works, or none
// The same question without Playwright: Google Chrome started directly (own throwaway profile, so the person's Chrome is not touched),
// tab A opened, then tab B opened in the same window (comes to the front). Does A report 'hidden', and do its timers slow down?
async function rawHideCheck() {
  const { spawn } = await import('node:child_process'), os = await import('node:os');
  const bin = process.env.CHROME_BIN || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
  if (!fs.existsSync(bin)) return { ok: false, err: 'no Chrome binary' };
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bgraw-')), args = [`--user-data-dir=${dir}`, '--no-first-run', '--no-default-browser-check'];
  const a = spawn(bin, [...args, '--new-window', 'http://127.0.0.1:8765/__visprobe?id=A'], { stdio: 'ignore' });
  await sleep(6000);
  const b = spawn(bin, [...args, 'http://127.0.0.1:8765/__visprobe?id=B'], { stdio: 'ignore' }); // same profile: a new tab in the running Chrome
  const tB = Date.now(); await sleep(70000);
  const A = visLog.filter((x) => x.id === 'A'), lastA = A[A.length - 1];
  const out = { aReports: A.length, aStates: [...new Set(A.map((x) => x.state))], aChange: A.filter((x) => x.why === 'change').map((x) => `${((x.t - tB) / 1000).toFixed(1)}s ${x.state}`), bSeen: visLog.some((x) => x.id === 'B'),
    aTicksAfterB: lastA ? Number(lastA.ticks) - Number((A.filter((x) => x.t <= tB).pop() || { ticks: 0 }).ticks) : null };
  out.ok = A.some((x) => x.t > tB && x.state === 'hidden');
  try { a.kill(); b.kill(); } catch {} await sleep(1500); try { fs.rmSync(dir, { recursive: true, force: true }); } catch {}
  log('RAWHIDECHECK', JSON.stringify(out)); return out;
}

// Playwright-free scenario (run #206/#207: under Playwright the tab never reads 'hidden', started directly it does).
// Google Chrome started directly with its own throwaway profile and a local DevTools HTTP port: /json/new opens a cover tab in front
// (hides ours), /json/activate brings ours back, /json/close closes. No WebSocket client, so nothing emulates focus or visibility;
// the page reports itself (REPORTER above). Same measurements as scenario().
const DT = 'http://127.0.0.1:9223';
const dt = async (p, method = 'GET') => { const r = await fetch(DT + p, { method }); const t = await r.text(); try { return JSON.parse(t); } catch { return t; } };
async function scenarioRaw(name, { query, hideAtStart, hideAfterClaim, hideAfterDone, showAfterS, wantDone, limitS }) {
  const { spawn } = await import('node:child_process'), os = await import('node:os');
  const bin = process.env.CHROME_BIN || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bgclip-')), R = REP[name] = { cmds: [] };
  const url = `${BASE}&${query}&scen=${name}`;
  const proc = spawn(bin, [`--user-data-dir=${dir}`, '--remote-debugging-port=9223', '--no-first-run', '--no-default-browser-check', '--window-size=1000,760', ...(process.env.CHROME_ARGS || '').split(' ').filter(Boolean), '--new-window', url], { stdio: 'ignore' });
  const t0 = Date.now(), at = () => Math.round((Date.now() - t0) / 1000);
  let me = null; for (let i = 0; i < 60 && !me; i++) { await sleep(500); const L = await dt('/json/list').catch(() => []); me = Array.isArray(L) ? L.find((x) => x.type === 'page' && String(x.url).includes(`scen=${name}`)) : null; }
  if (!me) { try { proc.kill(); } catch {} throw new Error(`${name}: Chrome did not open the page`); }
  for (let i = 0; i < 40 && !R.last; i++) await sleep(500); // first report = the page is up
  let cover = null, hidAt = null, hiddenOk = null, shownAt = null, batch2Wall = null;
  const vis = async () => { const t = Date.now(); for (let i = 0; i < 10; i++) { await sleep(500); if (R.last?.at > t) break; } return R.last?.vis ?? null; };
  const hide = async () => { cover = await dt('/json/new?about:blank', 'PUT'); await sleep(1000); const v = await vis(); log(name, 'hidden via cover tab →', v); return v; };
  const show = async () => { await dt(`/json/activate/${me.id}`); if (cover?.id) await dt(`/json/close/${cover.id}`).catch(() => {}); cover = null; await sleep(1000); const v = await vis(); log(name, 'back in front →', v); return v; };
  if (hideAtStart) { hiddenOk = (await hide()) === 'hidden'; hidAt = at(); }
  const timeline = [];
  while (at() < limitS) {
    await sleep(5000);
    const s = { ...(R.last ?? {}), t: at(), age: R.last ? +((Date.now() - R.last.at) / 1000).toFixed(1) : null }; timeline.push(s);
    if (hideAfterClaim && hidAt == null && s.claims >= 1) { hiddenOk = (await hide()) === 'hidden'; hidAt = at(); }
    if (hideAfterDone && hidAt == null && s.done >= 1) { hiddenOk = (await hide()) === 'hidden'; hidAt = at(); R.cmds.push('batch2'); }
    if (showAfterS && hidAt != null && shownAt == null && s.t - hidAt >= showAfterS) { s.shown = await show(); shownAt = at(); }
    if (timeline.length % 6 === 0) log(name, JSON.stringify(s));
    if (s.done >= wantDone) break;
  }
  const final = { ...(R.last ?? {}) };
  // back in front for the read-out (the video check needs a visible tab), then the clips and their playback
  if (cover) await show();
  R.cmds.push('clips'); for (let i = 0; i < 120 && R.clips === undefined; i++) await sleep(500);
  R.cmds.push('play'); for (let i = 0; i < 300 && R.play === undefined; i++) await sleep(500);
  const L = R.log || [], clips = Array.isArray(R.clips) ? R.clips : [];
  batch2Wall = R.batch2Wall ?? null;
  const out = { name, driver: 'chrome-direct (no Playwright)', hidMethod: 'cover tab', hiddenOk, hidAt, shownAt, final, seconds: at(), errors: typeof R.clips === 'string' ? [R.clips] : [], clips: [] };
  const firstClaim = L.find((x) => x.call === 'claim');
  out.hiddenListsBeforeClaim = L.filter((x) => x.call === 'list' && x.hidden && (!firstClaim || x.t <= firstClaim.t)).length;
  out.listsBeforeClaim = L.filter((x) => x.call === 'list' && (!firstClaim || x.t <= firstClaim.t)).map((x) => `${(x.t / 1000).toFixed(1)}${x.hidden ? 'h' : 'v'}`).slice(0, 20);
  out.panelSteps = L.filter((x) => x.studio || x.panel).map((x) => `${(x.t / 1000).toFixed(1)}s ${x.studio ? `studio:${x.studio}` : `panel:${x.panel}/${x.why}`}${x.hidden ? ' (hidden)' : ''}`);
  out.visChanges = L.filter((x) => x.vis).map((x) => `${(x.t / 1000).toFixed(1)}s ${x.vis}`);
  const b2 = Number(new URL(url).searchParams.get('batch2')), wall0 = R.last?.wall0 ?? null; batch2Wall = R.batch2Wall ?? null;
  out.perClip = [...new Set(L.filter((x) => x.id).map((x) => x.id))].filter((id) => /^c{8}-/.test(id)).map((id) => { const c = L.find((x) => x.id === id && x.call === 'claim'), d = L.find((x) => x.id === id && x.msg === 'done');
    return { id: id.slice(-2), claimS: c ? +(c.t / 1000).toFixed(1) : null, claimHidden: c?.hidden ?? null, doneS: d ? +(d.t / 1000).toFixed(1) : null, doneHidden: d?.hidden ?? null, releases: L.filter((x) => x.id === id && x.call === 'release').length, paused: L.filter((x) => x.id === id && x.msg === 'paused').length,
      availToClaimS: batch2Wall != null && wall0 != null && c && !id.endsWith('01') ? +((wall0 + c.t - (batch2Wall + b2 * 1000)) / 1000).toFixed(1) : null }; });
  out.availAt = R.availAt ?? null; out.batch2Wall = batch2Wall; out.batch2S = b2 || null;
  for (const c of clips) { const buf = Buffer.from(c.b64, 'base64'), f = path.join(OUT, `${name}-${c.id}.mp4`); fs.writeFileSync(f, buf); let info = null; try { info = mp4Info(buf); } catch (e) { info = String(e).slice(0, 80); }
    out.clips.push({ id: c.id, expectFrames: c.frames, expectSeconds: c.T, settleMs: c.settleMs, renderMs: c.ms, mp4: info, play: (R.play || []).find((p) => p.id === c.id) ?? null }); }
  fs.writeFileSync(path.join(OUT, `${name}.json`), JSON.stringify({ ...out, timeline, log: L }, null, 1));
  log(name, 'RESULT', JSON.stringify(out));
  try { proc.kill(); } catch {} await sleep(2000); try { fs.rmSync(dir, { recursive: true, force: true }); } catch {}
  return out;
}

async function hideCheck() {
  const browser = await launchReal(), ctx = await browser.newContext({ viewport: { width: 1000, height: 700 } }), page = await ctx.newPage();
  const out = { focusEmulationOff: await realVisibility(ctx, page) };
  await page.goto('http://127.0.0.1:8765/bg-e2e/snap.json').catch(() => {});
  const vis = () => page.evaluate(() => document.visibilityState).catch(() => 'err');
  out.start = await vis();
  const cover = await ctx.newPage(); await cover.goto('about:blank'); await cover.bringToFront(); await sleep(2000); out.coverTab = await vis();
  if (out.coverTab !== 'hidden') { try { const cdp = await ctx.newCDPSession(page); const { windowId } = await cdp.send('Browser.getWindowForTarget'); await cdp.send('Browser.setWindowBounds', { windowId, bounds: { windowState: 'minimized' } }); await sleep(2000); out.minimised = await vis(); } catch (e) { out.minimised = `err ${String(e?.message || e).slice(0, 80)}`; } }
  await cover.close().catch(() => {}); await page.bringToFront().catch(() => {}); await sleep(1000); out.back = await vis();
  out.ok = out.coverTab === 'hidden' || out.minimised === 'hidden';
  await browser.close(); log('HIDECHECK', JSON.stringify(out)); return out;
}

async function scenario(name, { query, hideAtStart, hideAfterClaim, hideAfterDone, showAfterS, wantDone, limitS }) {
  const browser = await launchReal();
  const ctx = await browser.newContext({ viewport: { width: 1000, height: 700 } });
  const page = await ctx.newPage(); await realVisibility(ctx, page);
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
  let hidAt = null, hiddenOk = null, shownAt = null, batch2Wall = null;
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
    // warm: the first clip done in front (the assistant page is up), then hidden, and only then the rest of the queue starts its clock
    if (hideAfterDone && hidAt == null && s.done >= 1) { hiddenOk = (await hide()) === 'hidden'; hidAt = at(); batch2Wall = await page.evaluate(() => { window.__startBatch2(); return Date.now(); }); }
    // cold: hidden from the start; back in front after showAfterS (the PR claims only once keep-running can be borrowed)
    if (showAfterS && hidAt != null && shownAt == null && s.t - hidAt >= showAfterS) { if (cover) { await cover.close().catch(() => {}); cover = null; } await page.bringToFront(); shownAt = at(); s.shown = await page.evaluate(() => document.visibilityState); log(name, 'back in front', s.shown); }
    if (timeline.length % 6 === 0) log(name, JSON.stringify(s));
    if (s.done >= wantDone) break;
  }
  const final = await sample().catch(() => null);
  const L = await page.evaluate(() => window.__log).catch(() => []);
  const clips = await page.evaluate(() => { try { const ed = document.getElementById('studio').contentWindow.document.getElementById('ws').contentWindow; return Object.entries(ed.__clips ?? {}).map(([k, c]) => { const u = new Uint8Array(c.buf); let x = ''; for (let i = 0; i < u.length; i += 0x8000) x += String.fromCharCode.apply(null, u.subarray(i, i + 0x8000)); return { id: k.slice(-2), frames: c.frames, T: c.T, settleMs: c.settleMs, ms: c.ms, b64: btoa(x) }; }); } catch (e) { return String(e); } }).catch((e) => String(e));
  const out = { name, hidMethod, hiddenOk, hidAt, shownAt, final, seconds: at(), errors: errors.slice(0, 10), clips: [] };
  // c3faa48b0: hidden with no keep-running yet the page looks at the list first; how many hidden looks before the first claim, and the studio / panel steps
  const firstClaim = (L || []).find((x) => x.call === 'claim');
  out.hiddenListsBeforeClaim = (L || []).filter((x) => x.call === 'list' && x.hidden && (!firstClaim || x.t <= firstClaim.t)).length;
  out.listsBeforeClaim = (L || []).filter((x) => x.call === 'list' && (!firstClaim || x.t <= firstClaim.t)).map((x) => `${(x.t / 1000).toFixed(1)}${x.hidden ? 'h' : 'v'}`).slice(0, 20);
  out.panelSteps = (L || []).filter((x) => x.studio || x.panel).map((x) => `${(x.t / 1000).toFixed(1)}s ${x.studio ? `studio:${x.studio}` : `panel:${x.panel}/${x.why}`}${x.hidden ? ' (hidden)' : ''}`);
  // per clip: when it was claimed / done (s since load), whether hidden then; for the warm case the delay from the queue opening to the claim
  const w0 = await page.evaluate(() => window.__wall0).catch(() => null), b2 = Number(new URL(`${BASE}&${query}`).searchParams.get('batch2'));
  out.perClip = [...new Set((L || []).filter((x) => x.id).map((x) => x.id))].map((id) => { const c = L.find((x) => x.id === id && x.call === 'claim'), d = L.find((x) => x.id === id && x.msg === 'done'), rel = L.filter((x) => x.id === id && x.call === 'release').length, pz = L.filter((x) => x.id === id && x.msg === 'paused').length;
    const availWall = batch2Wall != null && !id.endsWith('01') ? batch2Wall + b2 * 1000 : null;
    return { id: id.slice(-2), claimS: c ? +(c.t / 1000).toFixed(1) : null, claimHidden: c?.hidden ?? null, doneS: d ? +(d.t / 1000).toFixed(1) : null, doneHidden: d?.hidden ?? null, releases: rel, paused: pz, availToClaimS: availWall != null && c && w0 ? +((w0 + c.t - availWall) / 1000).toFixed(1) : null }; });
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
  result.chrome = 'Google Chrome, headed, real background (no Playwright)';
  const Q = process.env.QUICK === '1'; // local dry run of this script only
  // most important: claimed in front, hidden mid open / settle, must finish hidden with no hand-back
  // c3faa48b0: opened and hidden at once, the clips only in the list 5 s after load (the tab is already behind): look → bring the assistant page → claim hidden
  result.driver = 'Google Chrome started directly, DevTools HTTP port only (Playwright keeps a covered tab visible: runs #206/#207)';
  result.newHiddenStart = await scenarioRaw('new-hidden-start', { query: `n=2&seconds=${Q ? 2 : 20}&avail=5`, hideAtStart: true, wantDone: 2, limitS: Q ? 90 : 330 });
  result.newMid = await scenarioRaw('new-mid', { query: `n=${Q ? 2 : 3}&seconds=${Q ? 2 : 30}`, hideAfterClaim: true, wantDone: Q ? 2 : 3, limitS: Q ? 90 : 420 });
  // the first clip done in front, then hidden; the rest only after 330 s behind (past Chrome's 5-minute intensive throttling)
  result.newLate = await scenarioRaw('new-late', { query: `n=${Q ? 2 : 4}&seconds=${Q ? 2 : 20}&batch2=${Q ? 5 : 330}`, hideAfterDone: true, wantDone: Q ? 2 : 4, limitS: Q ? 120 : 1080 });
  // rollback (keep=off): hidden from the start, clips appear while behind; no hidden claim, the claims only once back in front
  result.oldLate = await scenarioRaw('old-late', { query: 'n=2&seconds=4&avail=5&keep=off', hideAtStart: true, showAfterS: Q ? 20 : 90, wantDone: 2, limitS: Q ? 80 : 200 });
} catch (e) { result.error = String(e?.stack || e).slice(0, 600); log('ERROR', result.error); }
finally { save(); srv.close(); }
