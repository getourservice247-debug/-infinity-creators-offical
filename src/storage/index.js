const { LocalPrivateStorage } = require('./local-adapter');
const { S3PrivateStorageAdapter } = require('./s3-private-adapter');
const { MemoryPrivateStorage } = require('./memory-adapter');

function createPrivateStorage({
  provider = process.env.PRIVATE_STORAGE_PROVIDER || 'local',
  rootDir,
  env = process.env,
  fetchImpl = globalThis.fetch
} = {}) {
  const selected = String(provider).trim().toLowerCase();
  if (selected === 'memory') return new MemoryPrivateStorage();
  if (selected === 'local') {
    if (!rootDir) throw new Error('Local private storage requires rootDir');
    return new LocalPrivateStorage({ rootDir });
  }
  if (selected === 's3') {
    return new S3PrivateStorageAdapter({
      endpoint: env.PRIVATE_OBJECT_STORAGE_ENDPOINT || env.NEON_OBJECT_STORAGE_ENDPOINT,
      bucket: env.PRIVATE_OBJECT_STORAGE_BUCKET,
      region: env.PRIVATE_OBJECT_STORAGE_REGION || env.NEON_OBJECT_STORAGE_REGION || 'auto',
      accessKeyId: env.PRIVATE_OBJECT_STORAGE_ACCESS_KEY_ID || env.NEON_OBJECT_STORAGE_ACCESS_KEY_ID,
      secretAccessKey: env.PRIVATE_OBJECT_STORAGE_SECRET_ACCESS_KEY || env.NEON_OBJECT_STORAGE_SECRET_ACCESS_KEY,
      sessionToken: env.PRIVATE_OBJECT_STORAGE_SESSION_TOKEN || env.NEON_OBJECT_STORAGE_SESSION_TOKEN,
      fetchImpl
    });
  }
  throw new Error('Unsupported PRIVATE_STORAGE_PROVIDER');
}

module.exports = { createPrivateStorage };
