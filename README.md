# Your Transfer (v0.2 — local build)

## Run (Windows, Node 24)
    npm install
    copy .env.example .env      (fill in your 4 storage keys)
    node set-cors.js            (once: lets the browser upload to Filebase / B2 S3)
    node set-b2-cors.js         (once: B2 native rule that includes the S3 operations)
    npm start                   -> http://127.0.0.1:3000
    npm test                    -> automated tests (no real storage calls)
    node cleanup.js             -> objects to delete by hand + items to review
    node report.js              -> usage and last-24-hours activity (see SECURITY-AND-COSTS.md)

## What it does
- Private links: B2 first (stop-limit 9 GB), then Filebase (4.5 GB); a failed upload silently tries the other provider; "try again after some time" when both are full.
  Expiry 15 min – 24 h, optional password, 60-second download links, real progress (% · MB so far · time left), Cancel button, waits up to 5 min for a lost connection and restarts the upload.
- Person to person (Trystero, frontend only): 8-character code (+ QR and link), found through public BitTorrent trackers and Nostr relays at the same time, WebRTC between the two browsers, one receiver, receiver accepts first, SHA-256 per 8 MB block, receiver confirmation. Works on a static host and locally. No file bytes touch any server.
- One file is sent as is; two or more files (or a folder with several files) are packed into one ZIP in the browser. Up to 2 GB in total, 5,000 files.
- Pages: expired-link page, link-not-found page, 404 page.

## Known limits
- Files over 16 MB upload in parts: after a connection drop (up to 5 min) the same page continues at the first missing part. Files up to 16 MB restart from 0. Reloading or closing the page needs a fresh upload.
- P2P has no resume. No TURN: on strict networks the direct connection can fail (buttons offer retry / private link).
- Chromium receivers stream straight to disk; other browsers buffer in memory (risky near 2 GB).
- QR camera scanning needs a browser with BarcodeDetector (Chrome / Edge). A QR for 127.0.0.1 only works on this computer; to test with a phone, set HOST=0.0.0.0 and use your PC's LAN address.
- Free tiers: Filebase 5 GB storage + 5 GB downloads/month; B2 10 GB, free downloads up to 3x stored. Set B2 Caps & Alerts to $0.
- QR library: qrcode-generator (MIT) vendored in public/qrcode.js.

## Cloudflare Worker (online, free)
worker/ holds the backend for Cloudflare Workers + D1 (see DEPLOY.md). The older Node server (server.js, local SQLite) still works for npm start.
Tests: npm test (29 tests incl. a check that the hand-written S3 signer matches the official AWS SDK).
