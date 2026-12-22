const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const routesPath = path.join(__dirname, '..', 'src', 'ai', 'routes.js');
const servicePath = path.join(__dirname, '..', 'src', 'ai', 'service.js');

test('AI routes and service contain PostgreSQL async database integration', () => {
  const routes = fs.readFileSync(routesPath, 'utf8');
  const service = fs.readFileSync(servicePath, 'utf8');

  assert.match(routes, /async function recordAudit/);
  assert.match(routes, /db\.transaction\(async transaction/);
  assert.match(routes, /\$1/);
  assert.match(service, /plainto_tsquery\('english'/);
  assert.match(service, /search_vector @@/);
  assert.match(service, /async function dbAll/);
});

test('queryKnowledge uses async PostgreSQL tsvector queries', async () => {
  const { queryKnowledge } = require('../src/ai/service');
  const calls = [];
  const db = {
    transaction() {},
    query(sql, values) {
      calls.push({ sql, values });
      return Promise.resolve({ rows: [{ title: 'Postgres result', content: 'Test', sourceUrl: '/help', visibility: 'PUBLIC' }] });
    }
  };

  const result = await queryKnowledge(db, 'quartz curriculum', 'GUEST');
  assert.equal(result[0].title, 'Postgres result');
  assert.match(calls[0].sql, /plainto_tsquery/);
  assert.match(calls[0].sql, /\$1/);
});
