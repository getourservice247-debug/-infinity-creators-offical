const test = require('node:test');
const assert = require('node:assert/strict');
const { assertPostgresRouteIntegration, readIntegrationManifest } = require('../src/db/postgres/integration-status');

test('production startup guard refuses incomplete PostgreSQL route integration', () => {
  const manifest = readIntegrationManifest();
  assert.equal(manifest.status, 'IN_PROGRESS');
  assert.equal(manifest.actualPostgresServerVerified, false);
  assert.throws(() => assertPostgresRouteIntegration(), /PostgreSQL application route integration is incomplete/);
});
