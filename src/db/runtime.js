const path = require('node:path');
const { createPostgresDatabase } = require('./postgres/adapter');

function createApplicationDatabase({
  nodeEnv = process.env.NODE_ENV,
  databaseUrl = process.env.DATABASE_URL,
  sqliteDatabase
} = {}) {
  if (nodeEnv === 'production') {
    if (!databaseUrl) throw new Error('Production PostgreSQL mode requires DATABASE_URL');
    return {
      mode: 'postgresql',
      adapter: createPostgresDatabase({ connectionString: databaseUrl })
    };
  }
  if (databaseUrl) {
    return {
      mode: 'postgresql',
      adapter: createPostgresDatabase({ connectionString: databaseUrl })
    };
  }
  if (!sqliteDatabase) throw new Error('SQLite fallback requires an initialized SQLite database');
  return { mode: 'sqlite', adapter: sqliteDatabase };
}

function isPostgresDatabase(database) {
  return Boolean(database && typeof database.query === 'function' && typeof database.transaction === 'function');
}

module.exports = { createApplicationDatabase, isPostgresDatabase };
