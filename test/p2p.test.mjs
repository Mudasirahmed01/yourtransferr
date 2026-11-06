// Tests the P2P protocol (handshake, consent, 8 MiB verified blocks, ack) over an in-memory network shaped like Trystero's room API.
import test from 'node:test'; import assert from 'node:assert/strict'; import crypto from 'node:crypto';
import { newCode, normCode, validCode, fmtCode, linkFromRoom, sender, receiver } from '../src/p2p.js';
const tick = () => new Promise(r => setTimeout(r, 0)), wait = (f, ms = 8000) => new Promise((ok, no) => { const t0 = Date.now(), i = setInterval(() => { if (f()) { clearInterval(i); ok(); } else if (Date.now() - t0 > ms) { clearInterval(i); no(new Error('timeout')); } }, 5); });
function net({ corrupt = -1, down = [] } = {}) { // returns join(strategyName) -> joinRoom(config, roomId)
  const rooms = new Map(); let n = 0;
  return strat => (cfg, roomId) => { const key = strat + ':' + roomId, id = strat + '-p' + ++n, members = rooms.get(key) || rooms.set(key, []).get(key), acts = new Map(), me = { id, acts, room: null };
    const room = { onPeerJoin: null, onPeerLeave: null,
      makeAction(type) { const a = { onMessage: null, async send(data, { target, metadata } = {}) { const to = members.find(m => m.id === target); if (!to) return; await tick();
        let d = data instanceof ArrayBuffer ? data.slice(0) : JSON.parse(JSON.stringify(data)); if (type === 'blk' && metadata && metadata.i === corrupt) new Uint8Array(d)[0] ^= 1;
        to.acts.get(type)?.onMessage?.(d, { peerId: id, metadata }); a.onProgress?.(1); } }; acts.set(type, a); return a; },
      leave() { const i = members.indexOf(me); if (i >= 0) members.splice(i, 1); members.forEach(m => setTimeout(() => m.room.onPeerLeave?.(id), 0)); } };
    me.room = room; if (!down.includes(strat)) { members.forEach(m => setTimeout(() => { m.room.onPeerJoin?.(id); room.onPeerJoin?.(m.id); }, 5)); } members.push(me); return room; };
}
const links = (join, code) => ['torrent', 'nostr'].map(s => linkFromRoom(s, join(s)({ appId: 'x', password: code }, 'yt-' + code)));
const hooks = () => { const s = { prog: 0, state: [], done: null, fail: null }; return { s, h: { onState: x => s.state.push(x), onProgress: d => { s.prog = d; }, onDone: ok => { s.done = ok; }, onFail: m => { s.fail = m; } } }; };
const run = async ({ size, join = net(), accept = true, tweak } = {}) => {
  const code = newCode(), file = new File([crypto.randomBytes(size)], 'f.bin'), S = hooks(), got = []; let offer = null, R = { done: null, fail: null, prog: 0 };
  const sx = sender(links(join, code), file, S.h);
  const rx = receiver(links(join, code), { onOffer: (m, acc) => { offer = m; acc(accept ? { write: d => { got.push(Buffer.from(d)); }, close() {}, abort() {} } : null); }, onProgress: d => { R.prog = d; }, onDone: () => { R.done = true; }, onFail: m => { R.fail = m; } });
  tweak && tweak({ sx, rx, S, R }); return { file, S, R, got, sx, rx, offer: () => offer, code };
};

test('code helpers: 8 chars, no ambiguous characters, unique, normalised', () => {
  const a = new Set(Array.from({ length: 200 }, newCode)); assert.equal(a.size, 200); for (const c of a) assert.ok(validCode(c) && !/[01OI]/.test(c));
  assert.equal(normCode(' ab3c-d4ef '), 'AB3CD4EF'); assert.equal(fmtCode('ABCD2345'), 'ABCD-2345'); assert.ok(!validCode('ABC')); });
test('transfer of 20 MB (3 blocks): bytes identical, receiver acknowledges, sender shows done only after ack', async () => {
  const t = await run({ size: 20e6 }); await wait(() => t.S.s.done !== null || t.S.s.fail);
  assert.equal(t.S.s.done, true); assert.equal(t.R.done, true); assert.deepEqual(Buffer.concat(t.got), Buffer.from(await t.file.arrayBuffer())); assert.equal(t.offer().size, 20e6); assert.ok(t.S.s.state.includes('verifying')); });
test('empty file completes', async () => { const t = await run({ size: 0 }); await wait(() => t.S.s.done !== null || t.S.s.fail); assert.equal(t.S.s.done, true); assert.equal(t.got.length, 0); });
test('a corrupted block is detected: receiver fails, sender is told it failed', async () => {
  const t = await run({ size: 20e6, join: net({ corrupt: 1 }) }); await wait(() => t.R.fail && t.S.s.done !== null);
  assert.match(t.R.fail, /Integrity/); assert.equal(t.S.s.done, false); });
test('receiver can decline', async () => { const t = await run({ size: 1000, accept: false }); await wait(() => t.S.s.fail); assert.match(t.S.s.fail, /declined/); });
test('works when one of the two signalling methods is down (only Nostr connects)', async () => {
  const t = await run({ size: 3e6, join: net({ down: ['torrent'] }) }); await wait(() => t.S.s.done !== null || t.S.s.fail); assert.equal(t.S.s.done, true); });
test('a second receiver is told the sender is busy and does not disturb the transfer', async () => {
  const join = net(), t = await run({ size: 12e6, join }); let busy = null;
  receiver(links(join, t.code), { onOffer() { assert.fail('must not get an offer'); }, onProgress() {}, onDone() {}, onFail: m => { busy = m; } });
  await wait(() => t.S.s.done !== null || t.S.s.fail); assert.equal(t.S.s.done, true); await wait(() => busy); assert.match(busy, /already connected/); });
test('a different code never pairs', async () => { const join = net(), a = await run({ size: 100, join }); let offered = false;
  receiver(links(join, newCode()), { onOffer() { offered = true; }, onProgress() {}, onDone() {}, onFail() {} }); await new Promise(r => setTimeout(r, 200)); assert.equal(offered, false); a.sx.stop(); a.rx.stop(); });
test('if the sender disappears mid-transfer the receiver reports it', async () => {
  const t = await run({ size: 30e6 }); await wait(() => t.R.prog > 0); t.sx.stop(); await wait(() => t.R.fail); assert.match(t.R.fail, /disconnected|Cancelled/i); });
test('a text note is flagged to the receiver and arrives intact; plain files are not flagged', async () => {
  const join = net(), code = newCode(), text = 'Hello, نمستے 👋\nline 2', file = new Blob([text]); file.name = 'Text'; file.txt = 1;
  const S = hooks(), parts = []; let offer = null, done = null;
  sender(links(join, code), file, S.h);
  receiver(links(join, code), { onOffer: (m, acc) => { offer = m; acc({ write: d => { parts.push(Buffer.from(d)); }, close() {}, abort() {} }); }, onProgress() {}, onDone: m => { done = m; }, onFail() {} });
  await wait(() => S.s.done !== null || S.s.fail);
  assert.equal(S.s.done, true); assert.equal(offer.txt, true); assert.equal(done.txt, true); assert.equal(Buffer.concat(parts).toString('utf8'), text);
  const f = await run({ size: 10 }); await wait(() => f.S.s.done !== null || f.S.s.fail); assert.equal(f.offer().txt, false); });
