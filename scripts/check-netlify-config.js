const fs = require('node:fs');
const path = require('node:path');

const root = path.resolve(__dirname, '..');
const configPath = path.join(root, 'netlify.toml');
const config = fs.readFileSync(configPath, 'utf8');
const serverDirectory = path.join(root, 'netlify', 'server');
const serverAdapterPath = path.join(root, 'netlify', 'server-adapter.js');
const expressServerPath = path.join(root, 'src', 'server.js');
const expressAppPath = path.join(root, 'src', 'app.js');
const scheduledPath = path.join(root, 'netlify', 'functions', 'scheduled-jobs.js');
const disabledFunctionsPath = path.join(root, 'netlify', 'static-only-functions');
const serverEntryNames = ['index.ts', 'index.mts', 'index.js', 'index.mjs'];

function containsFunctionSource(directory) {
  if (!fs.existsSync(directory)) return false;
  return fs.readdirSync(directory, { withFileTypes: true }).some(entry => {
    const target = path.join(directory, entry.name);
    if (entry.isDirectory()) return containsFunctionSource(target);
    return /\.(?:c|m)?js$/i.test(entry.name);
  });
}

const checks = [
  ['publish=dist', /\bpublish\s*=\s*"dist"/.test(config)],
  ['static build command', /\bcommand\s*=\s*"npm run build:static"/.test(config)],
  ['Netlify Server startup disabled', !/^\s*\[server\]\s*$/m.test(config)],
  ['Netlify dev backend startup disabled', !/^\s*\[dev\]\s*$/m.test(config)],
  ['recognized Netlify Server entry files absent', serverEntryNames.every(name => !fs.existsSync(path.join(serverDirectory, name)))],
  ['Netlify functions point to static-only directory', /\[functions\][\s\S]*?\bdirectory\s*=\s*"netlify\/static-only-functions"/.test(config)],
  ['static-only functions directory contains no handlers', fs.existsSync(disabledFunctionsPath) && !containsFunctionSource(disabledFunctionsPath)],
  ['page route rewrites do not redirect API paths to HTML', !/from\s*=\s*"\/api(?:\/|\*)[\s\S]*?to\s*=\s*"[^"]+\.html"/.test(config)],
  ['Netlify adapter source preserved outside the auto-detected directory', fs.existsSync(serverAdapterPath)],
  ['Express backend source preserved', fs.existsSync(expressServerPath) && fs.existsSync(expressAppPath)],
  ['scheduled-job source preserved but not deployed', fs.existsSync(scheduledPath)]
];
const failed = checks.filter(([, ok]) => !ok);
for (const [name, ok] of checks) console.log(`${ok ? 'PASS' : 'FAIL'} ${name}`);
if (failed.length) process.exitCode = 1;
