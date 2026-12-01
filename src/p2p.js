// Browser-to-browser file transfer protocol. Transport-agnostic (tested in Node with a mock); Trystero only provides the connection.
const AL = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789', BLOCK = 8 << 20; // 8 MiB blocks, each verified with SHA-256
export const newCode = () => [...crypto.getRandomValues(new Uint8Array(8))].map(x => AL[x % 32]).join(''); // 40 bits; 32 divides 256 so no bias
export const normCode = s => String(s || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
export const validCode = c => c.length === 8 && [...c].every(ch => AL.includes(ch));
export const fmtCode = c => c.slice(0, 4) + '-' + c.slice(4);
const hex = b => [...new Uint8Array(b)].map(x => x.toString(16).padStart(2, '0')).join('');
const sha = async d => hex(await crypto.subtle.digest('SHA-256', d));

// Adapts a Trystero room (v0.26 API) to the small "link" interface used below.
export function linkFromRoom(name, room) {
  const ctl = room.makeAction('ctl'), blk = room.makeAction('blk');
  return { name, ctl: (m, pid) => ctl.send(m, { target: pid }), onCtl: fn => { ctl.onMessage = (d, { peerId }) => fn(d, peerId); },
    blk: (buf, pid, metadata, prog) => blk.send(buf, { target: pid, metadata, onProgress: prog ? p => prog(p) : undefined }),
    onBlk: fn => { blk.onMessage = (d, { peerId, metadata }) => fn(d, peerId, metadata); },
    onJoin: fn => { room.onPeerJoin = fn; }, onLeave: fn => { room.onPeerLeave = fn; }, leave: () => room.leave() };
}

export function sender(links, file, h) { // h: onState, onProgress(done,total), onDone(ok), onFail(msg)
  let chosen = null, over = false;
  const fail = m => { if (!over) { over = true; h.onFail(m); } };
  const stop = () => { over = true; links.forEach(l => l.leave()); };
  for (const l of links) {
    l.onCtl(async (m, pid) => {
      if (over) return;
      if (m.t === 'hello') { if (chosen) return l.ctl({ t: 'busy' }, pid); chosen = { l, pid }; links.filter(x => x !== l).forEach(x => x.leave()); h.onState('offered'); return l.ctl({ t: 'm', name: file.name, size: file.size, txt: file.txt ? 1 : 0 }, pid); }
      if (!chosen || chosen.l !== l || chosen.pid !== pid) return;
      if (m.t === 'rej') return fail('The receiver declined.');
      if (m.t === 'done') { over = true; return h.onDone(!!m.ok); }
      if (m.t === 'acc') { try { h.onState('sending'); await sendBlocks(chosen, file, h, () => over); if (!over) { l.ctl({ t: 'end', size: file.size }, pid); h.onState('verifying'); } } catch (e) { fail(e.message || 'Transfer failed.'); } }
    });
    l.onLeave(pid => { if (chosen && chosen.l === l && chosen.pid === pid && !over) fail('The other device disconnected before the transfer finished.'); });
  }
  return { stop, peer: () => chosen }; // peer(): the connected { l, pid } once a device has joined (used to offer saving the device)
}
async function sendBlocks({ l, pid }, file, h, isOver) {
  let off = 0, i = 0;
  while (off < file.size) {
    if (isOver()) throw new Error('Cancelled.');
    const buf = await file.slice(off, off + BLOCK).arrayBuffer(), hs = await sha(buf), base = off;
    await l.blk(buf, pid, { i, h: hs }, p => h.onProgress(base + buf.byteLength * p, file.size)); // resolves once the block is sent (backpressure inside the transport)
    off += buf.byteLength; i++; h.onProgress(off, file.size);
  }
}

export function receiver(links, h) { // h: onOffer(meta, accept(sink|null)), onProgress, onDone(meta), onFail(msg)
  let chosen = null, meta = null, sink = null, got = 0, over = false, vq = Promise.resolve();
  const say = m => chosen && chosen.l.ctl(m, chosen.pid);
  const fail = m => { if (over) return; over = true; try { sink && sink.abort && sink.abort(); } catch {} h.onFail(m); };
  const stop = () => { over = true; links.forEach(l => l.leave()); };
  for (const l of links) {
    l.onJoin(pid => { if (!chosen && !over) l.ctl({ t: 'hello' }, pid); });
    l.onBlk((data, pid, md) => {
      if (over || !chosen || chosen.l !== l || chosen.pid !== pid || !sink) return;
      got += data.byteLength; h.onProgress(got, meta.size);
      vq = vq.then(async () => { if (over) return;
        if ((await sha(data)) !== (md && md.h)) { say({ t: 'done', ok: false }); return fail('Integrity check failed. Please try again.'); }
        await sink.write(data); });
    });
    l.onCtl(async (m, pid) => {
      if (over) return;
      if (m.t === 'busy' && !chosen) return fail('This sender is already connected to another device.');
      if (m.t === 'm' && !chosen) { chosen = { l, pid }; links.filter(x => x !== l).forEach(x => x.leave()); meta = { name: String(m.name), size: +m.size, txt: !!m.txt };
        return h.onOffer(meta, s => { if (!s) { say({ t: 'rej' }); over = true; return; } sink = s; say({ t: 'acc' }); }); }
      if (!chosen || chosen.l !== l || chosen.pid !== pid) return;
      if (m.t === 'end') vq = vq.then(async () => { if (over) return;
        if (got !== meta.size || m.size !== meta.size) { say({ t: 'done', ok: false }); return fail('Some data was missing.'); }
        await sink.close(); over = true; say({ t: 'done', ok: true }); h.onDone(meta); });
    });
    l.onLeave(pid => { if (chosen && chosen.l === l && chosen.pid === pid && !over) fail('The other device disconnected before the transfer finished.'); });
  }
  return { stop, peer: () => chosen };
}
// Where received bytes go: straight to disk where the browser allows it (Chromium), otherwise memory.
export const memorySink = name => { const parts = []; return { write: d => { parts.push(d); }, close: () => { const a = document.createElement('a'); a.href = URL.createObjectURL(new Blob(parts)); a.download = name; a.click(); }, abort: () => { parts.length = 0; } }; };
export const fileSink = async name => { const w = await (await showSaveFilePicker({ suggestedName: name })).createWritable(); return { write: d => w.write(d), close: () => w.close(), abort: () => w.abort().catch(() => {}) }; };