const fs = require('node:fs');
const path = require('node:path');

const root = path.resolve(__dirname, '..');
const configPath = path.join(root, 'netlify.toml');
const config = fs.readFileSync(configPath, 'utf8');
const serverPath = path.join(root, 'netlify', 'server', 'index.js');
const scheduledPath = path.join(root, 'netlify', 'functions', 'scheduled-jobs.js');

const checks = [
  ['publish=dist', /\bpublish\s*=\s*"dist"/.test(config)],
  ['static build command', /\bcommand\s*=\s*"npm run build:static"/.test(config)],
  ['functions directory', /\bdirectory\s*=\s*"netlify\/functions"/.test(config)],
  ['Netlify server small instance', /\[server\][\s\S]*size\s*=\s*"small"/.test(config)],
  ['Netlify server CMH region', /\[server\][\s\S]*region\s*=\s*"cmh"/.test(config)],
  ['Netlify server entry exists', fs.existsSync(serverPath)],
  ['scheduled jobs function exists', fs.existsSync(scheduledPath)]
];
const failed = checks.filter(([, ok]) => !ok);
for (const [name, ok] of checks) console.log(`${ok ? 'PASS' : 'FAIL'} ${name}`);
if (failed.length) process.exitCode = 1;
