const fs = require('node:fs');
const path = require('node:path');

const root = path.resolve(__dirname, '..');
const srcRoot = path.join(root, 'src');
let modules = 0;
let routeDeclarations = 0;
const routeDetails = [];

function walk(directory) {
  for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
    const full = path.join(directory, entry.name);
    if (entry.isDirectory()) walk(full);
    else if (entry.isFile() && /\.js$/.test(entry.name)) {
      modules += 1;
      const text = fs.readFileSync(full, 'utf8');
      const matches = text.match(/\b(?:app|router)\.(?:get|post|put|patch|delete|use)\s*\(/g) || [];
      if (matches.length) {
        routeDeclarations += matches.length;
        routeDetails.push({
          module: path.relative(root, full).replace(/\\/g, '/'),
          declarations: matches.length
        });
      }
    }
  }
}
walk(srcRoot);

const report = {
  modulesInspected: modules,
  routeDeclarationCount: routeDeclarations,
  modules: routeDetails
};
fs.writeFileSync(path.join(root, 'ROUTE_DEPENDENCY_MAP.json'), `${JSON.stringify(report, null, 2)}\n`);
console.log(JSON.stringify(report, null, 2));
