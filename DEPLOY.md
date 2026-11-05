# Publishing Your Transfer on Cloudflare (free, no card, no server of your own)

One Cloudflare Worker serves BOTH the web page and the private-link backend. Your B2 / Filebase keys live in Worker Secrets (encrypted, never sent to browsers).
Person-to-person (Trystero) runs in the browser. File bytes never pass through the Worker: the browser uploads/downloads directly to B2/Filebase with short-lived signed URLs
(upload links last up to 1 hour, download links 60 seconds; they contain the key ID but never the secret).

## One-time setup (in the project folder, PowerShell)
1.  Create a free Cloudflare account (email only). If it ever asks for a card, STOP and ask.
2.  npx wrangler login                                   (browser opens; approve)
3.  npx wrangler d1 create your-transfer-db              copy the printed database_id into wrangler.toml (replace PASTE-THE-ID...)
4.  npx wrangler d1 execute your-transfer-db --remote --file=worker/schema.sql
5.  Secrets (each command asks you to paste the value; nothing is saved on your computer):
        npx wrangler secret put B2_KEY_ID
        npx wrangler secret put B2_APP_KEY
        npx wrangler secret put FILEBASE_KEY
        npx wrangler secret put FILEBASE_SECRET
        npx wrangler secret put OWNER_PIN               (6+ random characters; needed to upload or start a transfer)
6.  npx wrangler deploy                                  prints https://your-transfer.YOURNAME.workers.dev
7.  Allow that address in both buckets (once). In your local .env add:
        CORS_ORIGINS=https://your-transfer.YOURNAME.workers.dev,http://127.0.0.1:3000
    then run  node set-cors.js  and  node set-b2-cors.js   (both must print OK)

## Test
Phone: open the address, enter the Owner PIN, upload a small file, open the link in a private tab. Then a file over 16 MB (resumable upload), a password link, and person-to-person.
Check the Cloudflare dashboard > Workers > your-transfer > Metrics: CPU time per request must stay under 10 ms, errors near zero.
If you see "Error 1102" (CPU limit), lower password hashing cost:  npx wrangler secret put PBKDF2_ITER  with 8000, and tell me.

## Free-plan limits to know (Cloudflare docs)
100,000 Worker requests per day (static files are free and unlimited), 10 ms CPU per request (waiting for B2/Filebase does not count),
D1: 5 GB, 5 million reads and 100,000 writes per day (queries stop until midnight UTC if exceeded). Hourly cleanup runs by cron.

## Later changes
Edit files, then  npx wrangler deploy  again. Rebuild P2P code with  npm run build:p2p  if you change src/. Run  npm test  before deploying.
Local trial of the Worker:  create a .dev.vars file (never commit it) with the same names as the secrets, then  npx wrangler d1 execute your-transfer-db --local --file=worker/schema.sql  and  npx wrangler dev --local
Private links can still be used on your laptop with  npm start  (separate local database).
