const test = require('node:test');
const assert = require('node:assert/strict');
const { verifyRealStorage } = require('../scripts/verify-real-storage');

const enabled = process.env.RUN_REAL_STORAGE_TESTS === '1'
  && process.env.REAL_STORAGE_AUTHORIZED === '1'
  && Boolean(process.env.TEST_PRIVATE_OBJECT_STORAGE_ENDPOINT);

test('isolated real private-object storage integration', {
  skip: enabled ? false : 'Requires explicit isolated real-storage authorization and TEST_PRIVATE_OBJECT_STORAGE_* variables'
}, async () => {
  const result = await verifyRealStorage();
  assert.equal(result.realStorageVerified, true);
  assert.equal(result.deleted, true);
});
