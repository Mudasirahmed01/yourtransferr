// Automated tests (no real B2/Filebase calls needed). Run: npm test
import test, { before, after } from 'node:test'; import assert from 'node:assert/strict'; import { spawn } from 'node:child_process'; import http from 'node:http';
import fs from 'node:fs'; import os from 'node:os'; import path from 'node:path'; import crypto from 'node:crypto'; import zlib from 'node:zlib';
import { DatabaseSync } from 'node:sqlite'; import WebSocket from 'ws';
const ROOT = path.resolve(import.meta.dirname, '..'), PORT = 3190, B = `http://127.0.0.1:${PORT}`, DB = path.join(os.tmpdir(), `yt-test-${process.pid}.db`);
let srv; const post = (p, b) => fetch(B + p, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(b || {}) }).then(async r => ({ s: r.status, j: await r.json() }));
const init = (size, x = {}) => post('/api/upload/init', { name: 'a.bin', size, minutes: 60, ...x });
const wsOpen = (q, origin) => new Promise((ok, no) => { const w = new WebSocket(`ws://127.0.0.1:${PORT}/ws?${q}`, origin ? { origin } : {}); w.on('open', () => ok(w)); w.on('error', no); w.on('unexpected-response', () => no(new Error('rejected'))); });
const nextMsg = w => new Promise(r => w.once('message', d => r(JSON.parse(d.toString()))));
before(async () => { fs.rmSync(DB, { force: true });
  srv = spawn(process.execPath, ['server.js'], { cwd: ROOT, env: { ...process.env, PORT: String(PORT), DB_PATH: DB, B2_CAP_BYTES: '1000', FILEBASE_CAP_BYTES: '1000', B2_KEY_ID: 'test', B2_APP_KEY: 'test', FILEBASE_KEY: 'test', FILEBASE_SECRET: 'test' } });
  await new Promise(r => srv.stdout.on('data', d => /Your Transfer on/.test(d) && r())); });
after(async () => { // Windows keeps the DB file locked until the server process has fully exited
  if (srv.exitCode === null) await new Promise(r => { srv.once('exit', r); srv.kill(); });
  try { fs.rmSync(DB, { force: true, maxRetries: 10, retryDelay: 100 }); } catch {} });

test('unknown page returns the 404 page; home page loads', async () => {
  const a = await fetch(B + '/nope'), b = await fetch(B + '/'); assert.equal(a.status, 404); assert.match(await a.text(), /Page not found/); assert.equal(b.status, 200); });
test('size and expiry validation', async () => {
  assert.equal((await init(2.6e9)).s, 400); assert.equal((await init(100, { minutes: 7 })).s, 400); assert.equal((await init(100, { minutes: 2880 })).s, 400);
  for (const m of [15, 20, 30, 60, 360, 720, 1440]) assert.equal((await init(0, { minutes: m })).s, 200); });
test('retry moves an upload to the other provider once', async () => {
  const a = await init(100); assert.match(a.j.uploadUrl, /backblazeb2/);
  const r = await post('/api/upload/retry', { id: a.j.id, owner: a.j.owner }); assert.equal(r.s, 200); assert.match(r.j.uploadUrl, /filebase/);
  assert.equal((await post('/api/upload/retry', { id: a.j.id, owner: a.j.owner })).s, 404); });
test('routing: B2 first, Filebase fallback, then polite rejection (never split)', async () => {
  const a = await init(600), b = await init(600), c = await init(600);
  assert.match(a.j.uploadUrl, /backblazeb2/); assert.match(b.j.uploadUrl, /filebase/); assert.equal(c.s, 507); assert.match(c.j.error, /try again after some time/);
  assert.equal((await post('/api/upload/retry', { id: a.j.id, owner: a.j.owner })).s, 507); // other provider is full too -> refused
  assert.equal((await init(100)).s, 200); }); // pushes B2 to 80% of its limit -> usage warning
