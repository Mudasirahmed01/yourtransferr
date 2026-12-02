import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createDevices, memStore, roomName, dayOf } from '../src/devices.js';

// a handler that throws or rejects is logged by a real transport, it does not crash anything
const swallow = f => { try { const r = f(); if (r && r.catch) r.catch(() => {}); } catch {} };
// ---- mock network: rooms of endpoints, ordered delivery, structured-clone like a real data channel ----
function makeHub() {
  const eps = new Map(), rooms = new Map(); let n = 0;
  const JIT = +process.env.JIT || 0;
  const later = (to, f) => { if (typeof to === 'function') { f = to; to = null; } if (!JIT || !to) return setTimeout(f, 0); to.q = (to.q || Promise.resolve()).then(() => new Promise(r => setTimeout(() => { try { f(); } finally { r(); } }, Math.random() * JIT))); };
  return {
    link(room) {
      const pid = 'peer' + (++n), ep = { pid, room, h: {}, alive: true };
      eps.set(pid, ep);
      const set = rooms.get(room) || rooms.set(room, new Set()).get(room);
      const L = {
        name: 'mock',
        ctl: async (m, to) => { const t = eps.get(to); if (!t || !t.alive) return; // a message to a device that just left is simply lost
         const c = structuredClone(m); later(t, () => swallow(() => t.h.ctl && t.h.ctl(c, pid))); },
        blk: async (buf, to, md, prog) => { const t = eps.get(to); if (!t || !t.alive) throw new Error('gone'); const c = buf.slice(0), m = structuredClone(md); later(t, () => swallow(() => t.h.blk && t.h.blk(c, pid, m))); prog && prog(1); },
        onCtl: f => { ep.h.ctl = f; }, onBlk: f => { ep.h.blk = f; }, onJoin: f => { ep.h.join = f; }, onLeave: f => { ep.h.leave = f; },
        leave: () => { if (!ep.alive) return; ep.alive = false; set.delete(ep); for (const o of set) later(o, () => swallow(() => o.h.leave && o.h.leave(pid))); }
      };
      later(() => { for (const o of set) if (o !== ep) { later(o, () => swallow(() => o.h.join && o.h.join(pid))); later(ep, () => swallow(() => ep.h.join && ep.h.join(o.pid))); } });
      set.add(ep);
      return L;
    },
    eps
  };
}
const until = async (f, ms = 4000) => { const t0 = Date.now(); while (Date.now() - t0 < ms) { if (await f()) return; await new Promise(r => setTimeout(r, 15)); } throw new Error('timeout waiting for: ' + f); };

function peer(hub, name, extra = {}) {
  const store = memStore(), clock = { t: Date.UTC(2026, 11, 1, 12) }, inbox = [];
  const D = createDevices({
    store, name, tickMs: 3600e3, now: () => clock.t,
    open: (secret, room) => [hub.link('t:' + room), hub.link('n:' + room)],
    onIncoming: rec => ({
      onOffer: (meta, accept, stop) => { const parts = []; inbox.push({ from: rec.name, meta, stop }); if (extra.decline) return accept(null); accept({ write: d => { parts.push(d); }, close: async () => { inbox.at(-1).data = Buffer.concat(parts.map(p => Buffer.from(p))); }, abort: () => {} }); },
      onProgress: () => {}, onDone: m => { inbox.at(-1).done = m; }, onFail: m => { inbox.at(-1).fail = m; }
    }),
    ...extra.opts
  });
  return { D, store, clock, inbox };
}
const yes = async () => true;
async function paired(hub, an = 'Laptop', bn = 'Phone') {
  const A = peer(hub, an), B = peer(hub, bn); await A.D.init(); await B.D.init();
  const code = 'yp-' + Math.random();
  const pa = A.D.pairByCode([hub.link(code), hub.link(code + 'x')], { confirm: yes }), pb = B.D.pairByCode([hub.link(code), hub.link(code + 'x')], { confirm: yes });
  assert.deepEqual([await pa.promise, await pb.promise], ['saved', 'saved']);
  return { A, B };
}

