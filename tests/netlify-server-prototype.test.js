const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { createPrototypeApp } = require('../netlify/server/index');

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

test('Netlify build and scheduled-job configuration are prepared', () => {
  const root = path.resolve(__dirname, '..');
  const config = fs.readFileSync(path.join(root, 'netlify.toml'), 'utf8');
  assert.match(config, /command\s*=\s*"npm run build:static"/);
  assert.match(config, /publish\s*=\s*"dist"/);
  assert.match(config, /directory\s*=\s*"netlify\/functions"/);
  assert.match(config, /\[server\][\s\S]*size\s*=\s*"small"/);
  assert.match(config, /\[server\][\s\S]*region\s*=\s*"cmh"/);
  assert.ok(fs.existsSync(path.join(root, 'netlify', 'server', 'index.js')));
  const scheduled = fs.readFileSync(path.join(root, 'netlify', 'functions', 'scheduled-jobs.js'), 'utf8');
  assert.match(scheduled, /exports\.config/);
  assert.match(scheduled, /schedule:\s*"@hourly"/);
});
