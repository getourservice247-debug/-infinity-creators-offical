const path = require('node:path');
const { createPostgresDatabase } = require('./postgres/adapter');

function createDatabase({
  nodeEnv = process.env.NODE_ENV,
  databaseUrl = process.env.DATABASE_URL,
  databasePath = process.env.DATABASE_PATH,
  sqliteModule
} = {}) {
  if (nodeEnv === 'production') {
    if (!databaseUrl) throw new Error('Production PostgreSQL mode requires DATABASE_URL');
    return {
      mode: 'postgresql',
      database: createPostgresDatabase({ connectionString: databaseUrl })
    };
  }
  if (databaseUrl && String(databaseUrl).trim()) {
    return {
      mode: 'postgresql',
      database: createPostgresDatabase({ connectionString: databaseUrl })
    };
  }
  if (!sqliteModule) sqliteModule = require('./database');
  return {
    mode: 'sqlite',
    database: sqliteModule
  };
}

module.exports = { createDatabase };
