const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { MemoryPrivateStorage } = require('../src/storage/memory-adapter');
const { LocalPrivateStorage } = require('../src/storage/local-adapter');

test('memory private storage supports isolated put/get/existence/stream/remove', async () => {
  const storage = new MemoryPrivateStorage();
  const put = await storage.put({ category: 'certificates', buffer: Buffer.from('synthetic'), extension: '.pdf' });
  assert.equal(await storage.exists({ category: 'certificates', storageKey: put.storageKey }), true);
  assert.deepEqual(await storage.get({ category: 'certificates', storageKey: put.storageKey }), Buffer.from('synthetic'));
  const stream = await storage.openStream({ category: 'certificates', storageKey: put.storageKey });
  assert.ok(stream);
  await storage.remove({ category: 'certificates', storageKey: put.storageKey });
  assert.equal(await storage.exists({ category: 'certificates', storageKey: put.storageKey }), false);
});

test('local private storage stays inside an isolated temporary root', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'infinity-storage-'));
  try {
    const storage = new LocalPrivateStorage({ rootDir: root });
    const put = await storage.put({ category: 'private-documents', buffer: Buffer.from('temporary'), extension: '.txt', key: 'synthetic.txt' });
    assert.equal(await storage.exists({ category: 'private-documents', storageKey: put.storageKey }), true);
    assert.deepEqual(await storage.get({ category: 'private-documents', storageKey: put.storageKey }), Buffer.from('temporary'));
    await storage.remove({ category: 'private-documents', storageKey: put.storageKey });
  } finally {
    fs.rmSync(root, { recursive: true });
  }
});
