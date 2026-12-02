// Saved devices: pairing, presence and device-to-device transfers.
// Transport-agnostic like p2p.js (links come from linkFromRoom, or a mock in tests). Everything is stored only in the
// user's own browser (IndexedDB). Nothing here talks to a server of ours.
import { sender, receiver } from './p2p.js';

const enc = new TextEncoder();
const hex = b => [...new Uint8Array(b)].map(x => x.toString(16).padStart(2, '0')).join('');
const unhex = h => Uint8Array.from(h.match(/../g), x => parseInt(x, 16));
const rnd = n => hex(crypto.getRandomValues(new Uint8Array(n)));
const sha = async s => hex(await crypto.subtle.digest('SHA-256', enc.encode(s)));
const hmac = async (key, msg) => hex(await crypto.subtle.sign('HMAC', await crypto.subtle.importKey('raw', enc.encode(key), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']), enc.encode(msg)));
const ID = /^[0-9a-f]{32}$/, SIG = /^[0-9a-f]{128}$/, SID = /^[0-9a-f]{16}$/;
const clean = (s, d = 'Device') => String(s ?? '').replace(/[\u0000-\u001f<>]/g, '').trim().slice(0, 40) || d;
const ALG = { name: 'ECDSA', namedCurve: 'P-256' }, SIGN = { name: 'ECDSA', hash: 'SHA-256' };
export const dayOf = t => Math.floor(t / 864e5);
// The private meeting room of a saved device. It is derived from the shared secret and changes every UTC day, so the public
// introduction services cannot link two devices across days (and cannot read the secret).
export const roomName = async (secret, day) => 'yd-' + (await hmac(secret, 'yt-room|' + day)).slice(0, 32);

// ---- storage ----
export function idbStore(dbName = 'yt-devices') {
  let db;
  const open = () => new Promise((ok, no) => { const r = indexedDB.open(dbName, 1); r.onupgradeneeded = () => r.result.createObjectStore('kv'); r.onsuccess = () => ok(r.result); r.onerror = () => no(r.error); });
  const tx = async (mode, f) => { db ||= await open(); return new Promise((ok, no) => { const t = db.transaction('kv', mode), q = f(t.objectStore('kv')); t.oncomplete = () => ok(q.result); t.onerror = t.onabort = () => no(t.error); }); };
  return { get: k => tx('readonly', s => s.get(k)), set: (k, v) => tx('readwrite', s => s.put(v, k)), del: k => tx('readwrite', s => s.delete(k)) };
}
export const memStore = () => { const m = new Map(); return { get: async k => m.get(k), set: async (k, v) => { m.set(k, v); }, del: async k => { m.delete(k); } }; };

// ---- keys ----
const pubKey = jwk => crypto.subtle.importKey('jwk', { kty: 'EC', crv: 'P-256', x: jwk.x, y: jwk.y }, ALG, false, ['verify']);
async function checkPub(p) { // returns a sanitised public key, or null if it is not a valid P-256 key
  try { if (!p || p.kty !== 'EC' || p.crv !== 'P-256' || typeof p.x !== 'string' || typeof p.y !== 'string' || p.x.length > 64 || p.y.length > 64) return null; await pubKey(p); return { kty: 'EC', crv: 'P-256', x: p.x, y: p.y }; } catch { return null; }
}
async function verifyPeer(pub, sig, msg) { try { return typeof sig === 'string' && SIG.test(sig) && await crypto.subtle.verify(SIGN, await pubKey(pub), unhex(sig), enc.encode(msg)); } catch { return false; } }

export function createDevices({ store, open, name = 'This device', max = 10, now = Date.now, on = () => {}, onIncoming = null, tickMs = 30000 }) {
  const devs = new Map(); // id -> { rec, sets, peers, routes, session, gone }
  let me = null, cfg = { ttl: 7, name: '' }, seq = 0, timer = null, stopped = false;
  const emit = () => { try { on('change'); } catch {} };
  const myName = () => clean(cfg.name || name, 'This device');
  const say = (L, m, pid) => { try { return Promise.resolve(L.ctl(m, pid)).catch(() => {}); } catch { return Promise.resolve(); } };
  const sign = async msg => hex(await crypto.subtle.sign(SIGN, me.priv, enc.encode(msg)));
  const save = rec => store.set('dev:' + rec.id, rec), saveIds = () => store.set('ids', [...devs.keys()]);
  const touch = d => { d.rec.last = now(); save(d.rec); };

  // ---- one meeting room (per saved device, per day), two transports ----
  function join(d, day) {
    const s = { day, links: [], left: false }; d.sets.push(s);
    roomName(d.rec.secret, day).then(room => {
      if (d.gone || s.left || stopped) return;
      s.links = open(d.rec.secret, room);
      for (const L of s.links) {
        L.k = ++seq;
        L.onCtl((m, pid) => onCtl(d, L, m, pid));
        L.onBlk((x, pid, md) => onBlk(d, L, x, pid, md));
        L.onJoin(pid => peerState(d, L, pid));
        L.onLeave(pid => onLeave(d, L, pid));
      }
    }).catch(() => {});
  }
  function leaveSet(d, s) {
    s.left = true; const links = s.links || [];
    for (const l of links) { try { l.leave(); } catch {} }
    for (const [k, st] of [...d.peers]) if (links.includes(st.L)) { clearTimeout(st.t); d.peers.delete(k); }
    const had = d.routes.length; d.routes = d.routes.filter(r => !links.includes(r.L));
    if (had && !d.routes.length) touch(d);
  }
  function trim(d) { // keep only today's room, unless a transfer is running
    if (d.session) return; const day = dayOf(now());
    for (const s of d.sets.filter(s => s.day !== day)) leaveSet(d, s);
    d.sets = d.sets.filter(s => s.day === day);
  }
  function drop(d) { d.gone = true; devs.delete(d.rec.id); endSession(d, false); d.sets.forEach(s => leaveSet(d, s)); }
  function attach(rec) { const d = { rec, sets: [], peers: new Map(), routes: [], session: null, gone: false }; devs.set(rec.id, d); return d; }

  // ---- handshake: both sides prove they own the key that was saved at pairing time ----
  const pkey = (L, pid) => L.k + '|' + pid;
  function peerState(d, L, pid) {
    const k = pkey(L, pid); let s = d.peers.get(k);
    if (!s) { s = { L, n: rnd(16), ok: false, name: null, tries: 0, t: null }; d.peers.set(k, s); greet(d, L, pid, s); }
    return s;
  }
  function greet(d, L, pid, s) {
    say(L, { x: 'hi', id: me.id, n: s.n, name: myName() }, pid);
    if (s.tries++ < 2) s.t = setTimeout(() => { if (!s.ok && d.peers.get(pkey(L, pid)) === s) greet(d, L, pid, s); }, 4000);
  }
  async function onCtl(d, L, m, pid) {
    if (d.gone || !m || typeof m !== 'object') return;
    const s = peerState(d, L, pid);
    if (m.x === 'hi') {
      if (m.id !== d.rec.id || typeof m.n !== 'string' || !ID.test(m.n)) return;
      s.name = clean(m.name, d.rec.name);
      say(L, { x: 'proof', s: await sign('yt-auth|' + m.n + '|' + me.id + '|' + d.rec.id) }, pid);
      return;
    }
    if (m.x === 'proof') {
      if (s.ok || !(await verifyPeer(d.rec.pub, m.s, 'yt-auth|' + s.n + '|' + d.rec.id + '|' + me.id))) return;
      if (d.gone || s.ok || d.peers.get(pkey(L, pid)) !== s) return; // it may have left while we were verifying
      s.ok = true; clearTimeout(s.t); d.routes.push({ L, pid });
      if (s.name && !d.rec.custom) d.rec.name = s.name;
      d.rec.last = now(); await save(d.rec); emit();
      return;
    }
    if (!s.ok) return; // nothing below is accepted from a device that has not proven who it is
    if (m.x === 'bye') { const nm = d.rec.name; await forget(d.rec.id, false); try { on('removed', nm); } catch {} return; }
    if (m.x === 'push') {
      if (typeof m.sid !== 'string' || !SID.test(m.sid)) return;
      if (d.session || !onIncoming) return say(L, { x: 'nopush', sid: m.sid }, pid);
      const v = virtual(d, m.sid); d.session = v;
      const h = onIncoming(d.rec);
      const R = receiver([v], {
        onOffer: (meta, accept) => h.onOffer(meta, st => { accept(st); if (!st) { v.done = true; endSession(d, false); } }, () => R.stop()),
        onProgress: (a, b) => h.onProgress(a, b),
        onDone: meta => { v.done = true; endSession(d, false); touch(d); h.onDone(meta); },
        onFail: msg => { endSession(d, true); h.onFail(msg); }
      });
      v.R = R; v.h.join && v.h.join(d.rec.id);
      return;
    }
    const v = d.session;
    if (!v || m.sid !== v.sid) return;
    if (m.x === 'nopush') return v.onNo && v.onNo();
    if (m.x === 'abort') { v.done = true; v.h.leave && v.h.leave(d.rec.id); endSession(d, false); return; }
    if (m.x === 'tx') return v.h.ctl && v.h.ctl(m, d.rec.id);
  }
  function onBlk(d, L, data, pid, md) {
    const s = d.peers.get(pkey(L, pid)), v = d.session;
    if (!s || !s.ok || !v || !md || md.sid !== v.sid) return;
    v.h.blk && v.h.blk(data, d.rec.id, md);
  }
  function onLeave(d, L, pid) {
    const k = pkey(L, pid), s = d.peers.get(k); if (s) clearTimeout(s.t); d.peers.delete(k);
    const n = d.routes.length; d.routes = d.routes.filter(r => !(r.L === L && r.pid === pid));
    if (d.routes.length < n) {
      if (!d.routes.length) { touch(d); if (d.session && d.session.h.leave) d.session.h.leave(d.rec.id); }
      emit();
    }
  }

  // ---- a transfer session between two saved devices: the normal p2p sender/receiver protocol, over a "virtual link" ----
  function virtual(d, sid) {
    const v = { sid, h: {}, done: false, ended: false, name: 'device' };
    v.ctl = m => { const r = d.routes[0]; return r ? Promise.resolve(r.L.ctl({ ...m, x: 'tx', sid }, r.pid)).catch(() => {}) : Promise.resolve(); };
    v.blk = (buf, p, md, prog) => { const r = d.routes[0]; return r ? r.L.blk(buf, r.pid, { ...md, sid }, prog) : Promise.reject(new Error('The other device went offline.')); };
    v.onCtl = f => { v.h.ctl = f; }; v.onBlk = f => { v.h.blk = f; }; v.onJoin = f => { v.h.join = f; }; v.onLeave = f => { v.h.leave = f; };
    v.leave = () => endSession(d, true);
    return v;
  }
  function endSession(d, notify) {
    const v = d.session; if (!v || v.ended) return;
    v.ended = true; d.session = null;
    if (notify && !v.done) { const r = d.routes[0]; r && say(r.L, { x: 'abort', sid: v.sid }, r.pid); }
    trim(d); emit();
  }
  function send(id, file, h) {
    const d = devs.get(id), none = { stop() {} };
    if (!d || !d.routes.length) { h.onFail('That device is offline.'); return none; }
    if (d.session) { h.onFail('A transfer with this device is already in progress.'); return none; }
    const sid = rnd(8), v = virtual(d, sid); d.session = v; emit();
    let t;
    const S = sender([v], file, {
      onState: s => { if (s === 'offered') clearTimeout(t); h.onState && h.onState(s); },
      onProgress: (a, b) => h.onProgress(a, b),
      onDone: ok => { clearTimeout(t); v.done = true; endSession(d, false); touch(d); h.onDone(ok); },
      onFail: msg => { clearTimeout(t); endSession(d, true); h.onFail(msg); }
    });
    v.onNo = () => { clearTimeout(t); S.stop(); h.onFail('That device is busy with another transfer. Try again in a moment.'); };
    t = setTimeout(() => { if (!v.ended) { S.stop(); h.onFail('That device did not respond. Make sure its page is open.'); } }, 20000);
    const r = d.routes[0]; say(r.L, { x: 'push', sid }, r.pid);
    return { stop: S.stop };
  }

  // ---- pairing: runs over already open, encrypted links (right after a transfer, or in a code-only "add device" room) ----
  // The two devices may see each other over two transports (BitTorrent and Nostr) and may notice them in a different order.
  // So every message is sent on all open connections to that one peer and accepted from any of them.
  function pairing({ confirm, wait = 6000, hold = 120000 }) {
    let theirs = null, mine = false, myR = null, theirR = null, fin = false, finalizing = false, started = false, t1, t2, rep, resolveFn;
    const conns = [], hooked = new Set(), trusted = new Set(), promise = new Promise(r => { resolveFn = r; });
    const done = v => {
      if (fin) return; fin = true; clearTimeout(t1); clearTimeout(t2); clearInterval(rep); resolveFn(v);
      if (v === 'exists' || v === 'full' || v === 'declined') { // the other page may only start listening a moment later: keep telling it "no" for a few seconds
        let n = 0; const tail = setInterval(() => { if (++n > 4) return clearInterval(tail); bcast({ x: 'pn' }); }, 1500); if (tail.unref) tail.unref();
      }
    };
    const bcast = m => conns.forEach(c => say(c.l, m, c.pid));
    const intro = () => bcast({ x: 'pq', id: me.id, name: myName(), pub: me.pub });
    const finalize = async () => {
      if (fin || finalizing || !mine || !theirR || !theirs) return; finalizing = true;
      const [a, b] = me.id < theirs.id ? [myR, theirR] : [theirR, myR];
      const secret = await sha('yt-secret|' + a + '|' + b), old = devs.get(theirs.id);
      if (old) drop(old);
      const rec = { id: theirs.id, name: theirs.name, pub: theirs.pub, secret, created: now(), last: now(), custom: false };
      await save(rec); attach(rec); await saveIds(); join(devs.get(rec.id), dayOf(now())); emit();
      done('saved');
    };
    const onMsg = async (c, m) => {
      if (fin || !m || typeof m !== 'object') return;
      if (m.x === 'pq') {
        const pub = await checkPub(m.pub);
        if (fin || !pub || typeof m.id !== 'string' || !ID.test(m.id) || m.id === me.id) return;
        if (theirs) { if (theirs.id === m.id && theirs.pub.x === pub.x && theirs.pub.y === pub.y) trusted.add(c); return; }
        theirs = { id: m.id, name: clean(m.name, 'Device'), pub }; trusted.add(c);
        if (devs.has(theirs.id)) { bcast({ x: 'pn' }); return done('exists'); }
        if (devs.size >= max) { bcast({ x: 'pn' }); return done('full'); }
        Promise.resolve(confirm({ name: theirs.name })).then(ok => { // not awaited here, so a "no" from the other side is still noticed meanwhile
          if (fin) return;
          if (!ok) { bcast({ x: 'pn' }); return done('declined'); }
          myR = rnd(16); mine = true; bcast({ x: 'pk', r: myR }); finalize();
        }, () => done('declined'));
        return;
      }
      if (!theirs || !trusted.has(c)) return;
      if (m.x === 'pk' && typeof m.r === 'string' && ID.test(m.r)) { theirR = m.r; return finalize(); }
      if (m.x === 'pn') done('declined');
    };
    return {
      promise, end: done,
      attach(l, pid) {
        if (fin) return;
        const c = { l, pid, q: Promise.resolve() }; conns.push(c);
        if (!hooked.has(l)) { hooked.add(l); l.onCtl((m, p) => { const k = conns.find(x => x.l === l && x.pid === p); if (k) k.q = k.q.then(() => onMsg(k, m)).catch(() => {}); }); } // one handler per link, owned by this pairing
        if (!started) {
          started = true;
          t1 = setTimeout(() => { if (!theirs) done('unsupported'); }, wait); // the other page does not offer saving devices
          t2 = setTimeout(() => done('timeout'), hold);
          rep = setInterval(() => { if (!theirs) intro(); }, 1500); // re-send until the other side is listening
        }
        say(l, { x: 'pq', id: me.id, name: myName(), pub: me.pub }, pid);
      }
    };
  }
  function pair(l, pid, opts) { const P = pairing(opts); P.attach(l, pid); return P.promise; }
  function pairByCode(links, opts = {}) { // both devices open the same short-lived code room
    let off = false; const P = pairing({ wait: 20000, ...opts });
    const leaveAll = () => links.forEach(l => { try { l.leave(); } catch {} });
    for (const l of links) l.onJoin(pid => { if (!off) P.attach(l, pid); });
    return { promise: P.promise.then(r => { leaveAll(); return r; }), stop: () => { off = true; P.end('stopped'); leaveAll(); } };
  }

  // ---- housekeeping ----
  async function forget(id, tell = true) {
    const d = devs.get(id); if (!d) return;
    if (tell && d.routes.length) await say(d.routes[0].L, { x: 'bye' }, d.routes[0].pid); // the other device forgets us too
    drop(d); await store.del('dev:' + id); await saveIds(); emit();
  }
  async function expire() { // forget devices that have not been in contact for `ttl` days (offline ones only)
    if (!cfg.ttl) return [];
    const out = [], cut = now() - cfg.ttl * 864e5;
    for (const d of [...devs.values()]) if (!d.routes.length && (d.rec.last || 0) < cut) { out.push(d.rec.name); await forget(d.rec.id, false); }
    return out;
  }
  async function tick() {
    if (stopped) return; const day = dayOf(now());
    for (const d of devs.values()) { if (!d.sets.some(s => s.day === day)) join(d, day); trim(d); if (d.routes.length) touch(d); }
    const gone = await expire(); if (gone.length) { try { on('expired', gone); } catch {} }
    emit();
  }
  async function init() {
    me = await store.get('me');
    if (!me) {
      const kp = await crypto.subtle.generateKey(ALG, false, ['sign', 'verify']), j = await crypto.subtle.exportKey('jwk', kp.publicKey);
      me = { id: rnd(16), priv: kp.privateKey, pub: { kty: j.kty, crv: j.crv, x: j.x, y: j.y } }; await store.set('me', me);
    }
    cfg = { ...cfg, ...((await store.get('cfg')) || {}) };
    for (const id of (await store.get('ids')) || []) { const rec = await store.get('dev:' + id); if (rec && ID.test(rec.id) && rec.secret && rec.pub) attach(rec); }
    const gone = await expire(); if (gone.length) { try { on('expired', gone); } catch {} }
    for (const d of devs.values()) join(d, dayOf(now()));
    timer = setInterval(tick, tickMs); emit();
  }
  const saveCfg = () => store.set('cfg', cfg);
  return {
    init, refresh: tick, pair, pairByCode, send, forget,
    list: () => [...devs.values()].map(d => ({ id: d.rec.id, name: d.rec.name, online: d.routes.length > 0, busy: !!d.session, last: d.rec.last, created: d.rec.created })).sort((a, b) => (b.online - a.online) || (b.last - a.last)),
    me: () => ({ id: me.id, name: myName() }),
    ttl: () => cfg.ttl,
    setMyName: async n => { cfg.name = clean(n, ''); await saveCfg(); emit(); },
    rename: async (id, n) => { const d = devs.get(id); if (!d) return; d.rec.name = clean(n, d.rec.name); d.rec.custom = true; await save(d.rec); emit(); },
    setTtl: async days => { cfg.ttl = [0, 7, 30].includes(+days) ? +days : 7; await saveCfg(); await expire(); emit(); },
    forgetAll: async () => { for (const id of [...devs.keys()]) await forget(id); },
    stop: () => { stopped = true; clearInterval(timer); devs.forEach(d => d.sets.forEach(s => leaveSet(d, s))); }
  };
}