test('pairing stores the same secret on both sides and both become online', async () => {
  const hub = makeHub(), { A, B } = await paired(hub);
  const la = A.D.list(), lb = B.D.list();
  assert.equal(la.length, 1); assert.equal(lb.length, 1);
  assert.equal(la[0].name, 'Phone'); assert.equal(lb[0].name, 'Laptop');
  assert.equal(la[0].id, B.D.me().id);
  assert.equal((await A.store.get('dev:' + B.D.me().id)).secret, (await B.store.get('dev:' + A.D.me().id)).secret);
  await until(() => A.D.list()[0].online && B.D.list()[0].online);
  A.D.stop(); B.D.stop();
});

test('declining on one side saves nothing on either side', async () => {
  const hub = makeHub(), A = peer(hub, 'A'), B = peer(hub, 'B'); await A.D.init(); await B.D.init();
  const pa = A.D.pairByCode([hub.link('c1')], { confirm: yes }), pb = B.D.pairByCode([hub.link('c1')], { confirm: async () => false });
  assert.equal(await pb.promise, 'declined'); assert.equal(await pa.promise, 'declined');
  assert.equal(A.D.list().length, 0); assert.equal(B.D.list().length, 0);
  A.D.stop(); B.D.stop();
});

test('a peer that does not offer saving devices ends as "unsupported"', async () => {
  const hub = makeHub(), A = peer(hub, 'A'); await A.D.init();
  const pa = A.D.pairByCode([hub.link('c2')], { confirm: yes, wait: 200 }); hub.link('c2'); // silent stranger
  assert.equal(await pa.promise, 'unsupported'); A.D.stop();
});

test('sends a multi-block file (SHA-256 checked) and a text, device to device', async () => {
  const hub = makeHub(), { A, B } = await paired(hub); await until(() => A.D.list()[0].online && B.D.list()[0].online);
  const bytes = Buffer.alloc(17 * 1024 * 1024); for (let i = 0; i < bytes.length; i += 4099) bytes[i] = (i / 4099) & 255;
  const f = new Blob([bytes]); f.name = 'big.bin';
  const log = [], r = new Promise((ok, no) => A.D.send(B.D.me().id, f, { onState: s => log.push(s), onProgress: () => {}, onDone: ok, onFail: no }));
  assert.equal(await r, true); assert.deepEqual(log.filter((s, i) => log.indexOf(s) === i), ['offered', 'sending', 'verifying']);
  const got = B.inbox.at(-1); assert.equal(got.meta.name, 'big.bin'); assert.equal(got.from, 'Laptop'); assert.ok(got.data.equals(bytes));
  const t = new Blob(['https://example.com/a-long-link?x=1']); t.name = 'Text'; t.txt = 1;
  assert.equal(await new Promise((ok, no) => B.D.send(A.D.me().id, t, { onProgress: () => {}, onDone: ok, onFail: no })), true);
  assert.equal(A.inbox.at(-1).data.toString(), 'https://example.com/a-long-link?x=1'); assert.equal(A.inbox.at(-1).meta.txt, true);
  assert.equal(A.D.list()[0].busy, false); assert.equal(B.D.list()[0].busy, false);
  A.D.stop(); B.D.stop();
});

test('a declined offer fails cleanly and the next transfer still works', async () => {
  const hub = makeHub(), A = peer(hub, 'A'), B = peer(hub, 'B', { decline: true }); await A.D.init(); await B.D.init();
  const code = 'cd', pa = A.D.pairByCode([hub.link(code)], { confirm: yes }), pb = B.D.pairByCode([hub.link(code)], { confirm: yes }); await pa.promise; await pb.promise;
  await until(() => A.D.list()[0].online);
  const f = new Blob(['hello']); f.name = 'h.txt';
  await assert.rejects(new Promise((ok, no) => A.D.send(B.D.me().id, f, { onProgress() {}, onDone: ok, onFail: m => no(new Error(m)) })), /declined/);
  await until(() => !A.D.list()[0].busy && !B.D.list()[0].busy);
  A.D.stop(); B.D.stop();
});

