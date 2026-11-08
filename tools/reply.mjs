// Send a reply to a customer through Resend. Run on your OWN computer (it is not part of the website):
//   $env:RESEND_API_KEY="re_..."        (PowerShell; only for this window, never saved or committed)
//   node tools/reply.mjs customer@example.com "Re: Your question" "Hello, thanks for writing..."
//   node tools/reply.mjs customer@example.com "Re: Your question" --file reply.txt
// Sent from the send domain; the customer's answer comes back to the support inbox you see in the Resend dashboard.
import fs from 'node:fs'; import { pathToFileURL } from 'node:url';
export const buildEmail = ({ to, subject, text }, env = process.env) => ({
  from: env.REPLY_FROM || 'Your Transfer Support <support@send.yourtransfer.online>', to: [to],
  reply_to: env.REPLY_TO || 'support@support.yourtransfer.online', subject: String(subject).replace(/[\r\n]+/g, ' ').trim(), text });
async function main(argv, env = process.env) {
  const [to, subject, ...rest] = argv, fi = rest.indexOf('--file');
  const text = fi !== -1 ? fs.readFileSync(rest[fi + 1], 'utf8') : rest.join(' ');
  const die = m => { console.error(m); process.exit(1); };
  if (!to || !subject || !String(text).trim()) die('Usage: node tools/reply.mjs <to> "<subject>" "<message>"   or   ... --file reply.txt');
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(to)) die('That does not look like an email address: ' + to);
  if (!env.RESEND_API_KEY) die('Set the key first (PowerShell):  $env:RESEND_API_KEY="re_..."');
  const r = await fetch('https://api.resend.com/emails', { method: 'POST', headers: { Authorization: 'Bearer ' + env.RESEND_API_KEY, 'Content-Type': 'application/json' }, body: JSON.stringify(buildEmail({ to, subject, text }, env)) });
  const j = await r.json().catch(() => ({})); if (!r.ok) die('Failed: ' + (j.message || r.status)); console.log('Sent. id:', j.id);
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main(process.argv.slice(2));