test('expired, missing and password-protected links', async () => {
  const db = new DatabaseSync(DB), now = Date.now(), salt = crypto.randomBytes(16), pw = salt.toString('hex') + ':' + crypto.scryptSync('secret', salt, 32).toString('hex');
  const ins = db.prepare("INSERT INTO shares(id,owner,provider,key,name,size,status,minutes,expires_at,pw,phys,created_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?)");
  ins.run('expired1', 'o', 'b2', 't/e', 'e.txt', 0, 'ready', 15, now - 1000, null, 'stored', now); ins.run('locked01', 'o', 'b2', 't/l', 'l.txt', 0, 'ready', 15, now + 6e5, pw, 'stored', now); db.close();
  assert.equal((await fetch(B + '/api/share/expired1')).status, 410); assert.equal((await fetch(B + '/api/share/missing1')).status, 404);
  assert.equal((await post('/api/share/expired1/download', {})).s, 410);
  const info = await (await fetch(B + '/api/share/locked01')).json(); assert.equal(info.protected, true);
  const ok = await post('/api/share/locked01/download', { password: 'secret' }); assert.equal(ok.s, 200); assert.match(ok.j.url, /X-Amz-Expires=60/);
  assert.equal((await post('/api/share/locked01/download', { password: 'wrong' })).s, 401);
  let last; for (let i = 0; i < 9; i++) last = await post('/api/share/locked01/download', { password: 'wrong' }); assert.equal(last.s, 429); });
test('P2P pairing: code format, token auth, one receiver, isolation, origin check, relay', async () => {
  const s1 = (await post('/api/p2p/create')).j, s2 = (await post('/api/p2p/create')).j; assert.match(s1.code, /^\d{6}$/); assert.notEqual(s1.code, s2.code);
  await assert.rejects(wsOpen(`role=sender&code=${s1.code}&token=wrong`)); await assert.rejects(wsOpen(`role=receiver&code=${s1.code}`, 'http://evil.example'));
  const sender = await wsOpen(`role=sender&code=${s1.code}&token=${s1.token}`), peer = nextMsg(sender), recv = await wsOpen(`role=receiver&code=${s1.code}`);
  assert.equal((await peer).t, 'peer'); await assert.rejects(wsOpen(`role=receiver&code=${s1.code}`));
  const got = nextMsg(recv); sender.send(JSON.stringify({ t: 'offer', d: { sdp: 'x' } })); assert.equal((await got).t, 'offer');
  const other = await wsOpen(`role=sender&code=${s2.code}&token=${s2.token}`); let leaked = false; recv.on('message', () => { leaked = true; }); other.send(JSON.stringify({ t: 'offer', d: {} }));
  await new Promise(r => setTimeout(r, 200)); assert.equal(leaked, false); [sender, recv, other].forEach(w => w.close()); });
test('ZIP builder: valid archive, CRCs match, nested folders, empty file, unicode names', async () => {
  const src = fs.readFileSync(path.join(ROOT, 'public/index.html'), 'utf8'), code = src.split('//ZIP-START')[1].split('\n').slice(1).join('\n').split('//ZIP-END')[0], makeZip = new Function(code + ';return makeZip')();
  const big = crypto.randomBytes(3e6), mk = (p, d) => ({ p, f: new File([d], p.split('/').pop(), { lastModified: 1.7e12 }) });
  const items = [mk('d/a/x.txt', 'hello'), mk('d/empty.txt', ''), mk('d/ü 文.txt', 'u'), mk('d/big.bin', big)], z = Buffer.from(await (await makeZip(items, () => {})).arrayBuffer());
  const eocd = z.length - 22; assert.equal(z.readUInt32LE(eocd), 0x06054b50); assert.equal(z.readUInt16LE(eocd + 10), 4); let p = z.readUInt32LE(eocd + 16); const names = [];
  for (let i = 0; i < 4; i++) { assert.equal(z.readUInt32LE(p), 0x02014b50); const crc = z.readUInt32LE(p + 16), size = z.readUInt32LE(p + 24), nl = z.readUInt16LE(p + 28), off = z.readUInt32LE(p + 42); names.push(z.toString('utf8', p + 46, p + 46 + nl));
    const ds = off + 30 + z.readUInt16LE(off + 26) + z.readUInt16LE(off + 28); assert.equal(zlib.crc32(z.subarray(ds, ds + size)), crc); p += 46 + nl; }
  assert.deepEqual(names, ['d/a/x.txt', 'd/empty.txt', 'd/ü 文.txt', 'd/big.bin']); });
