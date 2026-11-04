# Security, cost safeguards and cleanup guide

## Security measures in place
- No accounts. Private links use 96-bit random ids; passwords are hashed with scrypt and compared in constant time.
- Download links are issued by the server only after expiry / password checks and last 60 seconds. Buckets must stay private (no public access).
- Rate limits: upload requests, download/password attempts (8 per 10 min per link and IP), pairing creation and joining.
- P2P: random 6-digit code, 10-minute join window, sender token required, one receiver, sessions isolated, site-origin check on every request and WebSocket. File bytes never touch the server. The code alone does not give the sender's rights.
- Wrong or missing links give generic messages. The server log and the `events` table never hold file names, share ids, passwords, pairing codes or keys.
- The server listens on 127.0.0.1 only unless you change HOST. There is no admin website; operator tools are local commands.
- Not covered: no antivirus (by design), no TURN relay, links are bearer links (anyone with the link and password can download until expiry), HTTP only until you add HTTPS when publishing.

## Cost safeguards
- Stop-limits: B2 9 GB, Filebase 4.5 GB (reservations + stored + expired-not-deleted + unknown objects found in the bucket).
- Monthly download budgets: B2 3 GB, Filebase 5 GB; downloads pause when reached. Usage warning at 80% (server console and `node report.js`).
- Keep B2 "Caps & Alerts" at $0. No paid service is used. Provider terms can change: re-check free tiers before publishing.

## Manual expiry cleanup (your routine)
1. `node cleanup.js` - lists objects under DELETE THESE and anything under REVIEW.
2. Delete those objects in the B2 / Filebase consoles (folder `t/`).
3. Within an hour the server checks the buckets and frees the space. Run `node report.js` to confirm usage dropped.
4. Anything under REVIEW means storage and database disagree; look at it before deleting.
