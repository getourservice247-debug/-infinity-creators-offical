const fs = require('node:fs');
const path = require('node:path');

function quoteIdentifier(identifier) {
  return `"${String(identifier).replace(/"/g, '""')}"`;
}

function convertType(declaration) {
  let sql = String(declaration || '').trim();
  sql = sql.replace(/INTEGER\s+PRIMARY\s+KEY\s+AUTOINCREMENT/i, 'SERIAL PRIMARY KEY');
  sql = sql.replace(/\bAUTOINCREMENT\b/gi, '');
  sql = sql.replace(/\bREAL\b/gi, 'DOUBLE PRECISION');
  sql = sql.replace(/\bBLOB\b/gi, 'BYTEA');
  sql = sql.replace(/\bINTEGER\b/gi, 'INTEGER');
  sql = sql.replace(/DEFAULT\s+\(\s*strftime\s*\(\s*'([^']+)'\s*,\s*'now'\s*\)\s*\)/gi, (_match, format) => {
    if (format === '%Y-%m-%d') return "DEFAULT (to_char(now() AT TIME ZONE 'UTC', 'YYYY-MM-DD'))";
    if (format === '%Y-%m-%dT%H:%M:%SZ') {
      return "DEFAULT (to_char(now() AT TIME ZONE 'UTC', 'YYYY-MM-DD\"T\"HH24:MI:SS\"Z\"'))";
    }
    throw new Error(`Unsupported SQLite strftime default format: ${format}`);
  });
  sql = sql.replace(/DEFAULT\s+\(\s*strftime\s*\(\s*'([^']+)'\s*,\s*'now'\s*,\s*'([^']+)'\s*\)\s*\)/gi, () => {
    throw new Error('SQLite strftime default modifiers require explicit PostgreSQL conversion');
  });
  sql = sql.replace(/DEFAULT\s+""/gi, "DEFAULT ''");
  sql = sql.replace(/DEFAULT\s+"([A-Za-z_][A-Za-z0-9_]*)"/gi, "DEFAULT '$1'");
  sql = sql.replace(/DEFAULT\s+([A-Z][A-Z0-9_]*)\b/gi, "DEFAULT '$1'");
  return sql.replace(/\s+/g, ' ').trim();
}

function splitDefinitionParts(body) {
  const parts = [];
  let current = '';
  let depth = 0;
  let quote = null;
  for (let index = 0; index < body.length; index += 1) {
    const char = body[index];
    if (quote) {
      current += char;
      if (char === quote) {
        if (body[index + 1] === quote) {
          current += body[index + 1];
          index += 1;
        } else {
          quote = null;
        }
      }
      continue;
    }
    if (char === "'" || char === '"' || char === '`') {
      quote = char;
      current += char;
      continue;
    }
    if (char === '(') depth += 1;
    if (char === ')') depth = Math.max(0, depth - 1);
    if (char === ',' && depth === 0) {
      parts.push(current.trim());
      current = '';
    } else {
      current += char;
    }
  }
  if (quote) throw new Error('Unterminated quote in SQLite table definition');
  if (current.trim()) parts.push(current.trim());
  return parts;
}

