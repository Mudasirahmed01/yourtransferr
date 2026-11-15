// Automated tests. Run: npm test
import test from 'node:test'; import assert from 'node:assert/strict'; import fs from 'node:fs'; import path from 'node:path'; import crypto from 'node:crypto'; import zlib from 'node:zlib';
const ROOT = path.resolve(import.meta.dirname, '..'), rd = f => fs.readFileSync(path.join(ROOT, f), 'utf8');

test('ZIP builder: valid archive, CRCs match, nested folders, empty file, unicode names', async () => {
  const src = rd('public/index.html'), code = src.split('//ZIP-START')[1].split('\n').slice(1).join('\n').split('//ZIP-END')[0], makeZip = new Function(code + ';return makeZip')();
  const big = crypto.randomBytes(3e6), mk = (p, d) => ({ p, f: new File([d], p.split('/').pop(), { lastModified: 1.7e12 }) });
  const items = [mk('d/a/x.txt', 'hello'), mk('d/empty.txt', ''), mk('d/ü 文.txt', 'u'), mk('d/big.bin', big)], z = Buffer.from(await (await makeZip(items, () => {})).arrayBuffer());
  const eocd = z.length - 22; assert.equal(z.readUInt32LE(eocd), 0x06054b50); assert.equal(z.readUInt16LE(eocd + 10), 4); let p = z.readUInt32LE(eocd + 16); const names = [];
  for (let i = 0; i < 4; i++) { assert.equal(z.readUInt32LE(p), 0x02014b50); const crc = z.readUInt32LE(p + 16), size = z.readUInt32LE(p + 24), nl = z.readUInt16LE(p + 28), off = z.readUInt32LE(p + 42); names.push(z.toString('utf8', p + 46, p + 46 + nl));
    const ds = off + 30 + z.readUInt16LE(off + 26) + z.readUInt16LE(off + 28); assert.equal(zlib.crc32(z.subarray(ds, ds + size)), crc); p += 46 + nl; }
  assert.deepEqual(names, ['d/a/x.txt', 'd/empty.txt', 'd/ü 文.txt', 'd/big.bin']); });

test('the old link/storage system is gone from the page and the deploy config', () => {
  const h = rd('public/index.html'); for (const re of [/\/api\//, /upload\/init/, /backblaze|\bb2\b/i, /filebase/i, /expires after/i, /password/i, /private link/i, /healthz/]) assert.ok(!re.test(h), 'still in index.html: ' + re);
  assert.ok(!/d1_databases|crons|^main\s*=|ASSETS|run_worker_first/m.test(rd('wrangler.toml')), 'wrangler.toml must be static assets only'); });
test('old backend files are deleted', () => { for (const f of ['worker', 'server.js', 'cleanup.js', 'report.js', 'set-cors.js', 'set-b2-cors.js', 'test/worker.test.mjs']) assert.ok(!fs.existsSync(path.join(ROOT, f)), f + ' must be deleted'); });
test('background video slot: both formats, poster, autoplay muted loop playsinline, hidden on phones', () => {
  const h = rd('public/index.html'); for (const s of ['/loop.webm', '/loop.mp4', 'poster="/poster.jpg"', 'autoplay muted loop playsinline', 'max-width:750px']) assert.ok(h.includes(s), s); });
test('P2P uses Trystero public torrent trackers + Nostr relays, no signalling server of our own', () => { const e = rd('src/entry.js'); assert.ok(/@trystero-p2p\/torrent/.test(e) && /from 'trystero'/.test(e)); assert.ok(!/wss?:\/\/|relayConfig|urls/.test(e)); });
test('SEO basics: meta, canonical, social tags, structured data, robots, sitemap, manifest, icons', () => {
  const h = rd('public/index.html'); for (const s of ['<meta name="description"', 'rel="canonical"', 'og:title', 'og:image', 'twitter:card', 'application/ld+json', 'rel="icon"', 'rel="manifest"', '<h1>']) assert.ok(h.includes(s), s);
  for (const f of ['robots.txt', 'sitemap.xml', 'site.webmanifest', 'favicon.ico', 'favicon-32x32.png', 'favicon-48x48.png', 'favicon.svg', 'apple-touch-icon.png', 'og-image.png']) assert.ok(fs.existsSync(path.join(ROOT, 'public', f)), f); });
test('text mode: toggle, note box, and the receiver shows text safely (textContent, size cap)', () => {
  const h = rd('public/index.html'); for (const s of ['id="mT"', 'id="tx"', 'maxlength="100000"', '.textContent=txtOut', 'm.txt&&m.size>5e5']) assert.ok(h.includes(s), s); });
test('info pages exist and are linked; no pop-up or push ad code anywhere', () => {
  for (const f of ['about', 'privacy', 'terms', 'contact']) assert.ok(fs.existsSync(path.join(ROOT, 'public', f + '.html')), f);
  const h = rd('public/index.html'); for (const l of ['/about', '/privacy', '/terms', '/contact']) assert.ok(h.includes('href="' + l + '"'), l);
  const all = ['index', 'about', 'privacy', 'terms', 'contact'].map(f => rd('public/' + f + '.html')).join('');
  assert.ok(!/pop-?under|monetag|propeller|push notification/i.test(all)); });
test('two ad slots exist, outside the transfer cards, hidden until ad code is added', () => {
  const h = rd('public/index.html'); assert.ok(h.includes('id="adMain"') && h.includes('id="adHome"'));
  const i = h.indexOf('id="adMain"'), r = h.indexOf('id="stR"'), s = h.indexOf('id="stS"'); assert.ok(i > r && i > s, 'ad slot must come after the transfer cards');
  assert.ok(/id="adMain"/.test(h) && /class="ad-slot hide" id="adMain"/.test(h) && /class="ad-slot hide" id="adHome"/.test(h)); });
test('in-app browser detection: Facebook/Instagram/WebView on Android and iPhone are flagged, real Chrome/Safari are not', () => {
  const h = rd('public/index.html'), code = h.split('//IAB-START')[1].split('//IAB-END')[0], iabInfo = new Function(code + ';return iabInfo')();
  const A = 'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Mobile Safari/537.36', I = 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) ';
  assert.equal(iabInfo(A).app, false); assert.equal(iabInfo(I + 'Version/17.5 Mobile/15E148 Safari/604.1').app, false); assert.equal(iabInfo(I + 'CriOS/126.0 Mobile/15E148 Safari/604.1').app, false);
  assert.equal(iabInfo('Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/126.0 Safari/537.36').app, false);
  assert.equal(iabInfo(A + ' [FB_IAB/FB4A;FBAV/450.0.0.0;]').app, true); assert.equal(iabInfo(A.replace('Mobile Safari', 'Mobile Safari') + ' Instagram 330.0.0.0 Android').app, true);
  assert.equal(iabInfo(A.replace('Chrome/', '; wv) Chrome/')).app, true); assert.equal(iabInfo(I + 'Mobile/15E148 Instagram 330.0.0.0 (iPhone14,2; iOS 17_5)').app, true); assert.equal(iabInfo(I + 'Mobile/15E148 [FBAN/FBIOS;FBAV/450.0;]').app, true);
  assert.equal(iabInfo(I + 'Mobile/15E148 Instagram 330').ios, true); assert.equal(iabInfo(A + ' Instagram 330').and, true);
  for (const s of ['id="iab"', 'id="iabC"', 'id="iabX"', 'com.android.chrome', 'Open in Safari', 'sessionStorage']) assert.ok(h.includes(s), s); });
