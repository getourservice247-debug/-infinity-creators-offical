const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

test('SQLite schema can be initialized in memory without creating runtime data files', () => {
  const projectRoot = path.resolve(__dirname, '..');
  const accidentalDatabase = path.join(projectRoot, ':memory:');
  process.env.DATABASE_PATH = ':memory:';
  const { db, databasePath, initializeDatabase } = require('../src/db/database');

  assert.equal(databasePath, ':memory:');
  initializeDatabase();
  const applicationTables = db.prepare(`
    SELECT COUNT(*) AS count FROM sqlite_master
    WHERE type='table' AND name NOT LIKE 'sqlite_%' AND name NOT LIKE 'ai_knowledge_fts%'
  `).get().count;
  assert.equal(applicationTables, 208);
  db.close();
  assert.equal(fs.existsSync(accidentalDatabase), false);
  assert.equal(fs.existsSync(path.join(projectRoot, 'data', 'infinity-creators.db')), false);
  assert.equal(fs.existsSync(path.join(projectRoot, 'infinity-creators.db')), false);
});
