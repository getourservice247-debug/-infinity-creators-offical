const { isPostgresDatabase } = require('../db/runtime');
const { translateSqlitePlaceholders } = require('../db/postgres/placeholder-translation');

function postgresSql(sql) {
  return String(sql)
    .replace(/(\b[a-z_]\w*)\s*=\s*(\?|\$\d+)\s+COLLATE\s+NOCASE\b/gi, 'LOWER($1)=LOWER($2)')
    .replace(/\s+COLLATE\s+NOCASE\b/gi, '')
    .replace(/\bINSERT\s+OR\s+IGNORE\s+INTO\b/gi, 'INSERT INTO')
    .replace(/;\s*$/, '');
}

function createAcademyDatabase(database) {
  const postgres = isPostgresDatabase(database);

  async function query(method, sql, values = [], connection = database) {
    if (!Array.isArray(values)) throw new TypeError('Academy SQL values must be an array');
    if (!postgres) return connection.prepare(sql)[method](...values);

    const ignoreConflict = /^\s*INSERT\s+OR\s+IGNORE\s+INTO\b/i.test(sql);
    let statement = postgresSql(sql);
    if (ignoreConflict) statement += ' ON CONFLICT DO NOTHING';
    if (/^\s*INSERT\s+INTO\b/i.test(statement) && !/\bRETURNING\b/i.test(statement)) {
      statement += ' RETURNING id';
    }
    const result = await connection.query(translateSqlitePlaceholders(statement, values), values);
    if (method === 'get') return result.rows?.[0] || null;
    if (method === 'all') return result.rows || [];
    return {
      changes: result.rowCount || 0,
      lastInsertRowid: result.rows?.[0]?.id === undefined ? undefined : Number(result.rows[0].id)
    };
  }

  const helpers = {
    get(sql, ...values) {
      return query('get', sql, values);
    },
    all(sql, ...values) {
      return query('all', sql, values);
    },
    run(sql, ...values) {
      return query('run', sql, values);
    },
    async transaction(work) {
      if (typeof work !== 'function') throw new TypeError('Academy transaction callback must be a function');
      if (postgres) {
        return database.transaction(async connection => work({
          get: (sql, ...values) => query('get', sql, values, connection),
          all: (sql, ...values) => query('all', sql, values, connection),
          run: (sql, ...values) => query('run', sql, values, connection)
        }));
      }

      database.exec('BEGIN IMMEDIATE');
      try {
        const result = await work({
          get: (sql, ...values) => query('get', sql, values, database),
          all: (sql, ...values) => query('all', sql, values, database),
          run: (sql, ...values) => query('run', sql, values, database)
        });
        database.exec('COMMIT');
        return result;
      } catch (error) {
        database.exec('ROLLBACK');
        throw error;
      }
    }
  };

  return Object.freeze(helpers);
}

module.exports = { createAcademyDatabase, postgresSql };
