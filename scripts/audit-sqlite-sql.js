const fs = require('node:fs');
const path = require('node:path');

const root = path.resolve(__dirname, '..');
const patterns = [
  [/INSERT\s+OR\s+(?:IGNORE|REPLACE)/gi, 'INSERT OR IGNORE/REPLACE'],
  [/strftime\s*\(/gi, 'strftime'],
  [/\b(?:date|datetime)\s*\(/gi, 'date/datetime'],
  [/\bjulianday\s*\(/gi, 'julianday'],
  [/\bCOLLATE\s+NOCASE\b/gi, 'COLLATE NOCASE'],
  [/\bAUTOINCREMENT\b/gi, 'AUTOINCREMENT'],
  [/\bPRAGMA\b/gi, 'PRAGMA'],
  [/\bRETURNING\b/gi, 'SQLite RETURNING use'],
  [/\bMATCH\s+\?/gi, 'FTS MATCH'],
  [/LIMIT\s+\?/gi, 'placeholder LIMIT']
];

const inventory = [];
function walk(directory) {
  for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
    if (['node_modules', '.git', 'dist'].includes(entry.name)) continue;
    const full = path.join(directory, entry.name);
    if (entry.isDirectory()) walk(full);
    else if (entry.isFile() && /\.(?:js|sql)$/.test(entry.name)) {
      const text = fs.readFileSync(full, 'utf8');
      for (const [pattern, kind] of patterns) {
        pattern.lastIndex = 0;
        let match;
        while ((match = pattern.exec(text))) {
          const before = text.slice(0, match.index).split('\n').length;
          inventory.push({ file: path.relative(root, full), line: before, kind });
        }
      }
    }
  }
}
walk(path.join(root, 'src'));
walk(path.join(root, 'DATABASE_SCHEMA.sql').replace(/DATABASE_SCHEMA\.sql$/, ''));

const grouped = {};
for (const item of inventory) {
  grouped[item.kind] = (grouped[item.kind] || 0) + 1;
}
const report = { liveDataRead: false, occurrenceCount: inventory.length, occurrenceCountsByKind: grouped, occurrences: inventory };
const output = path.resolve(root, 'SQLITE_POSTGRES_QUERY_AUDIT.json');
fs.writeFileSync(output, `${JSON.stringify(report, null, 2)}\n`);
console.log(`SQLite-specific SQL audit: ${inventory.length} occurrences across application source.`);
