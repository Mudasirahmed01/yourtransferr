import http from 'node:http'; import fs from 'node:fs'; import path from 'node:path'; import crypto from 'node:crypto';
import { DatabaseSync } from 'node:sqlite'; import { WebSocketServer } from 'ws';
import { S3Client, CreateMultipartUploadCommand, UploadPartCommand, CompleteMultipartUploadCommand, AbortMultipartUploadCommand, ListObjectsV2Command, HeadObjectCommand, PutObjectCommand, GetObjectCommand } from '@aws-sdk/client-s3';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';
try { process.loadEnvFile('.env'); } catch {}
const E = process.env, now = () => Date.now();
const MAX_FILE = 2.5e9, EXPIRIES = [15, 20, 30, 60, 360, 720, 1440];
const mk = (bucket, endpoint, region, id, secret, cap, eg) => ({ bucket, cap, eg,
  s3: new S3Client({ region, endpoint: E.TEST_S3_ENDPOINT || endpoint, forcePathStyle: !!E.TEST_S3_ENDPOINT, requestChecksumCalculation: 'WHEN_REQUIRED', responseChecksumValidation: 'WHEN_REQUIRED', credentials: { accessKeyId: id || 'unset', secretAccessKey: secret || 'unset' } }) });
const PROV = {
  b2: mk('your-transfer-primary', 'https://s3.us-east-005.backblazeb2.com', 'us-east-005', E.B2_KEY_ID, E.B2_APP_KEY, +(E.B2_CAP_BYTES || 9e9), +(E.B2_EGRESS_CAP_BYTES || 3e9)),
  filebase: mk('your-transfer-secondary', 'https://s3.filebase.io', E.FILEBASE_REGION || 'us-east-1', E.FILEBASE_KEY, E.FILEBASE_SECRET, +(E.FILEBASE_CAP_BYTES || 4.5e9), +(E.FILEBASE_EGRESS_CAP_BYTES || 5e9)),
};
// Free hosts wipe the disk when the service sleeps/restarts. With PERSIST_STATE=1 the database is restored from your buckets at start
// and saved back every 60 s (only when it changed) and on shutdown. Stored under _state/ (never listed as a share, tiny).
const DBFILE = E.DB_PATH || 'data.db', STATE_KEY = '_state/data.db';
if (E.PERSIST_STATE === '1' && !fs.existsSync(DBFILE)) for (const p of ['b2', 'filebase']) { try {
  const r = await PROV[p].s3.send(new GetObjectCommand({ Bucket: PROV[p].bucket, Key: STATE_KEY })); fs.writeFileSync(DBFILE, Buffer.from(await r.Body.transformToByteArray())); console.log('State restored from', p); break; } catch {} }
const db = new DatabaseSync(DBFILE);
db.exec(`CREATE TABLE IF NOT EXISTS shares(id TEXT PRIMARY KEY, owner TEXT, provider TEXT, key TEXT, name TEXT, size INTEGER, status TEXT,
 minutes INTEGER, expires_at INTEGER, pw TEXT, phys TEXT DEFAULT 'stored', created_at INTEGER);
 CREATE TABLE IF NOT EXISTS egress(month TEXT, provider TEXT, bytes INTEGER DEFAULT 0, PRIMARY KEY(month, provider));`);
const q = s => db.prepare(s), row = id => q('SELECT * FROM shares WHERE id=?').get(String(id));
// schema versions: 1 = shares + egress (above), 2 = events + flags
if (q('PRAGMA user_version').get().user_version < 2) db.exec(`CREATE TABLE IF NOT EXISTS events(ts INTEGER, type TEXT, provider TEXT, bytes INTEGER, info TEXT);
 CREATE TABLE IF NOT EXISTS flags(key TEXT, provider TEXT, kind TEXT, size INTEGER, ts INTEGER, PRIMARY KEY(key, provider, kind)); PRAGMA user_version=2;`);
