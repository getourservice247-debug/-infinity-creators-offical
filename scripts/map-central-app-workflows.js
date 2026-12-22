const fs = require('node:fs');
const path = require('node:path');

const root = path.resolve(__dirname, '..');
const file = path.join(root, 'src', 'app.js');
const text = fs.readFileSync(file, 'utf8');
const lines = text.split(/\r?\n/);

const patterns = [
  ['authentication-and-sessions', /auth|login|logout|session|csrf|password reset|lockout/i],
  ['profiles-and-members', /profiles?|unified_identity|membership/i],
  ['documents-and-certificates', /document|certificate|credential|verify|verification/i],
  ['academy', /academy|course|lesson|exam|assignment|certificate/i],
  ['appointments', /appointment/i],
  ['organization-and-hr', /organization|department|employee|leave|staff/i],
  ['finance-and-accounting', /finance|invoice|payment|refund|budget|payroll|journal|account/i],
  ['crm-and-orders', /crm|order|quotation|project|delivery/i],
  ['support', /support|ticket|complaint|sla/i],
  ['analytics', /analytics|report|schedule/i],
  ['creative-services', /creative|service_package|service_project|quality|revision/i],
  ['public-search-and-pages', /profiles|public|search|verify|health/i],
  ['ai', /ai_|assistant|conversation|knowledge/i]
];

const workflowMap = {};
for (const [name] of patterns) workflowMap[name] = { prepareLocations: [], execLocations: [], routeLines: [] };

for (let index = 0; index < lines.length; index += 1) {
  const line = lines[index];
  if (/db\.prepare\(/.test(line)) {
    for (const [name, pattern] of patterns) {
      const neighborhood = lines.slice(Math.max(0, index - 25), Math.min(lines.length, index + 26)).join('\n');
      if (pattern.test(neighborhood)) {
        workflowMap[name].prepareLocations.push(index + 1);
        break;
      }
    }
  }
  if (/db\.exec\(/.test(line)) {
    for (const [name, pattern] of patterns) {
      const neighborhood = lines.slice(Math.max(0, index - 25), Math.min(lines.length, index + 26)).join('\n');
      if (pattern.test(neighborhood)) {
        workflowMap[name].execLocations.push(index + 1);
        break;
      }
    }
  }
  const routeMatch = /\bapp\.(get|post|put|patch|delete)\s*\(/.exec(line);
  if (routeMatch) {
    const neighborhood = line;
    for (const [name, pattern] of patterns) {
      if (pattern.test(neighborhood)) {
        workflowMap[name].routeLines.push(index + 1);
        break;
      }
    }
  }
}

const exactPrepare = (text.match(/db\.prepare\(/g) || []).length;
const exactExec = (text.match(/db\.exec\(/g) || []).length;
const report = {
  generatedAt: new Date().toISOString(),
  liveDataRead: false,
  source: 'src/app.js',
  exactPrepare,
  exactExec,
  exactTotal: exactPrepare + exactExec,
  workflows: workflowMap
};
fs.writeFileSync(path.join(root, 'CENTRAL_APP_WORKFLOW_MAP.json'), `${JSON.stringify(report, null, 2)}\n`);
console.log(JSON.stringify({ exactPrepare, exactExec, exactTotal: exactPrepare + exactExec }, null, 2));
