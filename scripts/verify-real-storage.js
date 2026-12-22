const crypto = require('node:crypto');
const { S3PrivateStorageAdapter } = require('../src/storage/s3-private-adapter');

async function verifyRealStorage({ env = process.env } = {}) {
  if (env.REAL_STORAGE_AUTHORIZED !== '1') {
    throw new Error('Real private-storage verification requires REAL_STORAGE_AUTHORIZED=1');
  }
  const endpoint = env.TEST_PRIVATE_OBJECT_STORAGE_ENDPOINT;
  const bucket = env.TEST_PRIVATE_OBJECT_STORAGE_BUCKET;
  const accessKeyId = env.TEST_PRIVATE_OBJECT_STORAGE_ACCESS_KEY_ID;
  const secretAccessKey = env.TEST_PRIVATE_OBJECT_STORAGE_SECRET_ACCESS_KEY;
  if (!endpoint || !bucket || !accessKeyId || !secretAccessKey) {
    throw new Error('Real private-storage verification requires isolated test endpoint, bucket and credentials');
  }
  const adapter = new S3PrivateStorageAdapter({
    endpoint,
    bucket,
    region: env.TEST_PRIVATE_OBJECT_STORAGE_REGION || 'auto',
    accessKeyId,
    secretAccessKey,
    sessionToken: env.TEST_PRIVATE_OBJECT_STORAGE_SESSION_TOKEN
  });
  const suffix = crypto.randomBytes(12).toString('hex');
  const category = 'integration-tests';
  const storageKey = `synthetic-storage-${suffix}.txt`;
  const content = Buffer.from(`synthetic private storage ${suffix}`);
  try {
    await adapter.put({ category, buffer: content, extension: '.txt', key: storageKey });
    if (!await adapter.exists({ category, storageKey })) throw new Error('Uploaded object does not exist');
    const downloaded = await adapter.get({ category, storageKey });
    if (!downloaded || !downloaded.equals(content)) throw new Error('Downloaded object does not match uploaded content');
    const presignedUrl = adapter.createPresignedGetUrl({ category, storageKey, expiresSeconds: 60 });
    if (!presignedUrl || !presignedUrl.includes('X-Amz-Expires=60')) throw new Error('Presigned URL was not created');
  } finally {
    await adapter.remove({ category, storageKey }).catch(() => {});
  }
  return { realStorageVerified: true, deleted: !await adapter.exists({ category, storageKey }) };
}

async function main() {
  if (process.env.RUN_REAL_STORAGE_TESTS !== '1') {
    console.log(JSON.stringify({
      status: 'BLOCKED',
      reason: 'Set RUN_REAL_STORAGE_TESTS=1 with REAL_STORAGE_AUTHORIZED=1 and isolated TEST_PRIVATE_OBJECT_STORAGE_* variables',
      realStorageVerified: false
    }, null, 2));
    return;
  }
  const result = await verifyRealStorage();
  console.log(JSON.stringify({ status: 'VERIFIED_REAL_STORAGE', ...result }, null, 2));
}

if (require.main === module) {
  main().catch(error => {
    console.error(error.message);
    process.exitCode = 1;
  });
}

module.exports = { verifyRealStorage };
