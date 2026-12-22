const fs = require('node:fs');
const path = require('node:path');

const root = path.resolve(__dirname, '..');
const srcRoot = path.join(root, 'src');
const classes = {
  productionCandidates: [],
  sqliteCompatibility: [],
  migrationUtilities: [],
  testOnly: []
};

function walk(directory) {
  for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
    const full = path.join(directory, entry.name);
    if (entry.isDirectory()) walk(full);
    else if (entry.isFile() && /\.js$/.test(entry.name)) {
      const text = fs.readFileSync(full, 'utf8');
      const lines = text.split(/\r?\n/);
      const locations = [];
      lines.forEach((line, index) => {
        if (/db\.prepare\(|db\.exec\(/.test(line)) locations.push(index + 1);
      });
      if (!locations.length) return;
      const relative = path.relative(root, full).replace(/\\/g, '/');
      const record = { file: relative, locations, count: locations.length };
      if (/^src\/db\/database\.js$/.test(relative) || /sqlite-to-postgresql/.test(relative)) {
        classes.sqliteCompatibility.push(record);
      } else if (/postgresMode|postgresDatabaseMode/.test(text) && locations.length < 100) {
        classes.sqliteCompatibility.push(record);
      } else {
        classes.productionCandidates.push(record);
      }
    }
  }
}
walk(srcRoot);

const totals = {
  productionCandidateCalls: classes.productionCandidates.reduce((sum, item) => sum + item.count, 0),
  sqliteCompatibilityCalls: classes.sqliteCompatibility.reduce((sum, item) => sum + item.count, 0),
  productionCandidateModules: classes.productionCandidates.length,
  sqliteCompatibilityModules: classes.sqliteCompatibility.length
};

const report = {
  generatedAt: new Date().toISOString(),
  liveDataRead: false,
  totals,
  ...classes
};
const output = path.join(root, 'SQLITE_DEPENDENCY_CLASSIFICATION.json');
fs.writeFileSync(output, `${JSON.stringify(report, null, 2)}\n`);
console.log(JSON.stringify(totals, null, 2));
