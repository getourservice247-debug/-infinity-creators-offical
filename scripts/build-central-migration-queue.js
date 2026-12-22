const fs = require('node:fs');
const path = require('node:path');

const root = path.resolve(__dirname, '..');
const file = path.join(root, 'src', 'app.js');
const text = fs.readFileSync(file, 'utf8');
const lines = text.split(/\r?\n/);

const groups = [
  ['public-verification', /\/api\/(?:categories|stats|public\/recent|verify|public\/profile)/i],
  ['authentication', /\/api\/(?:auth|recipient\/(?:login|register|me|logout)|admin\/login|admin\/logout)/i],
  ['profiles-workspace', /\/api\/(?:profiles|admin\/profiles|workspace)/i],
  ['academy', /\/api\/(?:academy|admin\/academy)/i],
  ['appointments', /\/api\/(?:appointments|admin\/appointments)/i],
  ['orders-crm', /\/api\/(?:crm|admin\/crm|recipient\/crm|workspace)/i],
  ['creative-services', /\/api\/(?:creative|admin\/creative|recipient\/creative|services)/i],
  ['finance-accounting', /\/api\/(?:admin\/finance|finance)/i],
  ['organization-hr', /\/api\/(?:organization|admin\/organization)/i],
  ['support', /\/api\/(?:support|admin\/support|recipient\/support)/i],
  ['analytics', /\/api\/(?:admin\/analytics|analytics)/i],
  ['ai', /\/api\/(?:ai|admin\/ai)/i],
  ['documents-certificates', /\/api\/(?:documents|admin\/documents|recipient\/documents|verify)/i],
  ['admin-management', /\/api\/admin\//i]
];

const routes = [];
for (let index = 0; index < lines.length; index += 1) {
  const match = /\bapp\.(get|post|put|patch|delete)\s*\(\s*(\[[^\]]*\]|['"][^'"]+['"])/i.exec(lines[index]);
  if (!match) continue;
  const target = match[2].replace(/\s+/g, '');
  let group = 'other-central';
  for (const [name, pattern] of groups) {
    if (pattern.test(target)) {
      group = name;
      break;
    }
  }
  routes.push({ line: index + 1, method: match[1].toUpperCase(), target, group });
}

const groupCounts = {};
for (const route of routes) groupCounts[route.group] = (groupCounts[route.group] || 0) + 1;
const exactPrepare = (text.match(/db\.prepare\(/g) || []).length;
const exactExec = (text.match(/db\.exec\(/g) || []).length;
const report = {
  generatedAt: new Date().toISOString(),
  liveDataRead: false,
  routeDeclarationCount: routes.length,
  exactPrepare,
  exactExec,
  exactTotal: exactPrepare + exactExec,
  groupCounts,
  routes
};
fs.writeFileSync(path.join(root, 'CENTRAL_APP_MIGRATION_QUEUE.json'), `${JSON.stringify(report, null, 2)}\n`);
console.log(JSON.stringify(report, null, 2));
