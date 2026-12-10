// The private part of a run (stand-in pages built from a private repo, a canvas id) comes as ciphertext on the throwaway branch
// inputs-<name> and is opened here with the one-time key passed as a masked input (BUNDLE_KEY). Nothing of it is printed.
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export async function openBundle(name) {
  const key = process.env.BUNDLE_KEY; if (!key) throw new Error('BUNDLE_KEY (video_key input) is required');
  const url = `https://raw.githubusercontent.com/${process.env.GITHUB_REPOSITORY || 'Sway007/film-set-e2e'}/inputs-${name}/bundle.bin`;
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), `fse-${name}-`)), enc = path.join(dir, 'bundle.bin');
  if (process.env.BUNDLE_FILE) fs.copyFileSync(process.env.BUNDLE_FILE, enc); // local dry run
  else { // the runner's line to GitHub drops now and then (run #208: read ETIMEDOUT): 5 tries, 30 s each, backing off
    let last = null;
    for (let i = 0; i < 5; i++) {
      try { const r = await fetch(url, { cache: 'no-store', signal: AbortSignal.timeout(30000) }); if (!r.ok) throw new Error(`bundle HTTP ${r.status}`); fs.writeFileSync(enc, Buffer.from(await r.arrayBuffer())); last = null; break; }
      catch (e) { last = e; console.log(`bundle fetch try ${i + 1} failed: ${String(e?.cause?.code || e?.message || e).slice(0, 80)}`); await new Promise((r) => setTimeout(r, 3000 * (i + 1))); }
    }
    if (last) throw last;
  }
  const tgz = execFileSync('openssl', ['enc', '-d', '-aes-256-cbc', '-pbkdf2', '-in', enc, '-pass', 'env:BUNDLE_KEY'], { maxBuffer: 1 << 28 });
  const root = path.join(dir, 'root'); fs.mkdirSync(root);
  execFileSync('tar', ['-xzf', '-', '-C', root], { input: tgz });
  fs.rmSync(enc);
  return root;
}
