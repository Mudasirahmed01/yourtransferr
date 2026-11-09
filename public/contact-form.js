// Adds the contact form to the Contact page. Posts to /api/contact (a Vercel function that sends the email through Resend).
(() => {
  const m = document.querySelector('main.card'); if (!m) return;
  const st = document.createElement('style');
  st.textContent = '#cf label{display:block;margin-top:14px;font-size:14px;color:var(--mut)}#cf input,#cf textarea{width:100%;margin-top:6px;padding:12px 14px;border:1px solid var(--line);border-radius:12px;font:inherit;background:rgba(18,15,17,.6);color:var(--iv)}#cf textarea{min-height:140px;resize:vertical}#cf input:focus-visible,#cf textarea:focus-visible,#cf button:focus-visible{outline:2px solid var(--st);outline-offset:2px}.cfh{position:absolute;left:-9999px;width:1px;height:1px;overflow:hidden}#cf button{margin-top:18px;width:100%;padding:13px 18px;border-radius:14px;border:1px solid rgba(250,249,246,.2);background:var(--bu);color:var(--iv);font:inherit;font-weight:600;cursor:pointer}#cf button:hover{background:var(--bu2)}#cf button:disabled{opacity:.6;cursor:default}#cfs{margin:14px 0 0;min-height:1.5em}#cfs.err{color:#F3A9BE}#cfs.ok{color:#7FD1AF}';
  document.head.appendChild(st);
  const w = document.createElement('div');
  w.innerHTML = '<h2>Send us a message</h2><form id="cf" novalidate><label for="cfn">Your name</label><input id="cfn" name="name" maxlength="100" autocomplete="name" required><label for="cfe">Your email</label><input id="cfe" name="email" type="email" maxlength="200" autocomplete="email" required><label for="cfm">Message</label><textarea id="cfm" name="message" maxlength="4000" required></textarea><div class="cfh" aria-hidden="true"><label>Leave this empty<input name="company" tabindex="-1" autocomplete="off"></label></div><button type="submit" id="cfb">Send message</button><p id="cfs" role="status" aria-live="polite"></p></form>';
  m.appendChild(w);
  const SORRY = 'We’re very sorry, your message could not be sent. Please try again in a few minutes, or email us directly at support@yourtransfer.online and we will gladly help.', f = document.getElementById('cf'), s = document.getElementById('cfs'), b = document.getElementById('cfb'), say = (t, c) => { s.textContent = t; s.className = c || ''; };
  f.addEventListener('submit', async e => {
    e.preventDefault();
    const d = Object.fromEntries(new FormData(f));
    if (!d.name.trim() || !/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(d.email.trim()) || d.message.trim().length < 10) return say('Please fill in your name, a valid email and a message of at least 10 characters.', 'err');
    b.disabled = true; say('Sending…');
    try {
      const r = await fetch('/api/contact', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(d) }), j = await r.json().catch(() => ({}));
      if (r.ok && j.ok) { f.reset(); say('Thank you. Your message was sent and we will reply by email.', 'ok'); }
      else say(r.status < 500 && j.error ? j.error : SORRY, 'err');
    } catch { say('We’re very sorry, your message could not be sent. Please check your internet connection and try again, or email us directly at support@yourtransfer.online and we will gladly help.', 'err'); }
    b.disabled = false;
  });
})();