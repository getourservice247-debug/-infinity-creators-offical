const test = require('node:test');
const assert = require('node:assert/strict');
const { createAcademyDatabase } = require('../src/academy/database');

test('Academy helpers use numbered PostgreSQL parameters and return inserted ids', async () => {
  const statements = [];
  const database = {
    async query(sql, values) {
      statements.push({ sql, values });
      if (/INSERT INTO academy_enrollments/i.test(sql)) {
        return { rows: [{ id: 41 }], rowCount: 1 };
      }
      return { rows: [{ id: 9, slug: 'academy-course' }], rowCount: 1 };
    },
    async transaction(work) {
      return work({ query: this.query.bind(this) });
    }
  };
  const academy = createAcademyDatabase(database);

  assert.deepEqual(await academy.get(
    'SELECT id FROM academy_courses WHERE slug=? COLLATE NOCASE',
    'academy-course'
  ), { id: 9, slug: 'academy-course' });
  const inserted = await academy.run(
    'INSERT INTO academy_enrollments (recipient_id,course_id) VALUES (?,?)',
    7,
    3
  );
  assert.equal(inserted.lastInsertRowid, 41);
  assert.deepEqual(statements, [
    { sql: 'SELECT id FROM academy_courses WHERE LOWER(slug)=LOWER($1)', values: ['academy-course'] },
    { sql: 'INSERT INTO academy_enrollments (recipient_id,course_id) VALUES ($1,$2) RETURNING id', values: [7, 3] }
  ]);
});

test('Academy transaction rolls back failed PostgreSQL work', async () => {
  let rolledBack = false;
  const database = {
    async query() { throw new Error('transaction should use its client'); },
    async transaction(work) {
      try {
        return await work({ query: async () => ({ rows: [], rowCount: 1 }) });
      } catch (error) {
        rolledBack = true;
        throw error;
      }
    }
  };
  const academy = createAcademyDatabase(database);

  await assert.rejects(
    academy.transaction(async transaction => {
      await transaction.run('INSERT INTO academy_enrollments (recipient_id) VALUES (?)', 7);
      throw new Error('synthetic failure');
    }),
    /synthetic failure/
  );
  assert.equal(rolledBack, true);
});

test('Academy helpers preserve synchronous SQLite fallback and transaction rollback', async () => {
  const events = [];
  const database = {
    prepare(sql) {
      return {
        get(...values) { events.push({ method: 'get', sql, values }); return { id: 4 }; },
        all(...values) { events.push({ method: 'all', sql, values }); return [{ id: 4 }]; },
        run(...values) { events.push({ method: 'run', sql, values }); return { lastInsertRowid: 5, changes: 1 }; }
      };
    },
    exec(sql) { events.push(sql); }
  };
  const academy = createAcademyDatabase(database);

  assert.deepEqual(await academy.all('SELECT id FROM academy_courses WHERE id=?', 4), [{ id: 4 }]);
  await assert.rejects(
    academy.transaction(async transaction => {
      await transaction.run('INSERT INTO academy_enrollments (recipient_id) VALUES (?)', 7);
      throw new Error('synthetic failure');
    }),
    /synthetic failure/
  );
  assert.deepEqual(events.filter(event => typeof event === 'string'), ['BEGIN IMMEDIATE', 'ROLLBACK']);
  assert.equal(events.find(event => typeof event === 'object' && event.method === 'run').values[0], 7);
});
