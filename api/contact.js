// Vercel serverless function: contact form -> Resend. Secrets come from Vercel Environment Variables, never from this code.
const hits = new Map(); // per-instance, best-effort rate limit: 5 messages per hour per visitor
const clean = (s, n) => String(s ?? '').replace(/[\r\n\t]+/g, ' ').trim().slice(0, n);
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
const originOk = o => !o || /^https?:\/\/(localhost(:\d+)?|(www\.)?yourtransfer\.online)$/.test(o);
const fail = (res, code, error) => res.status(code).json({ ok: false, error });

export default async function handler(req, res) {
  if (req.method !== 'POST') { res.setHeader('Allow', 'POST'); return fail(res, 405, 'Method not allowed.'); }
  if (!originOk(req.headers.origin)) return fail(res, 403, 'Not allowed.');
  let b = req.body; try { if (typeof b === 'string') b = JSON.parse(b); } catch { b = null; }
  if (!b || typeof b !== 'object') return fail(res, 400, 'Invalid request.');
  if (b.company) return res.status(200).json({ ok: true }); // honeypot: bots fill the hidden field, people never see it
  const name = clean(b.name, 100), email = clean(b.email, 200), message = String(b.message ?? '').replace(/\r\n/g, '\n').trim().slice(0, 4000);
  if (!name || !EMAIL.test(email) || message.length < 10) return fail(res, 400, 'Please fill in your name, a valid email and a message of at least 10 characters.');
  const ip = String(req.headers['x-forwarded-for'] || '').split(',')[0].trim() || 'unknown', now = Date.now();
  if (hits.size > 1000) hits.clear();
  const recent = (hits.get(ip) || []).filter(t => now - t < 36e5);
  if (recent.length >= 5) return fail(res, 429, 'Too many messages. Please try again later.');
  recent.push(now); hits.set(ip, recent);
  const { RESEND_API_KEY, CONTACT_TO, CONTACT_FROM } = process.env;
  if (!RESEND_API_KEY || !CONTACT_TO || !CONTACT_FROM) return fail(res, 500, 'The contact form is not set up yet.');
  try {
    const r = await fetch('https://api.resend.com/emails', { method: 'POST', headers: { Authorization: 'Bearer ' + RESEND_API_KEY, 'Content-Type': 'application/json' },
      body: JSON.stringify({ from: CONTACT_FROM, to: [CONTACT_TO], reply_to: email, subject: 'Contact form: ' + name, text: `Name: ${name}\nEmail: ${email}\n\n${message}` }) });
    if (!r.ok) { console.error('Resend rejected the email:', r.status, typeof r.text === 'function' ? await r.text().catch(() => '') : ''); return fail(res, 502, 'We could not send your message. Please try again later.'); }
    return res.status(200).json({ ok: true });
  } catch (e) { console.error('Could not reach Resend:', e && e.message); return fail(res, 502, 'We could not send your message. Please try again later.'); }
}