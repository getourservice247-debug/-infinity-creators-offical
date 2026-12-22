const { projectRoot } = require('../src/config/env');

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { DatabaseSync } = require('node:sqlite');
const { databasePath } = require('../src/db/database');

const backupSetting = process.env.BACKUP_DIR || './data/backups';
const backupDir = path.isAbsolute(backupSetting)
  ? backupSetting
  : path.resolve(projectRoot, backupSetting);
fs.mkdirSync(backupDir, { recursive: true });
const name = `infinity-creators-${new Date().toISOString().replace(/[:.]/g,'-')}.db`;
const destination = path.join(backupDir, name);
if (!fs.existsSync(databasePath)) throw new Error(`Database not found: ${databasePath}`);
const source = new DatabaseSync(databasePath);
source.exec('PRAGMA foreign_keys = ON');
source.exec(`VACUUM INTO '${destination.replace(/'/g, "''")}'`);
source.close();
const backup = new DatabaseSync(destination, { readOnly: true });
const integrity = backup.prepare('PRAGMA integrity_check').get().integrity_check;
const foreignKeyViolations = backup.prepare('PRAGMA foreign_key_check').all();
backup.close();
if (integrity !== 'ok' || foreignKeyViolations.length) {
  throw new Error(`Backup verification failed: integrity=${integrity}, foreign_key_violations=${foreignKeyViolations.length}`);
}
const hash = crypto.createHash('sha256').update(fs.readFileSync(destination)).digest('hex');
fs.writeFileSync(`${destination}.sha256`, `${hash}  ${name}\n`);
console.log(`Backup created: ${destination}`);
