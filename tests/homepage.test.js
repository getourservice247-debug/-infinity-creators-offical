const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { Script } = require('node:vm');

const projectRoot = path.resolve(__dirname, '..');
const homepagePath = path.join(projectRoot, 'public', 'index.html');
const homepageJsPath = path.join(projectRoot, 'public', 'assets', 'js', 'homepage.js');
const homepageCssPath = path.join(projectRoot, 'public', 'assets', 'css', 'homepage.css');
const testDataPath = path.join(os.tmpdir(), `infinity-homepage-${process.pid}.db`);
const testUploadPath = path.join(os.tmpdir(), `infinity-homepage-uploads-${process.pid}`);
process.env.NODE_ENV = 'test';
process.env.APP_URL = 'http://127.0.0.1:0';
process.env.DATABASE_PATH = testDataPath;
process.env.UPLOAD_DIR = testUploadPath;

const app = require('../src/app');
const { db } = require('../src/db/database');

test('homepage exposes all platform divisions and existing primary destinations', () => {
  const html = fs.readFileSync(homepagePath, 'utf8');
  const divisionCount = (html.match(/data-division\b/g) || []).length;
  assert.equal(divisionCount, 12);

  for (const route of [
    '/verify',
    '/INFINITY-CREATORS/divisions/academy/index.html',
    '/register',
    '/members',
    '/INFINITY-CREATORS/departments.html',
    '/admin',
    '/support',
    '/services',
    '/ai-assistant',
    '/login',
    '/account'
  ]) {
    assert.ok(html.includes(`href="${route}"`), `homepage should link to ${route}`);
  }

  assert.equal((html.match(/class="quick-link"/g) || []).length, 8);
  assert.ok(html.includes('id="platform-search"'));
  assert.ok(html.includes('id="search-results"'));
  assert.ok(html.includes('id="workspace-status"'));
});

test('PWA manifest and service worker use existing public entry paths', () => {
  const manifest = JSON.parse(fs.readFileSync(path.join(projectRoot, 'manifest.webmanifest'), 'utf8'));
  assert.equal(manifest.start_url, './index.html');
  assert.equal(fs.existsSync(path.join(projectRoot, 'public', 'index.html')), true);
  const serviceWorker = fs.readFileSync(path.join(projectRoot, 'sw.js'), 'utf8');
  assert.match(serviceWorker, /['"]\.\/index\.html['"]/);
  assert.doesNotMatch(serviceWorker, /main%20file|main file/);
});

test('homepage scripts parse and public search uses published catalogue APIs only', () => {
  const script = fs.readFileSync(homepageJsPath, 'utf8');
  assert.doesNotThrow(() => new Script(script));
  assert.ok(script.includes("fetch('/api/auth/me'"));
  assert.ok(script.includes("fetch('/api/academy/courses'"));
  assert.ok(script.includes("fetch('/api/creative/catalogue'"));
  assert.ok(script.includes("event.key === 'Escape' && !searchResults.hidden"));
  assert.ok(!script.includes('localStorage'));
  assert.ok(!script.includes('sessionStorage'));

  const css = fs.readFileSync(homepageCssPath, 'utf8');
  assert.ok(css.includes(':focus-visible'));
  assert.ok(css.includes('prefers-reduced-motion'));
  assert.ok(css.includes('@media (max-width: 560px)'));
  const applicationCss = fs.readFileSync(path.join(projectRoot, 'public', 'assets', 'css', 'styles.css'), 'utf8');
  assert.match(applicationCss, /#adminDashboard\[hidden\]\s*\{\s*display:\s*none\s*!important;/);
});

test('homepage and every linked local destination serve publicly without granting private API access', async () => {
  const server = app.listen(0);
  await new Promise(resolve => server.once('listening', resolve));
  const origin = `http://127.0.0.1:${server.address().port}`;
  try {
    const response = await fetch(`${origin}/`);
    assert.equal(response.status, 200);
    assert.ok(response.headers.get('content-security-policy'));
    assert.ok(!response.headers.get('content-security-policy').includes('upgrade-insecure-requests'));
    const html = await response.text();
    const paths = [...new Set([
      ...[...html.matchAll(/href="(\/[^"#?]*)/g)].map(match => match[1]),
      ...[...html.matchAll(/src="(\/[^"#?]*)/g)].map(match => match[1])
    ])];
    assert.ok(paths.length > 10);
    for (const route of paths) {
      const target = await fetch(`${origin}${route}`);
      assert.equal(target.status, 200, `${route} should be a valid homepage destination or asset`);
    }

    for (const route of ['/api/auth/me', '/api/admin/me', '/api/admin/owner-setup', '/api/dashboard']) {
      const protectedResponse = await fetch(`${origin}${route}`);
      assert.equal(protectedResponse.status, 401, `${route} must remain protected for visitors`);
    }
  } finally {
    await new Promise(resolve => server.close(resolve));
    db.close();
    for (const suffix of ['', '-wal', '-shm']) {
      fs.rmSync(`${testDataPath}${suffix}`, { force: true });
    }
    fs.rmSync(testUploadPath, { recursive: true, force: true });
  }
});
