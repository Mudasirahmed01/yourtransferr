// Run: node report.js   Usage and activity summary for the last 24 hours (no web page, nothing public).
import { DatabaseSync } from 'node:sqlite'; try { process.loadEnvFile('.env'); } catch {}
const db = new DatabaseSync(process.env.DB_PATH || 'data.db'), since = Date.now() - 864e5, cap = { b2: +(process.env.B2_CAP_BYTES || 9e9), filebase: +(process.env.FILEBASE_CAP_BYTES || 4.5e9) }, egCap = { b2: +(process.env.B2_EGRESS_CAP_BYTES || 3e9), filebase: +(process.env.FILEBASE_EGRESS_CAP_BYTES || 5e9) };
const one = (s, ...a) => db.prepare(s).get(...a), gb = n => (n / 1e9).toFixed(2) + ' GB';
for (const p of ['b2', 'filebase']) { const u = one("SELECT COALESCE(SUM(size),0) s FROM shares WHERE provider=? AND phys='stored'", p).s + one("SELECT COALESCE(SUM(size),0) s FROM flags WHERE provider=? AND kind='orphan'", p).s,
  e = one('SELECT COALESCE(bytes,0) b FROM egress WHERE month=? AND provider=?', new Date().toISOString().slice(0, 7), p)?.b || 0;
  console.log(`${p}: storage ${gb(u)} of ${gb(cap[p])} (${Math.round(u / cap[p] * 100)}%) | downloads this month ${gb(e)} of ${gb(egCap[p])}`); }
console.log('\nLast 24 hours:'); for (const r of db.prepare('SELECT type, provider, COUNT(*) n, SUM(bytes) b FROM events WHERE ts>? GROUP BY type, provider ORDER BY type').all(since)) console.log(`  ${r.type.padEnd(18)} ${r.provider.padEnd(9)} x${r.n}${r.b ? '  ' + (r.b / 1e6).toFixed(1) + ' MB' : ''}`);