if (q('PRAGMA user_version').get().user_version < 3) db.exec('ALTER TABLE shares ADD COLUMN upload_id TEXT; PRAGMA user_version=3;'); // v3: multipart uploads
// operational log: event type, provider, byte count only. Never file names, share ids, passwords, pairing codes or keys.
const log = (type, provider = '', bytes = 0, info = '') => { try { q('INSERT INTO events VALUES(?,?,?,?,?)').run(now(), type, provider, bytes, String(info).slice(0, 100)); } catch {} };
const month = () => new Date().toISOString().slice(0, 7);
const used = p => q("SELECT COALESCE(SUM(size),0) s FROM shares WHERE provider=? AND phys='stored'").get(p).s
  + q("SELECT COALESCE(SUM(size),0) s FROM flags WHERE provider=? AND kind='orphan'").get(p).s; // unknown objects found in a bucket also occupy space // includes reservations + expired-but-not-deleted
const warn = p => { const pct = used(p) / PROV[p].cap; // usage warning at 80%, at most once per 6 hours
  if (pct >= 0.8 && !q("SELECT 1 FROM events WHERE type='usage_warning' AND provider=? AND ts>?").get(p, now() - 216e5)) { log('usage_warning', p, used(p), Math.round(pct * 100) + '%'); console.warn(`WARNING: ${p} storage is at ${Math.round(pct * 100)}% of its limit`); } };
const pick = size => ['b2', 'filebase'].find(p => used(p) + size <= PROV[p].cap); // one provider per transfer, B2 first
const sent = p => q('SELECT COALESCE(bytes,0) b FROM egress WHERE month=? AND provider=?').get(month(), p)?.b || 0;
async function exists(r) { // returns real size, or null if object is gone
  try { return (await PROV[r.provider].s3.send(new HeadObjectCommand({ Bucket: PROV[r.provider].bucket, Key: r.key }))).ContentLength; }
  catch (e) { if (e.$metadata?.httpStatusCode === 404) return null; throw e; } }
async function release(r) { const sz = await exists(r);
  if (sz === null) q("UPDATE shares SET phys='deleted' WHERE id=?").run(r.id); else q('UPDATE shares SET size=? WHERE id=?').run(sz, r.id); return sz; }
// capacity is freed ONLY when the object is confirmed missing from the provider
setInterval(async () => { for (const r of q("SELECT * FROM shares WHERE status='reserved' AND created_at<?").all(now() - 36e5)) {
  try { q("UPDATE shares SET status='failed' WHERE id=?").run(r.id); await abortMp(r); await release(r); } catch {} } }, 6e4).unref();

// Automatic reconciliation: after you delete objects by hand, capacity is released once the provider confirms they are gone.
const listKeys = async p => { const out = []; let tok, complete = false; for (let i = 0; i < 5; i++) { const r = await PROV[p].s3.send(new ListObjectsV2Command({ Bucket: PROV[p].bucket, Prefix: 't/', ContinuationToken: tok }));
  out.push(...(r.Contents || []).map(o => ({ key: o.Key, size: o.Size }))); if (!r.IsTruncated) { complete = true; break; } tok = r.NextContinuationToken; } return { out, complete }; };
const reconcile = async () => {
  for (const r of q("SELECT * FROM shares WHERE phys='stored' AND (status='failed' OR (status='ready' AND expires_at<?)) LIMIT 200").all(now())) { try { if ((await release(r)) === null) log('released', r.provider, r.size); } catch {} }
  for (const p of Object.keys(PROV)) { try { // compare database and bucket; disagreements are flagged for review, never auto-deleted
    const t0 = now(), { out, complete } = await listKeys(p), seen = new Set(out.map(o => o.key)), known = new Set(q('SELECT key FROM shares WHERE provider=?').all(p).map(x => x.key));
    for (const o of out) if (!known.has(o.key) && q('INSERT OR IGNORE INTO flags VALUES(?,?,?,?,?)').run(o.key, p, 'orphan', o.size, now()).changes) log('orphan_found', p, o.size);
    for (const f of q("SELECT * FROM flags WHERE provider=? AND kind='orphan'").all(p)) if (complete && !seen.has(f.key)) q("DELETE FROM flags WHERE key=? AND provider=? AND kind='orphan'").run(f.key, p);
    if (complete) for (const r of q("SELECT * FROM shares WHERE provider=? AND status='ready' AND phys='stored' AND expires_at>? AND created_at<?").all(p, now(), t0 - 3e5)) if (!seen.has(r.key)) {
      q("UPDATE shares SET phys='deleted' WHERE id=?").run(r.id); q('INSERT OR IGNORE INTO flags VALUES(?,?,?,?,?)').run(r.key, p, 'missing', r.size, now()); log('missing_object', p, r.size); }
  } catch {} } };
