// CineMap PR #2312（CM-1318）在这台 Mac 的真显卡上实测：编译门 ?asynccompile=on / off 交替进同一个世界，
// 每轮进世界后一次放 8 件不同的构件，看那几秒里最慢一帧、超过 250 ms 的帧数、新编的程序数；再看编译门装没装、藏了几件、超时几件。
// 另看 ?vattn（听写时找物体）和 fmax_hook（最慢的每帧回调）在真编辑器里有没有出数。
// 环境变量：CM_HOST（默认 pr-2312.cinemap.space）、CM_SHARE（Vercel 分享 token）、CM_USER / CM_PASS（workflow 从 repo secrets CINEMAP_PREVIEW_USER / _PASS 传进来）、
//          CM_PROJECT（可选：直接用这个世界，不新建）、ROUNDS（默认 3：off,on 各 3 次交替）
import { launch, sleep, log, result, save, shot } from './lib.mjs';

const CM = process.env.CM_HOST || 'pr-2312.cinemap.space', BASE = `https://${CM}`;
const ROUNDS = Math.max(1, Math.min(6, Number(process.env.ROUNDS) || 3));
const KIND_N = 8;
const poll = async (fn, timeout = 60000, every = 500) => { const t0 = Date.now(); for (;;) { let v = null; try { v = await fn(); } catch { v = null; } if (v) return v; if (Date.now() - t0 > timeout) return null; await sleep(every); } };
const editorFrame = (page, timeout) => poll(async () => { for (const f of page.frames()) if (await f.evaluate(() => !!window.__workshop?.ready?.settled).catch(() => false)) return f; return null; }, timeout);
const med = (a) => { const s = a.filter((x) => Number.isFinite(x)).sort((x, y) => x - y); return s.length ? s[Math.floor(s.length / 2)] : null; };

