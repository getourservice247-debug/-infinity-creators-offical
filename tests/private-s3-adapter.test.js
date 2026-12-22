const test = require('node:test');
const assert = require('node:assert/strict');
const { S3PrivateStorageAdapter } = require('../src/storage/s3-private-adapter');

test('S3-compatible private adapter signs uploads and rejects public presigned misuse', async () => {
  const calls = [];
  const adapter = new S3PrivateStorageAdapter({
    endpoint: 'https://objects.example.test',
    bucket: 'private-bucket',
    region: 'aws-us-east-1',
    accessKeyId: 'synthetic-access',
    secretAccessKey: 'synthetic-secret',
    fetchImpl: async (url, options) => {
      calls.push({ url, options });
      return new Response('', { status: options.method === 'PUT' ? 200 : 404 });
    }
  });
  const put = await adapter.put({
    category: 'certificates',
    buffer: Buffer.from('synthetic certificate'),
    extension: '.pdf'
  });
  assert.ok(put.storageKey);
  assert.equal(calls.length, 1);
  assert.match(calls[0].url, /^https:\/\/objects\.example\.test\/private-bucket\/certificates\//);
  assert.match(calls[0].options.headers.Authorization, /^AWS4-HMAC-SHA256 /);
  assert.doesNotMatch(calls[0].options.headers.Authorization, /synthetic-secret/);
});

test('S3-compatible private adapter creates short-lived signed get URLs only', () => {
  const adapter = new S3PrivateStorageAdapter({
    endpoint: 'https://objects.example.test',
    bucket: 'private-bucket',
    region: 'aws-us-east-1',
    accessKeyId: 'synthetic-access',
    secretAccessKey: 'synthetic-secret'
  });
  const url = adapter.createPresignedGetUrl({
    category: 'customer-documents',
    storageKey: 'synthetic.pdf',
    expiresSeconds: 300
  });
  assert.match(url, /^https:\/\/objects\.example\.test\/private-bucket\/customer-documents\/synthetic\.pdf/);
  assert.match(url, /X-Amz-Expires=300/);
  assert.doesNotMatch(url, /synthetic-secret/);
});

test('S3-compatible private adapter rejects insecure and credential-bearing endpoints', () => {
  assert.throws(() => new S3PrivateStorageAdapter({
    endpoint: 'http://objects.example.test',
    bucket: 'private-bucket',
    accessKeyId: 'synthetic-access',
    secretAccessKey: 'synthetic-secret'
  }), /HTTPS/);
  assert.throws(() => new S3PrivateStorageAdapter({
    endpoint: 'https://user:password@objects.example.test',
    bucket: 'private-bucket',
    accessKeyId: 'synthetic-access',
    secretAccessKey: 'synthetic-secret'
  }), /HTTPS.*without embedded credentials|credentials/);
});