setInterval(reconcile, 36e5).unref(); setTimeout(reconcile, 5e3).unref();

let lastSnap = ''; const snapshot = async () => { try { const tmp = DBFILE + '.snap'; fs.rmSync(tmp, { force: true }); db.exec(`VACUUM INTO '${tmp.replace(/'/g, "''")}'`);
  const buf = fs.readFileSync(tmp); fs.rmSync(tmp, { force: true }); const h = crypto.createHash('sha256').update(buf).digest('hex'); if (h === lastSnap) return;
  for (const p of Object.keys(PROV)) await PROV[p].s3.send(new PutObjectCommand({ Bucket: PROV[p].bucket, Key: STATE_KEY, Body: buf })); lastSnap = h; } catch (e) { console.error('state snapshot failed:', e?.name); } };
if (E.PERSIST_STATE === '1') { setInterval(snapshot, 6e4).unref(); for (const sg of ['SIGTERM', 'SIGINT']) process.on(sg, async () => { await snapshot(); process.exit(0); }); }
// Large files go up in 16 MiB parts so a dropped connection only repeats the part that failed.
const PART = 16 * 1024 * 1024;
async function begin(id, prov, key, size) { const P = PROV[prov];
  if (size <= PART) return { uploadUrl: await getSignedUrl(P.s3, new PutObjectCommand({ Bucket: P.bucket, Key: key, ContentLength: size }), { expiresIn: 3600 }) };
  const u = await P.s3.send(new CreateMultipartUploadCommand({ Bucket: P.bucket, Key: key })); q('UPDATE shares SET upload_id=? WHERE id=?').run(u.UploadId, id);
  return { multipart: { partSize: PART, parts: Math.ceil(size / PART) } }; }
const abortMp = r => r.upload_id ? PROV[r.provider].s3.send(new AbortMultipartUploadCommand({ Bucket: PROV[r.provider].bucket, Key: r.key, UploadId: r.upload_id })).catch(() => {}) : null;
const send = (res, c, o) => { res.writeHead(c, { 'content-type': 'application/json', 'cache-control': 'no-store' }); res.end(JSON.stringify(o)); };
const body = req => new Promise((ok, no) => { let b = ''; req.on('data', d => { b += d; if (b.length > 1e5) { req.destroy(); no(); } });
  req.on('end', () => { try { ok(JSON.parse(b || '{}')); } catch { no(); } }); });
