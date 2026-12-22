const test = require('node:test');
const assert = require('node:assert/strict');

test('importing the server entry does not initialize the app or database', () => {
  const serverEntry = require('../src/server');

  assert.equal(typeof serverEntry.startServer, 'function');
  assert.equal(require.cache[require.resolve('../src/app')], undefined);
  assert.equal(require.cache[require.resolve('../src/db/database')], undefined);
});
