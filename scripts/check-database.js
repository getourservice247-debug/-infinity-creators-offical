const { DatabaseSync } = require('node:sqlite');
const path = require('node:path');

const databasePath = path.resolve(process.cwd(), process.env.DATABASE_PATH || './data/infinity-creators.db');
const db = new DatabaseSync(databasePath, { readOnly: true });
console.log(`integrity_check=${db.prepare('PRAGMA integrity_check').get().integrity_check}`);
console.log(`foreign_key_check_rows=${db.prepare('PRAGMA foreign_key_check').all().length}`);
console.log(`table_count=${db.prepare("SELECT count(*) AS n FROM sqlite_master WHERE type='table'").get().n}`);
db.close();