test('operational log + schema version; log never holds names, ids, passwords or codes', async () => {
  const db = new DatabaseSync(DB), ev = db.prepare('SELECT * FROM events').all(), types = new Set(ev.map(e => e.type)), ids = db.prepare('SELECT id FROM shares').all().map(x => x.id); const ver = db.prepare('PRAGMA user_version').get().user_version; db.close();
  for (const t of ['upload_start', 'failover', 'failover_refused', 'capacity_full', 'download', 'wrong_password', 'expired_access', 'p2p_session', 'p2p_joined', 'usage_warning']) assert.ok(types.has(t), 'missing event ' + t);
  const dump = JSON.stringify(ev); assert.ok(!dump.includes('a.bin') && !dump.includes('secret') && !ids.some(i => dump.includes(i))); assert.equal(ver, 3); });
test('rate limiting kicks in on rapid upload requests', async () => {
  const r = []; for (let i = 0; i < 25; i++) r.push((await init(0)).s); assert.ok(r.includes(429)); });

test('multipart resume flow against a mock S3: 3 parts, ETags, retry one part, complete, cancel aborts', async () => {
  const objs = new Map(), parts = new Map(), calls = [];
  const mock = http.createServer((req, res) => { const u = new URL(req.url, 'http://x'), chunks = []; req.on('data', d => chunks.push(d));
    req.on('end', () => { const t = req.method + (u.searchParams.has('uploads') ? ' init' : u.searchParams.has('partNumber') ? ' part' : u.searchParams.has('uploadId') ? ' upload' : ''); calls.push(t);
      if (t === 'POST init') res.end('<InitiateMultipartUploadResult><Bucket>b</Bucket><Key>k</Key><UploadId>UP1</UploadId></InitiateMultipartUploadResult>');
      else if (t === 'PUT part') { const n = u.searchParams.get('partNumber'); parts.set(n, Buffer.concat(chunks).length); res.writeHead(200, { ETag: `"etag${n}"` }); res.end(); }
      else if (t === 'POST upload') { objs.set(u.pathname, [...parts.values()].reduce((a, b) => a + b, 0)); res.end('<CompleteMultipartUploadResult><Location>x</Location><Bucket>b</Bucket><Key>k</Key><ETag>"z"</ETag></CompleteMultipartUploadResult>'); }
      else if (t === 'DELETE upload') { res.writeHead(204); res.end(); }
      else if (t === 'HEAD') { objs.has(u.pathname) ? (res.writeHead(200, { 'content-length': objs.get(u.pathname) }), res.end()) : (res.writeHead(404), res.end()); }
      else res.end(); }); });
  await new Promise(r => mock.listen(3189, '127.0.0.1', r));
  const db2 = path.join(os.tmpdir(), `yt-mp-${process.pid}.db`); fs.rmSync(db2, { force: true });
  const s2 = spawn(process.execPath, ['server.js'], { cwd: ROOT, env: { ...process.env, PORT: '3188', DB_PATH: db2, TEST_S3_ENDPOINT: 'http://127.0.0.1:3189', B2_KEY_ID: 't', B2_APP_KEY: 't', FILEBASE_KEY: 't', FILEBASE_SECRET: 't', B2_CAP_BYTES: '9000000000' } });
  await new Promise(r => s2.stdout.on('data', d => /Your Transfer on/.test(d) && r()));
  const P2 = (p, b) => fetch(`http://127.0.0.1:3188${p}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(b) }).then(async r => ({ s: r.status, j: await r.json() }));
  try {
    const SIZE = 40000000, a = await P2('/api/upload/init', { name: 'big.bin', size: SIZE, minutes: 60 }); assert.equal(a.s, 200); assert.equal(a.j.multipart.parts, 3); assert.equal(a.j.multipart.partSize, 16777216);
    const put = async n => { const { j } = await P2('/api/upload/part', { id: a.j.id, owner: a.j.owner, n }), len = n < 3 ? 16777216 : SIZE - 2 * 16777216, r = await fetch(j.url, { method: 'PUT', body: Buffer.alloc(len) }); assert.equal(r.status, 200); return r.headers.get('etag'); };
    assert.equal((await P2('/api/upload/part', { id: a.j.id, owner: a.j.owner, n: 4 })).s, 400); assert.equal((await P2('/api/upload/part', { id: a.j.id, owner: 'x', n: 1 })).s, 404);
    const etags = [await put(1), await put(2)]; await put(2); /* part 2 repeated: a retry only re-sends that part */ etags.push(await put(3)); assert.deepEqual(etags, ['"etag1"', '"etag2"', '"etag3"']);
    assert.equal((await P2('/api/upload/complete', { id: a.j.id, owner: a.j.owner, parts: etags.slice(0, 2) })).s, 409); // missing a part -> refused
    const done = await P2('/api/upload/complete', { id: a.j.id, owner: a.j.owner, parts: etags }); assert.equal(done.s, 200); assert.match(done.j.link, /^\/d\//);
    const info = await (await fetch(`http://127.0.0.1:3188/api/share/${a.j.id}`)).json(); assert.equal(info.size, SIZE);
    const c = await P2('/api/upload/init', { name: 'c.bin', size: 20000000, minutes: 60 }); assert.equal((await P2('/api/upload/cancel', { id: c.j.id, owner: c.j.owner })).s, 200); assert.ok(calls.includes('DELETE upload'), 'cancel must abort the multipart upload');
  } finally { s2.kill(); mock.close(); await new Promise(r => s2.once('exit', r)); try { fs.rmSync(db2, { force: true, maxRetries: 10, retryDelay: 100 }); } catch {} } });

