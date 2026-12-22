process.env.DATABASE_PATH = ':memory:';
const fs = require('node:fs');
const path = require('node:path');
const { db, initializeDatabase } = require('../src/db/database');

function inventory() {
  initializeDatabase();
  const tables = db.prepare(`
    SELECT name, sql FROM sqlite_master
    WHERE type='table' AND name NOT LIKE 'sqlite_%' AND name NOT LIKE 'ai_knowledge_fts%'
    ORDER BY name
  `).all();

  const indexRows = db.prepare(`
    SELECT name,tbl_name,sql FROM sqlite_master
    WHERE type='index' AND sql IS NOT NULL
    ORDER BY tbl_name,name
  `).all();
  const triggerRows = db.prepare(`
    SELECT name,tbl_name,sql FROM sqlite_master
    WHERE type='trigger'
    ORDER BY tbl_name,name
  `).all();

  const tableInventory = tables.map(table => {
    const escaped = table.name.replace(/'/g, "''");
    const columns = db.prepare(`PRAGMA table_info('${escaped}')`).all().map(column => ({
      name: column.name,
      declaredType: column.type,
      notNull: Boolean(column.notnull),
      defaultValue: column.dflt_value,
      primaryKeyPosition: column.pk
    }));
    const foreignKeys = db.prepare(`PRAGMA foreign_key_list('${escaped}')`).all().map(foreignKey => ({
      id: foreignKey.id,
      sequence: foreignKey.seq,
      from: foreignKey.from,
      toTable: foreignKey.table,
      to: foreignKey.to,
      onUpdate: foreignKey.on_update,
      onDelete: foreignKey.on_delete,
      match: foreignKey.match
    }));
    const uniqueIndexes = db.prepare(`PRAGMA index_list('${escaped}')`).all()
      .map(index => ({
        name: index.name,
        unique: Boolean(index.unique),
        origin: index.origin,
        partial: Boolean(index.partial)
      }));
    return {
      name: table.name,
      columns,
      foreignKeys,
      indexes: uniqueIndexes,
      createSql: table.sql
    };
  });

  return {
    inventoryVersion: 1,
    source: 'DATABASE_SCHEMA.sql plus runtime migrations',
    liveDataRead: false,
    tableCount: tableInventory.length,
    columnCount: tableInventory.reduce((count, table) => count + table.columns.length, 0),
    foreignKeyCount: tableInventory.reduce((count, table) => count + table.foreignKeys.length, 0),
    explicitIndexCount: indexRows.length,
    triggerCount: triggerRows.length,
    tables: tableInventory,
    indexes: indexRows.map(index => ({ name: index.name, table: index.tbl_name, createSql: index.sql })),
    triggers: triggerRows.map(trigger => ({ name: trigger.name, table: trigger.tbl_name, createSql: trigger.sql }))
  };
}

const result = inventory();
const outputPath = path.resolve(__dirname, '..', 'POSTGRES_SCHEMA_INVENTORY.json');
fs.writeFileSync(outputPath, `${JSON.stringify(result, null, 2)}\n`);
console.log(`Schema inventory exported safely: ${result.tableCount} tables, ${result.columnCount} columns.`);
db.close();