test('cancelling mid-way stops both sides', async () => {
  const hub = makeHub(), { A, B } = await paired(hub); await until(() => A.D.list()[0].online && B.D.list()[0].online);
  const f = new Blob([Buffer.alloc(40 * 1024 * 1024)]); f.name = 'x.bin'; let h;
  const failed = new Promise(ok => { h = A.D.send(B.D.me().id, f, { onState: s => { if (s === 'sending') setTimeout(() => h.stop(), 0); }, onProgress() {}, onDone: () => ok('done'), onFail: m => ok(m) }); });
  await until(() => B.inbox.at(-1) && B.inbox.at(-1).fail); assert.match(B.inbox.at(-1).fail, /disconnected/);
  await until(() => !A.D.list()[0].busy && !B.D.list()[0].busy);
  A.D.stop(); B.D.stop();
});

test('forgetting a device also removes it on the other device', async () => {
  const hub = makeHub(), { A, B } = await paired(hub); await until(() => A.D.list()[0].online && B.D.list()[0].online);
  let removed = null; B.D.stop();
  const B2 = peer(hub, 'Phone'); // same store is not needed here; re-use B's data by building a new instance on it
  A.D.stop(); void B2;
  // re-create both on their stores so we can observe the event
  const mk = (p, name, ev) => createDevices({ store: p.store, name, tickMs: 3600e3, now: () => p.clock.t, open: (s, r) => [hub.link('t:' + r), hub.link('n:' + r)], on: ev });
  const A3 = mk(A, 'Laptop', () => {}), B3 = mk(B, 'Phone', (t, d) => { if (t === 'removed') removed = d; });
  await A3.init(); await B3.init(); await until(() => A3.list()[0].online && B3.list()[0].online);
  await A3.forget(A3.list()[0].id);
  await until(() => B3.list().length === 0); assert.equal(removed, 'Laptop');
  assert.equal(await B.store.get('dev:' + A.D.me().id), undefined);
  A3.stop(); B3.stop();
});

test('saved data survives a restart (reload)', async () => {
  const hub = makeHub(), { A, B } = await paired(hub); A.D.stop(); B.D.stop();
  const A2 = createDevices({ store: A.store, tickMs: 3600e3, now: () => A.clock.t, open: (s, r) => [hub.link('t:' + r), hub.link('n:' + r)] });
  await A2.init(); assert.equal(A2.list().length, 1); assert.equal(A2.me().id, A.D.me().id); A2.stop();
});

test('a device that cannot sign with the saved key never becomes online', async () => {
  const hub = makeHub(), { A, B } = await paired(hub); B.D.stop(); A.D.stop(); await new Promise(r => setTimeout(r, 30));
  const id = B.D.me().id, room = await roomName((await A.store.get('dev:' + id)).secret, dayOf(A.clock.t));
  const evil = hub.link('t:' + room); let proofs = 0; // knows the room, claims to be the phone, but has no private key
  evil.onJoin(pid => evil.ctl({ x: 'hi', id, n: 'ab'.repeat(16), name: 'Phone' }, pid));
  evil.onCtl((m, pid) => { if (m.x === 'hi') { proofs++; evil.ctl({ x: 'proof', s: '0'.repeat(128) }, pid); } });
  const A2 = createDevices({ store: A.store, tickMs: 3600e3, now: () => A.clock.t, open: (s, r) => [hub.link('t:' + r), hub.link('n:' + r)] });
  await A2.init(); await until(() => proofs > 0);
  await new Promise(r => setTimeout(r, 300)); assert.equal(A2.list()[0].online, false);
  const f = new Blob(['x']); f.name = 'x'; // and sending to it is refused as offline
  await assert.rejects(new Promise((ok, no) => A2.send(id, f, { onProgress() {}, onDone: ok, onFail: m => no(new Error(m)) })), /offline/);
  A2.stop();
});

