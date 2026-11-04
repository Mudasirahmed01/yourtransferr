// Sets the B2 bucket's CORS rule through B2's own (native) API, so browser uploads via the S3 API are allowed. Run: node set-b2-cors.js
// Needs a key with listBuckets + writeBuckets. Either put it in .env as B2_ADMIN_KEY_ID / B2_ADMIN_APP_KEY (delete after use), or it falls back to B2_KEY_ID / B2_APP_KEY.
try { process.loadEnvFile('.env'); } catch {}
const E = process.env, id = E.B2_ADMIN_KEY_ID || E.B2_KEY_ID, key = E.B2_ADMIN_APP_KEY || E.B2_APP_KEY, BUCKET = 'your-transfer-primary';
const origins = (E.CORS_ORIGINS || 'http://127.0.0.1:3000,http://localhost:3000').split(',').map(s => s.trim()).filter(Boolean);
const call = async (url, opt) => { const r = await fetch(url, opt), j = await r.json().catch(() => ({})); if (!r.ok) throw new Error(`${j.code || r.status}: ${j.message || r.statusText}`); return j; };
try {
  const a = await call('https://api.backblazeb2.com/b2api/v4/b2_authorize_account', { headers: { Authorization: 'Basic ' + Buffer.from(`${id}:${key}`).toString('base64') } });
  const api = a.apiInfo?.storageApi?.apiUrl || a.apiUrl, H = { Authorization: a.authorizationToken, 'content-type': 'application/json' };
  const list = await call(`${api}/b2api/v4/b2_list_buckets`, { method: 'POST', headers: H, body: JSON.stringify({ accountId: a.accountId, bucketName: BUCKET }) });
  const b = list.buckets?.[0]; if (!b) throw new Error(`bucket ${BUCKET} not found for this key`);
  const u = await call(`${api}/b2api/v4/b2_update_bucket`, { method: 'POST', headers: H, body: JSON.stringify({ accountId: a.accountId, bucketId: b.bucketId, corsRules: [
    { corsRuleName: 'yourTransferBrowserUploads', allowedOrigins: origins, allowedHeaders: ['*'], allowedOperations: ['s3_put', 's3_get', 's3_head'], exposeHeaders: ['ETag'], maxAgeSeconds: 3600 }] }) });
  console.log('OK  Backblaze B2: CORS rule set. Allowed origins =', u.corsRules?.[0]?.allowedOrigins?.join(', '), '| operations =', u.corsRules?.[0]?.allowedOperations?.join(', '));
} catch (e) { console.log('FAIL Backblaze B2:', e.message); }
