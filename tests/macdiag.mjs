// Runner health (read only): load, memory, disk, leftover browser processes, and how fast this Mac reaches CineMap / GitHub.
import { execSync } from 'node:child_process';
const sh = (c) => { try { return execSync(c, { encoding: 'utf8', timeout: 60000 }).trim(); } catch (e) { return `ERR status=${e.status} out=${String(e.stdout || '').slice(0, 200)} err=${String(e.stderr || '').slice(-200)}`; } };
console.log('uptime', sh('uptime'));
console.log('vm', sh('vm_stat | head -6'));
console.log('disk', sh('df -h ~ | tail -1'));
console.log('chrome list', sh("ps -axo pid,ppid,etime,%cpu,rss,comm | grep -i -E 'chrom|playwright' | grep -v grep | cut -c1-160 | head -30"));
console.log('proxy', sh('scutil --proxy | head -20'), 'env', Object.keys(process.env).filter((k) => /proxy/i.test(k)).join(','));
console.log('chrome procs', sh("ps -axo pid,etime,%cpu,rss,comm | grep -i -E 'chrom|playwright' | grep -v grep | wc -l"));
console.log('top cpu', sh('ps -axo pid,etime,%cpu,rss,comm -r | head -12'));
for (const u of ['https://cinemap.tapnow.ai/', 'https://cinemap.tapnow.ai/node_modules/three/build/three.module.js', 'https://app.tapnow.ai/', 'https://github.com/']) console.log('curl', u, sh(`curl -s -o /dev/null -w '%{http_code} dns=%{time_namelookup} conn=%{time_connect} tls=%{time_appconnect} ttfb=%{time_starttransfer} total=%{time_total} size=%{size_download}' --max-time 50 '${u}'`));
console.log('profile size', sh('du -sh ~/.film-set-e2e 2>/dev/null | tail -1'));