function convertTableSql(sqliteSql) {
  if (!sqliteSql) throw new Error('Cannot convert a table without SQL');
  const match = /^CREATE\s+TABLE\s+(?:IF\s+NOT\s+EXISTS\s+)?(?:["`[]?[^.\s"`\]]+["`\]]?\.)?["`[]?([^\s"`\]]+)["`\]]?\s*\(([\s\S]*)\)$/i.exec(sqliteSql.trim());
  if (!match) throw new Error(`Unsupported CREATE TABLE statement: ${sqliteSql.slice(0, 120)}`);

  const tableName = match[1];
  const body = match[2];
  const unsupported = [];
  if (/COLLATE\s+NOCASE/i.test(body)) unsupported.push('COLLATE NOCASE');
  if (/WITHOUT\s+ROWID/i.test(sqliteSql)) unsupported.push('WITHOUT ROWID');
  if (/STRICT/i.test(sqliteSql)) unsupported.push('STRICT tables');
  if (unsupported.length) throw new Error(`Unsupported SQLite table features in ${tableName}: ${unsupported.join(', ')}`);

  const definitions = splitDefinitionParts(body);
  return `CREATE TABLE ${quoteIdentifier(tableName)} (\n  ${definitions
    .map(part => {
      const converted = convertType(part.trim());
      if (/^(?:CONSTRAINT|PRIMARY\s+KEY|UNIQUE|FOREIGN\s+KEY|CHECK)\b/i.test(converted)) return converted;
      const columnMatch = /^([A-Za-z_][A-Za-z0-9_]*)\b([\s\S]*)$/.exec(converted);
      if (!columnMatch) return converted;
      return `${quoteIdentifier(columnMatch[1])}${columnMatch[2]}`;
    })
    .filter(Boolean)
    .join(',\n  ')}\n);`;
}

function exportFromDatabase(db, { schemaPath } = {}) {
  const tables = db.prepare(`
    SELECT name, sql
    FROM sqlite_master
    WHERE type='table'
      AND name NOT LIKE 'sqlite_%'
      AND name NOT LIKE 'ai_knowledge_fts%'
    ORDER BY name
  `).all();

  const indexes = db.prepare(`
    SELECT name, sql
    FROM sqlite_master
    WHERE type='index'
      AND sql IS NOT NULL
      AND tbl_name NOT LIKE 'ai_knowledge_fts%'
    ORDER BY name
  `).all();

  const triggers = db.prepare(`
    SELECT name, tbl_name, sql
    FROM sqlite_master
    WHERE type='trigger'
    ORDER BY name
  `).all();

  const tableSql = tables.map(table => convertTableSql(table.sql));
  const indexSql = indexes.map(index => {
    if (!index.sql) return null;
    return index.sql.replace(/;/g, '').trim();
  }).filter(Boolean);

  const blockedTriggers = triggers.filter(trigger => (
    trigger.name === 'ai_knowledge_fts_insert' ||
    trigger.name === 'ai_knowledge_fts_update' ||
    trigger.name === 'ai_knowledge_fts_delete' ||
    trigger.name.includes('appointment')
  ));

  const lines = [
    '-- Generated PostgreSQL schema scaffold from SQLite in-memory initialization.',
    '-- Synthetic conversion only: validate against a real PostgreSQL server before use.',
    `-- Source: ${schemaPath ? path.basename(schemaPath) : 'DATABASE_SCHEMA.sql + runtime migrations'}`,
    `-- Application tables: ${tables.length}`,
    `-- Explicit SQLite indexes: ${indexes.length}`,
    `-- SQLite triggers with PostgreSQL replacements: ${blockedTriggers.length}`,
    '-- PostgreSQL trigger implementation: postgres/triggers.sql',
    '-- PostgreSQL FTS implementation: postgres/full-text-search.sql',
    '',
    ...tableSql,
    '',
    '-- Indexes',
    ...indexSql.map(sql => `${sql};`),
    '',
    '-- Trigger conversion blockers',
    ...blockedTriggers.map(trigger => `-- BLOCKED: ${trigger.name} on ${trigger.tbl_name}; implement equivalent PostgreSQL trigger/constraint explicitly.`)
  ];
  return `${lines.join('\n')}\n`;
}

function writePostgresSchema({ projectRoot, outputPath, db }) {
  const schemaPath = path.resolve(projectRoot, 'DATABASE_SCHEMA.sql');
  const sql = exportFromDatabase(db, { schemaPath });
  const target = outputPath
    ? path.resolve(outputPath)
    : path.resolve(projectRoot, 'POSTGRES_SCHEMA.generated.sql');
  fs.writeFileSync(target, sql, { encoding: 'utf8' });
  return { target, sql };
}

module.exports = { convertTableSql, convertType, exportFromDatabase, writePostgresSchema };