test('owner PIN + saved state survives a restart on a wiped disk (Linux/macOS only)', { skip: process.platform === 'win32' }, async () => {
  const store = new Map(), mock = http.createServer((req, res) => { const u = new URL(req.url, 'http://x'), ch = []; req.on('data', d => ch.push(d));
    req.on('end', () => { if (req.method === 'PUT') { store.set(u.pathname, Buffer.concat(ch)); res.writeHead(200, { ETag: '"e"' }); res.end(); }
      else if (req.method === 'GET' && store.has(u.pathname)) { res.writeHead(200, { 'content-length': store.get(u.pathname).length }); res.end(store.get(u.pathname)); }
      else if (req.method === 'HEAD' && store.has(u.pathname)) { res.writeHead(200, { 'content-length': store.get(u.pathname).length }); res.end(); }
      else { res.writeHead(404); res.end(); } }); });
  await new Promise(r => mock.listen(3187, '127.0.0.1', r)); const mkDb = n => path.join(os.tmpdir(), `yt-st${n}-${process.pid}.db`), procs = [];
  const start = async (db, port) => { fs.rmSync(db, { force: true }); const p = spawn(process.execPath, ['server.js'], { cwd: ROOT, env: { ...process.env, PORT: String(port), DB_PATH: db, PERSIST_STATE: '1', OWNER_PIN: '4321', TEST_S3_ENDPOINT: 'http://127.0.0.1:3187', B2_KEY_ID: 't', B2_APP_KEY: 't', FILEBASE_KEY: 't', FILEBASE_SECRET: 't', B2_CAP_BYTES: '9000000000' } }); procs.push(p);
    await new Promise(r => p.stdout.on('data', d => /Your Transfer on/.test(d) && r())); return p; };
  const call = (port, p, b) => fetch(`http://127.0.0.1:${port}${p}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(b) }).then(async r => ({ s: r.status, j: await r.json() }));
  try {
    const s1 = await start(mkDb(1), 3186);
    assert.equal((await call(3186, '/api/upload/init', { name: 'k.txt', size: 5, minutes: 60 })).s, 401); assert.equal((await call(3186, '/api/upload/init', { name: 'k.txt', size: 5, minutes: 60, pin: '0000' })).s, 401); assert.equal((await call(3186, '/api/p2p/create', {})).s, 401);
    const a = await call(3186, '/api/upload/init', { name: 'k.txt', size: 5, minutes: 60, pin: '4321' }); assert.equal(a.s, 200); assert.equal((await call(3186, '/api/p2p/create', { pin: '4321' })).s, 200);
    assert.equal((await fetch(a.j.uploadUrl, { method: 'PUT', body: 'hello' })).status, 200); assert.equal((await call(3186, '/api/upload/complete', { id: a.j.id, owner: a.j.owner })).s, 200);
    await new Promise(r => { s1.once('exit', r); s1.kill('SIGTERM'); }); assert.ok([...store.keys()].some(k => k.includes('_state/data.db')), 'state saved to the bucket on shutdown');
    await start(mkDb(2), 3185); // brand-new empty disk
    const info = await (await fetch(`http://127.0.0.1:3185/api/share/${a.j.id}`)).json(); assert.equal(info.name, 'k.txt'); assert.equal(info.size, 5);
  } finally { procs.forEach(p => p.kill()); mock.close(); await new Promise(r => setTimeout(r, 300)); for (const n of [1, 2]) try { fs.rmSync(mkDb(n), { force: true }); } catch {} } });
