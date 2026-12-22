const fs = require('node:fs');
const path = require('node:path');

const root = path.resolve(__dirname, '..');
const file = path.join(root, 'src', 'app.js');
const text = fs.readFileSync(file, 'utf8');
const lines = text.split(/\r?\n/);
const routePattern = /\bapp\.(get|post|put|patch|delete)\s*\(\s*(\[[^\]]*\]|['"][^'"]+['"])/;
const routes = [];
for (let index = 0; index < lines.length; index += 1) {
  const match = routePattern.exec(lines[index]);
  if (!match) continue;
  routes.push({
    method: match[1].toUpperCase(),
    target: match[2].replace(/\s+/g, ''),
    line: index + 1
  });
}

const groups = [
  ['authentication-and-sessions', ['/api/auth/', '/api/recipient/login', '/api/recipient/register', '/api/admin/login', '/api/admin/logout']],
  ['customer-and-profile', ['/api/recipient/', '/api/auth/me', '/api/auth/csrf']],
  ['documents-and-certificates', ['/api/documents/', '/api/public/', '/api/credentials/', '/api/certificate']],
  ['academy', ['/api/academy/', '/api/admin/academy/']],
  ['organization-and-crm', ['/api/organization/', '/api/admin/organization/', '/api/crm/', '/api/admin/crm/']],
  ['finance-and-accounting', ['/api/admin/finance/', '/api/finance/', '/api/recipient/finance/']],
  ['registration-and-verification', ['/api/registration/', '/api/admin/registration/']],
  ['public-and-static', ['/api/public/', '/api/health', '/api/status']]
];
const grouped = [];
for (const [name, prefixes] of groups) {
  const items = routes.filter(route => prefixes.some(prefix => route.target.includes(prefix)));
  grouped.push({ name, routeCount: items.length, routes: items });
}
const report = {
  source: 'src/app.js',
  liveDataRead: false,
  centralRouteCount: routes.length,
  routes,
  groups: grouped,
  directPrepareCallCount: (text.match(/(?<![A-Za-z])db\.prepare\(/g) || []).length,
  directExecCallCount: (text.match(/(?<![A-Za-z])db\.exec\(/g) || []).length,
  directPrepareCallCountRaw: (text.match(/db\.prepare\(/g) || []).length,
  directExecCallCountRaw: (text.match(/db\.exec\(/g) || []).length
};
fs.writeFileSync(path.join(root, 'CENTRAL_APP_ROUTE_INVENTORY.json'), `${JSON.stringify(report, null, 2)}\n`);
console.log(JSON.stringify({
  centralRouteCount: report.centralRouteCount,
  directPrepareCallCount: report.directPrepareCallCount,
  directExecCallCount: report.directExecCallCount
}, null, 2));
