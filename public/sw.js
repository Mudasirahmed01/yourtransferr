\// Your Transfer service worker. It does exactly one thing: it receives files or text that are shared TO the installed app
// (Android: Share -> Your Transfer). Every other request goes straight to the network, untouched. Nothing is uploaded anywhere.
const SHARE = '/share-target', BOX = 'yt-share';
const go = path => Response.redirect(self.location.origin + path, 303);
self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', e => e.waitUntil(self.clients.claim()));
self.addEventListener('fetch', e => {
  const u = new URL(e.request.url);
  if (e.request.method === 'POST' && u.origin === self.location.origin && u.pathname === SHARE) e.respondWith(take(e.request));
});
async function take(req) { // park the shared items in a temporary cache, then open the app, which picks them up and clears it
  try {
    const fd = await req.formData(), files = [], strs = {};
    for (const [k, v] of fd.entries()) { if (typeof v === 'string') strs[k] = v; else files.push(v); } // any file field counts, whatever it is called
    const text = [strs.title, strs.text, strs.url].filter(x => typeof x === 'string' && x.trim()).join('\n');
    await caches.delete(BOX); const box = await caches.open(BOX);
    for (let i = 0; i < files.length; i++) {
      const f = files[i];
      await box.put('/__share/f' + i, new Response(f, { headers: { 'content-type': f.type || 'application/octet-stream', 'x-name': encodeURIComponent(f.name || 'file'), 'x-mod': String(f.lastModified || Date.now()) } }));
    }
    await box.put('/__share/meta', new Response(JSON.stringify({ files: files.length, text })));
    return go('/?share=1');
  } catch { return go('/?share=err'); }
}