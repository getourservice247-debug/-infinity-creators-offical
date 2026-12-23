const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { createPrototypeApp } = require('../netlify/server-adapter');

test('synthetic Netlify Server prototype exposes no live data and no database', async () => {
  const app = createPrototypeApp();
  const server = app.listen(0);
  await new Promise(resolve => server.once('listening', resolve));
  const address = server.address();
  try {
    const response = await fetch(`http://127.0.0.1:${address.port}/__migration__/health`);
    assert.equal(response.status, 200);
    const body = await response.json();
    assert.equal(body.liveData, false);
    assert.equal(body.database, 'not-connected');
  } finally {
    await new Promise(resolve => server.close(resolve));
  }
});

test('Netlify configuration deploys static files without starting backend services', () => {
  const root = path.resolve(__dirname, '..');
  const config = fs.readFileSync(path.join(root, 'netlify.toml'), 'utf8');
  assert.match(config, /command\s*=\s*"npm run build:static"/);
  assert.match(config, /publish\s*=\s*"dist"/);
  assert.match(config, /directory\s*=\s*"netlify\/static-only-functions"/);
  assert.doesNotMatch(config, /^\s*\[server\]\s*$/m);
  assert.doesNotMatch(config, /^\s*\[dev\]\s*$/m);
  assert.match(config, /from\s*=\s*"\/verify\/\*"\s*\n\s*to\s*=\s*"\/verify\.html"\s*\n\s*status\s*=\s*200/);
  assert.match(config, /from\s*=\s*"\/dashboard"\s*\n\s*to\s*=\s*"\/unified-dashboard\.html"\s*\n\s*status\s*=\s*200/);
  assert.match(config, /from\s*=\s*"\/notifications"\s*\n\s*to\s*=\s*"\/customer-experience\.html"\s*\n\s*status\s*=\s*200/);
  assert.doesNotMatch(config, /from\s*=\s*"\/api(?:\/|\*)/);
  const serverDirectory = path.join(root, 'netlify', 'server');
  for (const entryName of ['index.ts', 'index.mts', 'index.js', 'index.mjs']) {
    assert.equal(fs.existsSync(path.join(serverDirectory, entryName)), false, `${entryName} must not activate Netlify Server`);
  }
  assert.ok(fs.existsSync(path.join(root, 'netlify', 'server-adapter.js')));
  assert.ok(fs.existsSync(path.join(root, 'src', 'server.js')));
  assert.ok(fs.existsSync(path.join(root, 'src', 'app.js')));
  const scheduled = fs.readFileSync(path.join(root, 'netlify', 'functions', 'scheduled-jobs.js'), 'utf8');
  assert.match(scheduled, /exports\.config/);
  assert.match(scheduled, /schedule:\s*"@hourly"/);
});
