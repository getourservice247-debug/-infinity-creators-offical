const test = require('node:test');
const assert = require('node:assert/strict');

const { convertTableSql, convertType } = require('../src/db/postgres/sqlite-to-postgresql');

test('SQLite-to-PostgreSQL type conversion maps key types and rejects unsupported defaults', () => {
  assert.match(convertType('id INTEGER PRIMARY KEY AUTOINCREMENT'), /SERIAL PRIMARY KEY/);
  assert.match(convertType('amount REAL NOT NULL'), /DOUBLE PRECISION/);
  assert.match(convertType("created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ','now'))"), /to_char/);
  assert.throws(
    () => convertType("value TEXT DEFAULT (strftime('%Y-%m-%d','now','+1 day'))"),
    /explicit PostgreSQL conversion/
  );
});

test('PostgreSQL table conversion emits quoted application table DDL', () => {
  const sql = convertTableSql('CREATE TABLE example (id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL)');
  assert.match(sql, /^CREATE TABLE "example"/);
  assert.match(sql, /SERIAL PRIMARY KEY/);
  assert.match(sql, /"name" TEXT NOT NULL/);
});

test('PostgreSQL table conversion quotes uppercase string defaults', () => {
  const sql = convertTableSql('CREATE TABLE owner_item (evidence_source TEXT NOT NULL DEFAULT OWNER_REPORTED)');
  assert.match(sql, /"evidence_source" TEXT NOT NULL DEFAULT 'OWNER_REPORTED'/);
});
