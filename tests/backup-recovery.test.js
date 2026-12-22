const test = require('node:test');
const assert = require('node:assert/strict');
const { syntheticRecovery } = require('../scripts/verify-backup-recovery');

test('synthetic SQLite backup and restore preserves integrity and a joined CRM row', () => {
  const result = syntheticRecovery();
  assert.equal(result.integrity, 'ok');
  assert.equal(result.foreignKeyViolations, 0);
  assert.equal(result.restoredRow.recipient_code, 'IC-TEST');
  assert.equal(result.restoredRow.status, 'DRAFT');
  assert.match(result.sha256, /^[a-f0-9]{64}$/);
});
