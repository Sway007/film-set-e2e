// Sway 11-30 (Lark 4.4): does a clip flicker with a 3-frame period? node tests/flicker3.mjs <clip.mp4>
// Decodes the clip with ffmpeg to a 16×9 grid of mean luma per frame (area scaling: each cell the mean of its pixels), then per cell the
// amplitude of the period-3 component (DFT at k = N/3) against the cell's noise (median amplitude of the other frequencies), over the whole
// clip and in 24-frame windows. Prints numbers only (JSON). ffmpeg: on PATH, Homebrew's, or ffmpeg-static installed to a temp dir.
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export function findFfmpeg() {
  for (const c of ['ffmpeg', '/opt/homebrew/bin/ffmpeg', '/usr/local/bin/ffmpeg']) { try { execFileSync(c, ['-version'], { stdio: 'ignore' }); return c; } catch {} }
  const dir = path.join(os.tmpdir(), 'film-set-ffmpeg-static');
  if (!fs.existsSync(path.join(dir, 'node_modules', 'ffmpeg-static'))) execFileSync('npm', ['install', '--no-audit', '--no-fund', '--prefix', dir, 'ffmpeg-static@5.2.0'], { stdio: 'ignore', timeout: 600_000 });
  const bin = path.join(dir, 'node_modules', 'ffmpeg-static', 'ffmpeg');
  execFileSync(bin, ['-version'], { stdio: 'ignore' }); return bin;
}

const GW = 16, GH = 9, CELLS = GW * GH;
const r1 = (v) => Math.round(v * 10) / 10, r2 = (v) => Math.round(v * 100) / 100;

/** amplitude of DFT bin k of x (as a sinusoid's amplitude: 2|X_k|/N) */
function amp(x, k) { const N = x.length; let re = 0, im = 0; for (let i = 0; i < N; i++) { const a = (-2 * Math.PI * k * i) / N; re += x[i] * Math.cos(a); im += x[i] * Math.sin(a); } return (2 * Math.hypot(re, im)) / N; }
const median = (a) => { const s = [...a].sort((p, q) => p - q); return s.length ? s[Math.floor(s.length / 2)] : 0; };
/** period-3 amplitude of a series (trimmed to a multiple of 3, mean removed) and its noise (median of the other bins) */
function p3(series) {
  const N = series.length - (series.length % 3); const x = series.slice(0, N); const m = x.reduce((a, b) => a + b, 0) / N; const y = x.map((v) => v - m);
  const a3 = amp(y, N / 3); const others = []; for (let k = 1; k <= N / 2; k++) if (Math.abs(k - N / 3) > 1) others.push(amp(y, k));
  const fold = [0, 1, 2].map((p) => { let s = 0, n = 0; for (let i = p; i < N; i += 3) { s += x[i]; n++; } return s / n; });
  return { a3, noise: median(others), fold, mean: m };
}

export function analyse(file, ffmpeg = findFfmpeg()) {
  const raw = execFileSync(ffmpeg, ['-v', 'error', '-i', file, '-vf', `scale=${GW}:${GH}:flags=area,format=gray`, '-f', 'rawvideo', '-pix_fmt', 'gray', '-'], { maxBuffer: 1 << 28 });
  let info = ''; try { execFileSync(ffmpeg, ['-hide_banner', '-i', file], { stdio: ['ignore', 'ignore', 'pipe'] }); } catch (e) { info = String(e.stderr || ''); }
  const vline = /Stream #\S+.*Video: (.*)/.exec(info)?.[1] || ''; const fps = Number(/([\d.]+) fps/.exec(vline)?.[1]) || null;
  const size = /(\d{3,5})x(\d{3,5})/.exec(vline); const dur = /Duration: (\d+):(\d+):([\d.]+)/.exec(info);
  const n = Math.floor(raw.length / CELLS);
  const cells = Array.from({ length: CELLS }, (_, c) => Array.from({ length: n }, (_, i) => raw[i * CELLS + c]));
  const whole = Array.from({ length: n }, (_, i) => { let s = 0; for (let c = 0; c < CELLS; c++) s += raw[i * CELLS + c]; return s / CELLS; });
  const per = cells.map((x, c) => ({ c, col: c % GW, row: Math.floor(c / GW), ...p3(x) }));
  // windows of 24 frames, step 12: the strongest period-3 amplitude of each cell anywhere in the clip
  const W = 24, win = [];
  for (let s0 = 0; s0 + W <= n; s0 += 12) for (const [c, x] of cells.entries()) { const r = p3(x.slice(s0, s0 + W)); win.push({ c, col: c % GW, row: Math.floor(c / GW), from: s0, a3: r.a3, noise: r.noise, fold: r.fold }); }
  win.sort((a, b) => b.a3 - a.a3);
  const top = [...per].sort((a, b) => b.a3 - a.a3).slice(0, 10).map((p) => ({ col: p.col, row: p.row, mean: r1(p.mean), a3: r2(p.a3), noise: r2(p.noise), ratio: r1(p.a3 / (p.noise || 0.01)), fold: p.fold.map(r1) }));
  const w = p3(whole);
  return {
    frames: n, fps, size: size ? `${size[1]}x${size[2]}` : null, durationS: dur ? r2(+dur[1] * 3600 + +dur[2] * 60 + +dur[3]) : null, codec: vline.split(',')[0].split(' ')[0] || null,
    wholeFrame: { mean: r1(w.mean), a3: r2(w.a3), noise: r2(w.noise), fold: w.fold.map(r1) },
    cells: { over1: per.filter((p) => p.a3 > 1).length, over2: per.filter((p) => p.a3 > 2).length, ratioOver5: per.filter((p) => p.a3 / (p.noise || 0.01) > 5 && p.a3 > 0.5).length, maxA3: r2(top[0]?.a3 ?? 0) },
    top,
    windows: { maxA3: r2(win[0]?.a3 ?? 0), top: win.slice(0, 8).map((x) => ({ col: x.col, row: x.row, from: x.from, a3: r2(x.a3), noise: r2(x.noise), fold: x.fold.map(r1) })), cellsOver2: new Set(win.filter((x) => x.a3 > 2).map((x) => x.c)).size },
    // the frame-to-frame luma step of the whole frame (abs), median and max: a flicker shows as steps far above the median
    steps: (() => { const d = whole.slice(1).map((v, i) => Math.abs(v - whole[i])); return { median: r2(median(d)), max: r2(Math.max(0, ...d)), at: d.indexOf(Math.max(0, ...d)) + 1 }; })(),
  };
}

if (import.meta.url === `file://${process.argv[1]}`) console.log(JSON.stringify(analyse(process.argv[2])));
