const fs = require('node:fs');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');

const directories = ['data', path.join('data', 'backups')];
const databases = [];
for (const directory of directories) {
  if (!fs.existsSync(directory)) continue;
  for (const name of fs.readdirSync(directory)) {
    if (name.endsWith('.db')) databases.push(path.join(directory, name));
  }
}

for (const databasePath of databases) {
  try {
    const db = new DatabaseSync(databasePath, { readOnly: true });
    const integrity = db.prepare('PRAGMA integrity_check').get().integrity_check;
    const foreignKeyRows = db.prepare('PRAGMA foreign_key_check').all();
    const tableCount = db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all().length;
    console.log(`${databasePath}|integrity=${integrity}|foreign_key_rows=${foreignKeyRows.length}|tables=${tableCount}`);
    db.close();
  } catch (error) {
    console.log(`${databasePath}|ERROR=${error.code || 'UNKNOWN'}|${error.message}`);
  }
}
