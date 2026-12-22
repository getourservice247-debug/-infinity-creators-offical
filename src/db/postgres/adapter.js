const { translateSqlitePlaceholders } = require('./placeholder-translation');

function normalizeConnectionString(value) {
  const connectionString = String(value || '').trim();
  if (!connectionString) throw new Error('DATABASE_URL is required for PostgreSQL mode');
  let parsed;
  try {
    parsed = new URL(connectionString);
  } catch {
    throw new Error('DATABASE_URL must be a valid PostgreSQL connection URL');
  }
  if (!['postgres:', 'postgresql:'].includes(parsed.protocol)) {
    throw new Error('DATABASE_URL must use the postgres or postgresql protocol');
  }
  if (!parsed.hostname || !parsed.pathname || parsed.pathname === '/') {
    throw new Error('DATABASE_URL must identify a PostgreSQL host and database');
  }
  return connectionString;
}

function createPostgresDatabase({
  connectionString = process.env.DATABASE_URL,
  Pool
} = {}) {
  const safeConnectionString = normalizeConnectionString(connectionString);
  const PoolClass = Pool || require('pg').Pool;
  const pool = new PoolClass({
    connectionString: safeConnectionString,
    max: 10,
    idleTimeoutMillis: 30_000,
    connectionTimeoutMillis: 5_000,
    application_name: 'infinity-creators'
  });

  function queryWith(client, sql, values = []) {
    if (!Array.isArray(values)) throw new TypeError('SQL values must be an array');
    return client.query(sql, values);
  }

  function sqliteQueryWith(client, sql, values = []) {
    const translatedSql = translateSqlitePlaceholders(sql, values);
    return client.query(translatedSql, values);
  }

  const database = {
    query(sql, values = []) {
      return queryWith(pool, sql, values);
    },
    querySqlite(sql, values = []) {
      return sqliteQueryWith(pool, sql, values);
    },
    async transaction(callback) {
      if (typeof callback !== 'function') throw new TypeError('Transaction callback must be a function');
      const client = await pool.connect();
      let transactionStarted = false;
      try {
        await client.query('BEGIN');
        transactionStarted = true;
        const transaction = {
          query: (sql, values = []) => queryWith(client, sql, values),
          querySqlite: (sql, values = []) => sqliteQueryWith(client, sql, values)
        };
        const result = await callback(transaction);
        await client.query('COMMIT');
        return result;
      } catch (error) {
        if (transactionStarted) {
          try {
            await client.query('ROLLBACK');
          } catch (rollbackError) {
            throw new AggregateError([error, rollbackError], 'PostgreSQL transaction and rollback both failed');
          }
        }
        throw error;
      } finally {
        client.release();
      }
    },
    async health() {
      const result = await pool.query('SELECT 1 AS connected');
      if (result.rows?.[0]?.connected !== 1) throw new Error('PostgreSQL health query returned an unexpected result');
      return true;
    },
    close() {
      return pool.end();
    }
  };

  return Object.freeze(database);
}

module.exports = { createPostgresDatabase, normalizeConnectionString };