// NO_SHADER_CACHE=1（默认开）：关掉 Chrome 的着色器磁盘缓存。runner 每次用同一个配置目录，编过的程序直接从缓存读，关着编译门也不卡，量不出差别（run 46883014800：两组最慢一帧都是 2 ms）
const noCache = process.env.NO_SHADER_CACHE !== '0';
const { ctx, page } = await launch(undefined, { args: noCache ? ['--disable-gpu-shader-disk-cache'] : [] });
result.shaderDiskCache = noCache ? 'off' : 'on';
try {
  // 1. Vercel 分享链接换放行 cookie，再登录 Preview 测试账号
  if (process.env.CM_SHARE) { await page.goto(`${BASE}/?_vercel_share=${process.env.CM_SHARE}`, { waitUntil: 'domcontentloaded', timeout: 120000 }); await sleep(3000); }
  if (process.env.CM_USER && process.env.CM_PASS) {
    const r = await page.request.post(`${BASE}/api/login`, { data: { email: process.env.CM_USER, password: process.env.CM_PASS }, headers: { origin: BASE } });
    result.login = r.status(); log('login', r.status());
  }
  // 2. 世界：给了就用，没给就新建一个空白世界
  let project = process.env.CM_PROJECT || '';
  if (!project) {
    await page.goto(`${BASE}/?lang=zh`, { waitUntil: 'domcontentloaded', timeout: 120000 });
    const isProj = () => /\/p\/[^/]+/.test(new URL(page.url()).pathname);
    await poll(async () => isProj() || await page.locator('#createWorld').isVisible(), 90000);
    if (!isProj()) {
      const blank = page.locator('[aria-label="从空白开始"], [aria-label="Start from a blank world"]').first();
      if (await blank.isVisible().catch(() => false)) await blank.click();
      await page.click('#createWorld', { timeout: 60000 });
    }
    await poll(isProj, 120000);
    project = decodeURIComponent(new URL(page.url()).pathname.split('/')[2] || '');
    await editorFrame(page, 240000); await sleep(3000);
  }
  if (!project) throw new Error('no project');
  log('project ready'); // 项目号不打进公开日志

  // 3. off / on 交替，每次新开页面（程序缓存跟着页面走，各轮公平）
  const rows = [];
  for (let i = 0; i < ROUNDS * 2; i++) {
    const arm = (i % 2 === 0) !== (process.env.ON_FIRST === '1') ? 'off' : 'on'; // ON_FIRST=1：每对先开后关，排除顺序的影响
    const errs = []; const onErr = (m) => { if (m.type() === 'error') errs.push(m.text().slice(0, 160)); };
    page.on('console', onErr);
    const t0 = Date.now();
    await page.goto(`${BASE}/p/${encodeURIComponent(project)}?lang=zh&asynccompile=${arm}`, { waitUntil: 'domcontentloaded', timeout: 120000 });
    const ed = await editorFrame(page, 240000);
    const row = { arm, settledMs: ed ? Date.now() - t0 : null };
    if (ed) {
      await sleep(5000); // 编译门在完全就绪后才装；让探针跑几拍
      Object.assign(row, await ed.evaluate(async (N) => {
        const W = window.__workshop, fs = window.__cmFrameStats, top = window.top;
        let khr = null; try { khr = W.renderer.extensions.has('KHR_parallel_shader_compile'); } catch { /* */ }
        const gpu = (() => { try { const gl = W.renderer.getContext(); const d = gl.getExtension('WEBGL_debug_renderer_info'); return d ? gl.getParameter(d.UNMASKED_RENDERER_WEBGL) : null; } catch { return null; } })();
        // 挑 N 种构件：按名字排序后均匀取，避开已经在场景里的（它们的程序早编过了）
        const have = new Set(W.objects.map((o) => o.kind?.id ?? o.kind?.name));
        const keys = [...W.KINDS.keys()].filter((k) => !have.has(k)).sort();
        const pick = []; for (let j = 0; j < N && keys.length; j++) pick.push(keys[Math.floor((j + 0.5) * keys.length / N)]);
        // 量这几秒：编辑器自己的 frame() 计数（n / ms / slow）+ 最慢一帧；读之前先清零 max
        const p0 = W.renderer.info.programs?.length ?? 0, f0 = { n: fs.n, ms: fs.ms, slow: fs.slow ?? 0 }; fs.max = 0;
        const t = W.controls.target; let placed = 0;
        pick.forEach((k, j) => { try { W.add(W.KINDS.get(k), {}, [t.x + (j % 4) * 6 - 9, 0, t.z + Math.floor(j / 4) * 6 - 3], 0, true); placed++; } catch { /* 这种放不了 */ } });
        const tA = performance.now(); let firstVis = null, last = tA, gapMax = 0; const gaps = []; // 自己逐帧量：主线程探针每 250 ms 把 __cmFrameStats.max 读走清零，读到的只是最后一拍（run 46883984541）
        // 等最多 6 s，记新件都看得见的时刻（编译门开着时藏着的件材质 visible=false）
        const allVis = () => W.objects.slice(-placed).every((o) => { let ok = true; o.g.traverse((m) => { if (m.isMesh) for (const mt of [].concat(m.material)) if (mt && mt.visible === false) ok = false; }); return ok; });
        while (performance.now() - tA < 6000) { await new Promise((r) => requestAnimationFrame(r)); const now = performance.now(), g = now - last; last = now; gaps.push(g); if (g > gapMax) gapMax = g; if (firstVis == null && allVis()) firstVis = Math.round(now - tA); }
        gaps.sort((a, b) => b - a);
        const dn = fs.n - f0.n;
        return {
          ab: (top.__cmAB ?? window.__cmAB)?.async ?? null, gate: !!W.compileGate?.installed, gateOff: W.compileGateOff ?? null, khr, gpu,
          placed, newPrograms: (W.renderer.info.programs?.length ?? 0) - p0, frames: dn, avgFrame: dn ? +((fs.ms - f0.ms) / dn).toFixed(1) : null,
          maxGap: Math.round(gapMax), top3Gaps: gaps.slice(0, 3).map(Math.round), gaps50: gaps.filter((g) => g > 50).length, maxFrameLast250: Math.round(fs.max), slow250: (fs.slow ?? 0) - f0.slow, allVisibleMs: firstVis,
          gateStats: W.compileGate?.stats?.() ?? null, hk: fs.hk ?? null, hkMs: Math.round(fs.hkMs ?? 0),
          near: window.__imm?.attention?.nearStats?.() ?? null,
        };
      }, KIND_N).catch((e) => ({ evalErr: String(e?.message || e).slice(0, 200) })));
      await shot(page, `round-${i + 1}-${arm}`);
    }
    page.off('console', onErr);
    row.consoleErrors = errs.length; row.firstErrors = errs.slice(0, 3);
    rows.push(row); log(JSON.stringify(row));
  }
  result.rounds = rows;
  const by = (arm, k) => med(rows.filter((r) => r.arm === arm).map((r) => r[k]));
  result.summary = Object.fromEntries(['off', 'on'].map((arm) => [arm, { settledMs: by(arm, 'settledMs'), maxGap: by(arm, 'maxGap'), gaps50: by(arm, 'gaps50'), slow250: by(arm, 'slow250'), avgFrame: by(arm, 'avgFrame'), newPrograms: by(arm, 'newPrograms'), allVisibleMs: by(arm, 'allVisibleMs') }]));
  log('summary', JSON.stringify(result.summary));
} catch (e) {
  result.error = String(e?.message || e).slice(0, 300); log('error', result.error); await shot(page, 'error');
} finally { save(); await sleep(1000); await ctx.close(); }
