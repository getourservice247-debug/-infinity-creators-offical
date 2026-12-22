const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const { DatabaseSync } = require('node:sqlite');

function syntheticRecovery() {
  const temporaryDirectory = fs.mkdtempSync(path.join(os.tmpdir(), 'infinity-backup-recovery-'));
  const sourcePath = path.join(temporaryDirectory, 'source.db');
  const backupPath = path.join(temporaryDirectory, 'backup.db');
  const restoredPath = path.join(temporaryDirectory, 'restored.db');
  const source = new DatabaseSync(sourcePath);
  try {
    source.exec(`
      PRAGMA foreign_keys=ON;
      CREATE TABLE recipients (id INTEGER PRIMARY KEY, recipient_code TEXT UNIQUE);
      CREATE TABLE crm_orders (id INTEGER PRIMARY KEY, recipient_id INTEGER NOT NULL REFERENCES recipients(id), status TEXT NOT NULL);
      INSERT INTO recipients(id,recipient_code) VALUES (1,'IC-TEST');
      INSERT INTO crm_orders(id,recipient_id,status) VALUES (1,1,'DRAFT');
      VACUUM INTO '${backupPath.replace(/'/g, "''")}';
    `);
  } finally {
    source.close();
  }

  fs.copyFileSync(backupPath, restoredPath);
  const restored = new DatabaseSync(restoredPath, { readOnly: true });
  try {
    const integrity = restored.prepare('PRAGMA integrity_check').get().integrity_check;
    const foreignKeys = restored.prepare('PRAGMA foreign_key_check').all();
    const row = restored.prepare('SELECT r.recipient_code,o.status FROM crm_orders o JOIN recipients r ON r.id=o.recipient_id WHERE o.id=1').get();
    const hash = crypto.createHash('sha256').update(fs.readFileSync(restoredPath)).digest('hex');
    if (integrity !== 'ok' || foreignKeys.length || row.recipient_code !== 'IC-TEST' || row.status !== 'DRAFT') {
      throw new Error('Synthetic backup restoration verification failed');
    }
    return { integrity, foreignKeyViolations: foreignKeys.length, restoredRow: row, sha256: hash };
  } finally {
    restored.close();
    fs.rmSync(temporaryDirectory, { recursive: true, force: true });
  }
}

if (require.main === module) {
  try {
    console.log(JSON.stringify({ status: 'verified-synthetic-restoration', ...syntheticRecovery() }, null, 2));
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}

module.exports = { syntheticRecovery };
