// Run: node cleanup.js   Lists what to delete by hand in the B2 / Filebase consoles, plus items that need review.
import { DatabaseSync } from 'node:sqlite'; try { process.loadEnvFile('.env'); } catch {}
const db = new DatabaseSync(process.env.DB_PATH || 'data.db'), B = { b2: 'your-transfer-primary', filebase: 'your-transfer-secondary' }, mb = n => (n / 1e6).toFixed(1) + ' MB';
const rows = db.prepare("SELECT provider,key,size,status,expires_at FROM shares WHERE phys='stored' AND (status='failed' OR (status='reserved' AND created_at<?) OR (status='ready' AND expires_at<?)) ORDER BY provider,expires_at").all(Date.now() - 36e5, Date.now());
console.log('DELETE THESE (expired or unfinished):'); for (const r of rows) console.log(`  ${r.provider} / ${B[r.provider]} / ${r.key}  ${mb(r.size)}  ${r.status}  ${r.expires_at ? 'expired ' + new Date(r.expires_at).toISOString() : '(unfinished upload)'}`);
console.log(`  ${rows.length} object(s)\n`);
const fl = db.prepare('SELECT * FROM flags ORDER BY provider,kind').all();
console.log('REVIEW (storage and database disagree):'); for (const f of fl) console.log(`  ${f.provider} / ${B[f.provider]} / ${f.key}  ${mb(f.size)}  ${f.kind === 'orphan' ? 'in storage but not in the database - delete if unwanted (counts toward capacity until gone)' : 'database said stored but the object is missing'}`);
console.log(`  ${fl.length} item(s)\n\nAfter deleting, the server frees the space by itself within an hour (it checks the buckets).`);
