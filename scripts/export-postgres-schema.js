process.env.DATABASE_PATH = ':memory:';
const path = require('node:path');
const { db, initializeDatabase } = require('../src/db/database');
const { writePostgresSchema } = require('../src/db/postgres/sqlite-to-postgresql');

try {
  initializeDatabase();
  const projectRoot = path.resolve(__dirname, '..');
  const outputPath = process.argv[2]
    ? path.resolve(process.argv[2])
    : path.resolve(projectRoot, 'POSTGRES_SCHEMA.generated.sql');
  const result = writePostgresSchema({ projectRoot, outputPath, db });
  const tableCount = db.prepare(`
    SELECT COUNT(*) AS count FROM sqlite_master
    WHERE type='table' AND name NOT LIKE 'sqlite_%' AND name NOT LIKE 'ai_knowledge_fts%'
  `).get().count;
  console.log(`PostgreSQL schema scaffold generated safely from in-memory SQLite (${tableCount} application tables).`);
  console.log(`Output: ${path.relative(projectRoot, result.target)}`);
} finally {
  db.close();
}
