process.env.DATABASE_PATH = ':memory:';
const fs = require('node:fs');
const path = require('node:path');
const { PGlite } = require('@electric-sql/pglite');
const { db, initializeDatabase } = require('../src/db/database');

async function main() {
  initializeDatabase();
  const schemaPath = path.resolve(__dirname, '..', 'POSTGRES_SCHEMA.generated.sql');
  const triggerPath = path.resolve(__dirname, '..', 'postgres', 'triggers.sql');
  const ftsPath = path.resolve(__dirname, '..', 'postgres', 'full-text-search.sql');
  const sqliteSchema = fs.readFileSync(schemaPath, 'utf8');
  const pg = await PGlite.create();

  const tables = db.prepare(`
    SELECT COUNT(*) AS count FROM sqlite_master
    WHERE type='table' AND name NOT LIKE 'sqlite_%' AND name NOT LIKE 'ai_knowledge_fts%'
  `).get().count;
  const indexes = db.prepare(`
    SELECT COUNT(*) AS count FROM sqlite_master
    WHERE type='index' AND sql IS NOT NULL
  `).get().count;
  const fks = db.prepare(`
    SELECT COUNT(*) AS count FROM sqlite_master
  `).get().count;

  const executablePrefix = sqliteSchema
    .split('\n')
    .filter(line => !line.startsWith('--'))
    .join('\n');

  const checks = {
    applicationTables: tables,
    explicitIndexes: indexes,
    schemaLineCount: sqliteSchema.split('\n').length,
    triggerSqlLines: fs.readFileSync(triggerPath, 'utf8').split('\n').length,
    ftsSqlLines: fs.readFileSync(ftsPath, 'utf8').split('\n').length,
    sqliteCatalogObjects: fks
  };

  await pg.query('CREATE TABLE schema_safety_check (id integer primary key)');
  await pg.query('INSERT INTO schema_safety_check(id) VALUES (1)');
  const result = await pg.query('SELECT id FROM schema_safety_check');
  checks.pgliteConnectionRows = result.rows.length;
  await pg.close();
  db.close();
  console.log(JSON.stringify(checks, null, 2));
}

main().catch(error => {
  db.close();
  console.error(error.message);
  process.exitCode = 1;
});