const hits = new Map();
const limited = (k, max, win) => { const t = now(), a = (hits.get(k) || []).filter(x => t - x < win); a.push(t); hits.set(k, a); return a.length > max; };
const rid = n => crypto.randomBytes(n).toString('base64url'), ipOf = r => E.TRUST_PROXY === '1' ? (String(r.headers['x-forwarded-for'] || '').split(',').pop().trim() || r.socket.remoteAddress) : r.socket.remoteAddress; // behind one trusted proxy the last entry is the real client
const safe = n => String(n || 'file').replace(/[\\/:*?"<>|\x00-\x1f]/g, '_').slice(0, 120) || 'file';
const hashPw = pw => { const s = crypto.randomBytes(16); return s.toString('hex') + ':' + crypto.scryptSync(pw, s, 32).toString('hex'); };
const checkPw = (pw, st) => { const [s, h] = st.split(':'); return crypto.timingSafeEqual(crypto.scryptSync(String(pw || ''), Buffer.from(s, 'hex'), 32), Buffer.from(h, 'hex')); };
const pinOk = b => !E.OWNER_PIN || (typeof b.pin === 'string' && b.pin.length === E.OWNER_PIN.length && crypto.timingSafeEqual(Buffer.from(b.pin), Buffer.from(E.OWNER_PIN)));
const needPin = (req, res, b) => { if (pinOk(b)) return false; log('wrong_pin'); send(res, limited('pin' + ipOf(req), 10, 6e5) ? 429 : 401, { error: 'Owner PIN required.' }); return true; };
const GONE = { error: 'This link isn’t available.' }, EXPIRED = { error: 'This link has expired. Please contact the person who sent it to you.' };
const sameOrigin = req => !req.headers.origin || new URL(req.headers.origin).host === req.headers.host;

const STATIC = { '/qrcode.js': 'public/qrcode.js', '/vendor/p2p.js': 'public/vendor/p2p.js' }; // scripts served as-is
const srv = http.createServer(async (req, res) => {
  try {
    const p = new URL(req.url, 'http://x').pathname, m = req.method;
    if ((m === 'GET' || m === 'HEAD') && p === '/healthz') { res.writeHead(200, { 'content-type': 'text/plain', 'cache-control': 'no-store' }); return res.end('ok'); } // tiny page for uptime pingers
    if (m === 'GET' && !p.startsWith('/api/') && !p.startsWith('/ws') && !STATIC[p]) {
      const ok = p === '/' || /^\/d\/[\w-]+\/?$/.test(p);
      res.writeHead(ok ? 200 : 404, { 'content-type': 'text/html; charset=utf-8', 'x-content-type-options': 'nosniff', 'referrer-policy': 'no-referrer' });
      return res.end(fs.readFileSync(path.join(import.meta.dirname, ok ? 'public/index.html' : 'public/404.html'))); }
    if (m === 'GET' && STATIC[p]) { res.writeHead(200, { 'content-type': 'text/javascript; charset=utf-8', 'cache-control': 'public, max-age=3600' }); return res.end(fs.readFileSync(path.join(import.meta.dirname, STATIC[p]))); }
    if (!sameOrigin(req)) return send(res, 403, { error: 'Not allowed.' });
    let r;
    if (m === 'POST' && p === '/api/upload/init') {
      const b = await body(req), size = Math.floor(+b.size);
      if (needPin(req, res, b)) return;
      if (limited('init' + ipOf(req), 20, 6e4)) return send(res, 429, { error: 'Too many requests. Please try again shortly.' });
      if (!(size >= 0 && size <= MAX_FILE)) return send(res, 400, { error: 'Your selection is over the 2 GB limit.' });
      if (!EXPIRIES.includes(+b.minutes)) return send(res, 400, { error: 'Please choose a valid expiry.' });
      const prov = pick(size); if (!prov) log('capacity_full', '', size);
      if (!prov) return send(res, 507, { error: 'We’re busy right now. Please try again after some time.' });
      const id = rid(12), owner = rid(16), key = 't/' + id;
      q('INSERT INTO shares(id,owner,provider,key,name,size,status,minutes,pw,created_at) VALUES(?,?,?,?,?,?,?,?,?,?)')
        .run(id, owner, prov, key, safe(b.name), size, 'reserved', +b.minutes, b.password ? hashPw(String(b.password)) : null, now());
      log('upload_start', prov, size); warn(prov);
      let b2; try { b2 = await begin(id, prov, key, size); } catch { q("UPDATE shares SET status='failed' WHERE id=?").run(id); log('begin_failed', prov, size); return send(res, 503, { error: 'We’re busy right now. Please try again after some time.' }); }
      return send(res, 200, { id, owner, ...b2 }); }
    if (m === 'POST' && (p === '/api/upload/complete' || p === '/api/upload/cancel')) {
      const b = await body(req); r = row(b.id);
      if (!r || r.owner !== b.owner || r.status !== 'reserved') return send(res, 404, { error: 'Not found.' });
      if (p.endsWith('cancel')) { log('upload_cancel', r.provider, r.size); q("UPDATE shares SET status='failed' WHERE id=?").run(r.id); await abortMp(r); await release(r); return send(res, 200, {}); }
      if (r.upload_id) { const N = Math.ceil(r.size / PART), ps = Array.isArray(b.parts) ? b.parts : [], P = PROV[r.provider];
        if (ps.length !== N || !ps.every(x => typeof x === 'string' && x.length < 100)) return send(res, 409, { error: 'Upload incomplete.' });
        try { await P.s3.send(new CompleteMultipartUploadCommand({ Bucket: P.bucket, Key: r.key, UploadId: r.upload_id, MultipartUpload: { Parts: ps.map((e, i) => ({ PartNumber: i + 1, ETag: e })) } })); q('UPDATE shares SET upload_id=NULL WHERE id=?').run(r.id); }
        catch { log('upload_incomplete', r.provider); return send(res, 409, { error: 'Upload incomplete.' }); } }
      if ((await exists(r)) !== r.size) { log('upload_incomplete', r.provider); return send(res, 409, { error: 'Upload incomplete.' }); }
      if (false) return send(res, 409, { error: 'Upload incomplete.' });
      q("UPDATE shares SET status='ready', expires_at=? WHERE id=?").run(now() + r.minutes * 6e4, r.id); log('upload_done', r.provider, r.size);
      return send(res, 200, { link: '/d/' + r.id }); }
    if (m === 'POST' && p === '/api/upload/part') {
      const b = await body(req); r = row(b.id);
      if (!r || r.owner !== b.owner || r.status !== 'reserved' || !r.upload_id) return send(res, 404, { error: 'Not found.' });
      const n = Math.floor(+b.n), N = Math.ceil(r.size / PART); if (!(n >= 1 && n <= N)) return send(res, 400, { error: 'Bad request.' });
      if (limited('part' + ipOf(req), 600, 6e4)) return send(res, 429, { error: 'Too many requests. Please try again shortly.' });
      const P = PROV[r.provider], len = n < N ? PART : r.size - PART * (N - 1);
      return send(res, 200, { url: await getSignedUrl(P.s3, new UploadPartCommand({ Bucket: P.bucket, Key: r.key, UploadId: r.upload_id, PartNumber: n, ContentLength: len }), { expiresIn: 3600 }) }); }
    if (m === 'POST' && p === '/api/upload/retry') { // first provider failed in the browser -> silently move this upload to the other provider
      const b = await body(req); r = row(b.id);
      if (!r || r.owner !== b.owner || r.status !== 'reserved') return send(res, 404, { error: 'Not found.' });
      if (limited('retry' + ipOf(req), 10, 6e4)) return send(res, 429, { error: 'Too many requests. Please try again shortly.' });
      const prov = ['b2', 'filebase'].filter(x => x !== r.provider).find(x => used(x) + r.size <= PROV[x].cap);
      log(prov ? 'failover' : 'failover_refused', prov || r.provider, r.size);
      if (!prov) return send(res, 507, { error: 'We’re busy right now. Please try again after some time.' });
      q("UPDATE shares SET status='failed' WHERE id=?").run(r.id); abortMp(r); release(r).catch(() => {}); // old reservation stays counted until the provider confirms nothing is stored
      const id = rid(12), owner = rid(16), key = 't/' + id;
      q('INSERT INTO shares(id,owner,provider,key,name,size,status,minutes,pw,created_at) VALUES(?,?,?,?,?,?,?,?,?,?)').run(id, owner, prov, key, r.name, r.size, 'reserved', r.minutes, r.pw, now());
      let b2; try { b2 = await begin(id, prov, key, r.size); } catch { q("UPDATE shares SET status='failed' WHERE id=?").run(id); log('begin_failed', prov, r.size); return send(res, 503, { error: 'We’re busy right now. Please try again after some time.' }); }
      return send(res, 200, { id, owner, ...b2 }); }
    let mm = p.match(/^\/api\/share\/([\w-]+)(\/download)?$/);
    if (mm) {
      r = row(mm[1]); if (!r || r.status !== 'ready') return send(res, 404, GONE);
      if (r.expires_at <= now() || r.phys !== 'stored') log('expired_access', r.provider);
      if (r.expires_at <= now() || r.phys !== 'stored') return send(res, 410, EXPIRED);
      if (!mm[2]) return send(res, 200, { name: r.name, size: r.size, protected: !!r.pw, expiresAt: r.expires_at });
      if (m !== 'POST') return send(res, 405, {});
      const b = await body(req);
      if (limited('dl' + ipOf(req) + r.id, 8, 6e5)) return send(res, 429, { error: 'Too many attempts. Please wait a few minutes.' });
      const badPw = r.pw && !checkPw(b.password, r.pw); if (badPw) log('wrong_password', r.provider);
      if (badPw) return send(res, 401, { error: 'Incorrect password. Please try again.' });
      const P = PROV[r.provider]; if (sent(r.provider) + r.size > P.eg) log('egress_blocked', r.provider, r.size);
      if (sent(r.provider) + r.size > P.eg) return send(res, 503, { error: 'Downloads are paused for now. Please try again later.' });
      q('INSERT INTO egress(month,provider,bytes) VALUES(?,?,?) ON CONFLICT(month,provider) DO UPDATE SET bytes=bytes+?').run(month(), r.provider, r.size, r.size);
      log('download', r.provider, r.size);
      const url = await getSignedUrl(P.s3, new GetObjectCommand({ Bucket: P.bucket, Key: r.key,
        ResponseContentDisposition: `attachment; filename="${r.name.replace(/"/g, '_')}"; filename*=UTF-8''${encodeURIComponent(r.name)}` }), { expiresIn: 60 });
      return send(res, 200, { url }); }
    if (m === 'POST' && p === '/api/p2p/create') {
      if (needPin(req, res, await body(req).catch(() => ({})))) return;
      if (limited('mk' + ipOf(req), 10, 6e4)) return send(res, 429, { error: 'Too many requests.' });
      let code; do code = String(crypto.randomInt(0, 1e6)).padStart(6, '0'); while (sessions.has(code));
      log('p2p_session'); const token = rid(16); sessions.set(code, { token, s: null, r: null, born: now(), joined: false });
      return send(res, 200, { code, token }); }
    send(res, 404, {});
  } catch (e) { console.error('error', e?.name || e); send(res, 500, { error: 'Something went wrong. Please try again.' }); }
});

// ---- P2P signalling only: relays offer/answer/ICE. File bytes never touch the server. ----
const sessions = new Map(), wss = new WebSocketServer({ noServer: true, maxPayload: 65536 });
setInterval(() => { for (const [c, s] of sessions) if (!s.joined && now() - s.born > 6e5) { s.s?.close(); sessions.delete(c); } }, 3e4).unref();
srv.on('upgrade', (req, sock, head) => {
  const u = new URL(req.url, 'http://x'), code = u.searchParams.get('code'), role = u.searchParams.get('role'), s = sessions.get(code);
  const no = () => { sock.write('HTTP/1.1 403 Forbidden\r\n\r\n'); sock.destroy(); };
  if (u.pathname !== '/ws' || !sameOrigin(req) || !s) return no();
  if (role === 'sender') { const t = u.searchParams.get('token') || ''; if (t.length !== s.token.length || !crypto.timingSafeEqual(Buffer.from(t), Buffer.from(s.token)) || s.s) return no(); }
  else if (role === 'receiver') { if (limited('join' + ipOf(req), 15, 6e4) || s.r || s.joined || now() - s.born > 6e5) return no(); }
  else return no();
  wss.handleUpgrade(req, sock, head, ws => {
    s[role === 'sender' ? 's' : 'r'] = ws; const other = () => (role === 'sender' ? s.r : s.s);
    if (role === 'receiver') { s.joined = true; log('p2p_joined'); s.s?.send(JSON.stringify({ t: 'peer' })); }
    ws.on('message', d => { try { const m = JSON.parse(d.toString()); if (['offer', 'answer', 'cand'].includes(m.t)) other()?.send(JSON.stringify(m)); } catch {} });
    ws.on('close', () => { other()?.send(JSON.stringify({ t: 'closed' })); sessions.delete(code); });
  });
});
srv.listen(+(E.PORT || 3000), E.HOST || '127.0.0.1', () => console.log(`Your Transfer on http://${E.HOST || '127.0.0.1'}:${E.PORT || 3000}`));
