# Publishing the person-to-person site (frontend only, no server, no card)

What gets published: the files in `public/` (index.html, 404.html, qrcode.js, vendor/p2p.js). The page notices there is no backend and shows
only "Person to person". The private-link mode (B2 + Filebase) keeps running on your own computer with `npm start`, exactly as before.

## Cloudflare Pages (or Netlify)
1. Your code is already on GitHub (the repository you pushed). Push the new version:  git add .  /  git commit -m "Trystero P2P"  /  git push
2. Cloudflare Pages: Workers & Pages > Create > Pages > Connect to Git > pick the repo.
   Framework preset: None.  Build command: (leave empty).  Build output directory: public.  Deploy.
   Netlify: Add new site > Import from Git > pick the repo. netlify.toml already sets the publish folder to `public`.
3. Open the address it gives you on two devices and try a small file, then a bigger one.
If either service asks for a card, stop and tell me.

## Changing the P2P code
Edit src/p2p.js or src/entry.js, then run  npm run build:p2p  (rebuilds public/vendor/p2p.js) and  npm test.

## Private links (local only)
npm start  ->  http://127.0.0.1:3000  (needs your .env with the B2 / Filebase keys; never put keys in a static site).
