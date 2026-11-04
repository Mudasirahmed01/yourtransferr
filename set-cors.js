// One-time setup: lets your website (browser) upload straight to your two buckets. Run: node set-cors.js
// Uses the keys in .env. Add more allowed sites with CORS_ORIGINS in .env (comma separated) when you publish later.
import { S3Client, PutBucketCorsCommand, GetBucketCorsCommand } from '@aws-sdk/client-s3'; try { process.loadEnvFile('.env'); } catch {}
const E = process.env, origins = (E.CORS_ORIGINS || 'http://127.0.0.1:3000,http://localhost:3000').split(',').map(s => s.trim()).filter(Boolean);
const rules = { CORSRules: [{ AllowedOrigins: origins, AllowedMethods: ['PUT', 'GET', 'HEAD'], AllowedHeaders: ['*'], ExposeHeaders: ['ETag'], MaxAgeSeconds: 3600 }] };
const T = [
  ['Backblaze B2', 'https://s3.us-east-005.backblazeb2.com', 'us-east-005', E.B2_KEY_ID, E.B2_APP_KEY, 'your-transfer-primary'],
  ['Filebase', 'https://s3.filebase.io', E.FILEBASE_REGION || 'us-east-1', E.FILEBASE_KEY, E.FILEBASE_SECRET, 'your-transfer-secondary'],
];
for (const [name, endpoint, region, id, secret, Bucket] of T) {
  const c = new S3Client({ region, endpoint, requestChecksumCalculation: 'WHEN_REQUIRED', responseChecksumValidation: 'WHEN_REQUIRED', credentials: { accessKeyId: id || '', secretAccessKey: secret || '' } });
  try {
    await c.send(new PutBucketCorsCommand({ Bucket, CORSConfiguration: rules }));
    const g = await c.send(new GetBucketCorsCommand({ Bucket }));
    console.log(`OK  ${name}: allowed origins now = ${g.CORSRules?.[0]?.AllowedOrigins?.join(', ')}`);
  } catch (e) { console.log(`FAIL ${name}: ${e.name} - ${e.message}`); }
}