test('the daily room changes, devices re-meet on the new day, and unseen devices expire', async () => {
  const hub = makeHub(), { A, B } = await paired(hub); await until(() => A.D.list()[0].online && B.D.list()[0].online);
  A.clock.t += 864e5; B.clock.t += 864e5; await A.D.refresh(); await B.D.refresh();
  await until(() => A.D.list()[0].online && B.D.list()[0].online);
  B.D.stop(); await until(() => !A.D.list()[0].online);
  A.clock.t += 6 * 864e5; await A.D.refresh(); assert.equal(A.D.list().length, 1); // 6 days: still there
  A.clock.t += 2 * 864e5; await A.D.refresh(); assert.equal(A.D.list().length, 0); // 8 days: forgotten
  A.D.stop();
});

test('ttl "never" keeps devices, and the limit of 10 is enforced', async () => {
  const hub = makeHub(), A = peer(hub, 'A', { opts: { max: 1 } }); await A.D.init(); await A.D.setTtl(0);
  const mk = n => { const P = peer(hub, n); return P.D.init().then(() => P); };
  const B = await mk('B'), C = await mk('C');
  const p1 = A.D.pairByCode([hub.link('m1')], { confirm: yes }), q1 = B.D.pairByCode([hub.link('m1')], { confirm: yes });
  assert.equal(await p1.promise, 'saved'); await q1.promise;
  const p2 = A.D.pairByCode([hub.link('m2')], { confirm: yes }), q2 = C.D.pairByCode([hub.link('m2')], { confirm: yes });
  assert.equal(await p2.promise, 'full'); await q2.promise;
  A.clock.t += 400 * 864e5; await A.D.refresh(); assert.equal(A.D.list().length, 1);
  [A, B, C].forEach(x => x.D.stop());
});

test('after a normal code transfer, the same link is used to save the device (afterTransfer flow)', async () => {
  const { sender, receiver } = await import('../src/p2p.js');
  const hub = makeHub(), A = peer(hub, 'Laptop'), B = peer(hub, 'Phone'); await A.D.init(); await B.D.init();
  const room = 'yt-ABCD2345', LA = [hub.link('t:' + room), hub.link('n:' + room)], LB = [hub.link('t:' + room), hub.link('n:' + room)];
  const f = new Blob(['hello world']); f.name = 'hi.txt';
  const got = []; let S, R;
  const sent = new Promise(ok => { S = sender(LA, f, { onState() {}, onProgress() {}, onDone: ok, onFail: m => ok(m) }); });
  const recvd = new Promise(ok => { R = receiver(LB, { onOffer: (m, acc) => acc({ write: d => got.push(Buffer.from(d)), close() {}, abort() {} }), onProgress() {}, onDone: ok, onFail: m => ok(m) }); });
  assert.equal(await sent, true); await recvd; assert.equal(Buffer.concat(got).toString(), 'hello world');
  const ps = S.peer(), pr = R.peer(); assert.ok(ps && pr);
  const [x, y] = await Promise.all([A.D.pair(ps.l, ps.pid, { confirm: yes }), B.D.pair(pr.l, pr.pid, { confirm: yes })]);
  assert.deepEqual([x, y], ['saved', 'saved']);
  await until(() => A.D.list()[0].online && B.D.list()[0].online);
  // a second time: both already know each other, so nothing is asked
  const [x2, y2] = await Promise.all([A.D.pair(ps.l, ps.pid, { confirm: yes }), B.D.pair(pr.l, pr.pid, { confirm: yes })]);
  assert.deepEqual([x2, y2], ['exists', 'exists']);
  LA.concat(LB).forEach(l => l.leave()); A.D.stop(); B.D.stop();
});