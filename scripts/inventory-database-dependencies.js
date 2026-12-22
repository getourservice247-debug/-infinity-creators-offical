const fs = require('node:fs');
const path = require('path');

const root = path.resolve(__dirname, '..');
const srcRoot = path.join(root, 'src');
const modules = [];

function walk(directory) {
  for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
    const full = path.join(directory, entry.name);
    if (entry.isDirectory()) walk(full);
    else if (entry.isFile() && /\.js$/.test(entry.name)) modules.push(full);
  }
}
walk(srcRoot);

const rows = [];
for (const file of modules) {
  const text = fs.readFileSync(file, 'utf8');
  const lines = text.split(/\r?\n/);
  const prepareLines = [];
  const execLines = [];
  const imports = [];
  lines.forEach((line, index) => {
    if (/db\.prepare\(/.test(line)) prepareLines.push(index + 1);
    if (/db\.exec\(/.test(line)) execLines.push(index + 1);
    if (/require\(['"][^'"]*(?:db\/database|db|database)[^'"]*['"]\)/.test(line)) imports.push(index + 1);
  });
  if (prepareLines.length || execLines.length || imports.length) {
    rows.push({
      module: path.relative(root, file).replace(/\\/g, '/'),
      directPrepareCalls: prepareLines.length,
      prepareLineLocations: prepareLines,
      directExecCalls: execLines.length,
      execLineLocations: execLines,
      databaseImports: imports
    });
  }
}

const report = {
  generatedAt: new Date().toISOString(),
  moduleCountInspected: modules.length,
  moduleCountWithDatabaseDependency: rows.length,
  directPrepareCallCount: rows.reduce((sum, row) => sum + row.directPrepareCalls, 0),
  directExecCallCount: rows.reduce((sum, row) => sum + row.directExecCalls, 0),
  modules: rows
};
const output = path.join(root, 'DATABASE_DEPENDENCY_MAP.json');
fs.writeFileSync(output, `${JSON.stringify(report, null, 2)}\n`);
console.log(JSON.stringify({
  modulesInspected: report.moduleCountInspected,
  modulesWithDatabaseDependency: report.moduleCountWithDatabaseDependency,
  directPrepareCallCount: report.directPrepareCallCount,
  directExecCallCount: report.directExecCallCount
}, null, 2));
