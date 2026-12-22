function isPostgresDatabase(database) {
  return Boolean(database && typeof database.query === 'function');
}

function translatePlaceholders(sql) {
  let index = 0;
  return String(sql).replace(/\?/g, () => `$${++index}`);
}

async function pgAll(database, sql, values = []) {
  if (!isPostgresDatabase(database)) throw new Error('PostgreSQL all() used outside PostgreSQL mode');
  const result = await database.query(translatePlaceholders(sql), values);
  return result.rows || [];
}

async function pgOne(database, sql, values = []) {
  if (!isPostgresDatabase(database)) throw new Error('PostgreSQL one() used outside PostgreSQL mode');
  const result = await database.query(translatePlaceholders(sql), values);
  return result.rows?.[0] || null;
}

async function pgRun(database, sql, values = []) {
  if (!isPostgresDatabase(database)) throw new Error('PostgreSQL run() used outside PostgreSQL mode');
  return database.query(translatePlaceholders(sql), values);
}

async function pgInsertReturning(database, sql, values = []) {
  if (!isPostgresDatabase(database)) throw new Error('PostgreSQL insertReturning() used outside PostgreSQL mode');
  const statement = `${String(sql).trim().replace(/;\s*$/, '')} RETURNING id`;
  const result = await database.query(translatePlaceholders(statement), values);
  return result.rows?.[0]?.id ? Number(result.rows[0].id) : null;
}

async function pgTransaction(database, operation) {
  if (!isPostgresDatabase(database) || typeof database.transaction !== 'function') {
    throw new Error('PostgreSQL transaction used outside PostgreSQL mode');
  }
  return database.transaction(operation);
}

module.exports = { pgAll, pgOne, pgRun, pgInsertReturning, pgTransaction, translatePlaceholders };
