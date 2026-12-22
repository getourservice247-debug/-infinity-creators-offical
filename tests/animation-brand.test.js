const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { Script } = require('node:vm');

const projectRoot = path.resolve(__dirname, '..');
const testDataPath = path.join(os.tmpdir(), `infinity-animation-brand-${process.pid}.db`);
const testUploadPath = path.join(os.tmpdir(), `infinity-animation-brand-uploads-${process.pid}`);
process.env.NODE_ENV = 'test';
process.env.APP_URL = 'http://127.0.0.1:0';
process.env.DATABASE_PATH = testDataPath;
process.env.UPLOAD_DIR = testUploadPath;

const app = require('../src/app');
const { db } = require('../src/db/database');

function collectHtmlFiles() {
  const files = [];
  for (const directory of ['public', 'INFINITY-CREATORS']) {
    const root = path.join(projectRoot, directory);
    function walk(current) {
      for (const entry of fs.readdirSync(current, { withFileTypes: true })) {
        const target = path.join(current, entry.name);
        if (entry.isDirectory()) walk(target);
        else if (entry.isFile() && entry.name.toLowerCase().endsWith('.html')) files.push(target);
      }
    }
    walk(root);
  }
  return files;
}

test('all platform HTML pages load shared motion and official-logo assets', () => {
  const files = collectHtmlFiles();
  assert.equal(files.length, 58, `expected all 58 Express-served platform HTML pages, found ${files.length}`);

  for (const file of files) {
    const html = fs.readFileSync(file, 'utf8');
    assert.ok(html.includes('/assets/css/motion-system.css'), `${path.relative(projectRoot, file)} needs motion CSS`);
    assert.ok(html.includes('/assets/js/motion-system.js'), `${path.relative(projectRoot, file)} needs motion JavaScript`);
    assert.ok(html.includes('/logo/logo.png'), `${path.relative(projectRoot, file)} needs the official logo or favicon`);
    const logoImages = html.match(/<img\b[^>]*>/gis) || [];
    for (const image of logoImages.filter(tag => tag.includes('/logo/logo.png'))) {
      assert.doesNotMatch(image, /object-fit\s*:\s*cover|border-radius\s*:\s*50%/i, `${path.relative(projectRoot, file)} crops the official logo`);
    }
  }

  const searchableRoots = ['public', 'INFINITY-CREATORS', 'src'];
  const sourceFiles = [];
  for (const directory of searchableRoots) {
    const root = path.join(projectRoot, directory);
    if (!fs.existsSync(root)) continue;
    function walk(current) {
      for (const entry of fs.readdirSync(current, { withFileTypes: true })) {
        const target = path.join(current, entry.name);
        if (entry.isDirectory()) walk(target);
        else if (/\.(html|css|js|json|webmanifest)$/i.test(entry.name)) sourceFiles.push(target);
      }
    }
    walk(root);
  }
  sourceFiles.push(path.join(projectRoot, 'manifest.webmanifest'), path.join(projectRoot, 'sw.js'));
  const oldLogoReference = /Infinity(?:%20| )Creators(?:%20| )Logo(?:%20| )?(?:Transparent)?\.png|(?:src|href)\s*=\s*["'](?:\.\/)?(?:images\/)?logo\.png|data:image\/png;base64/i;
  for (const file of sourceFiles) {
    assert.doesNotMatch(fs.readFileSync(file, 'utf8'), oldLogoReference, `${path.relative(projectRoot, file)} retains a legacy logo reference`);
  }
});

test('official logo, motion assets, manifest icon and routed pages are served', async () => {
  const motionScript = fs.readFileSync(path.join(projectRoot, 'public', 'assets', 'js', 'motion-system.js'), 'utf8');
  assert.doesNotThrow(() => new Script(motionScript));
  const motionCss = fs.readFileSync(path.join(projectRoot, 'public', 'assets', 'css', 'motion-system.css'), 'utf8');
  assert.match(motionCss, /prefers-reduced-motion:\s*reduce/);
  assert.match(motionCss, /animation:\s*none\s*!important/);

  const manifest = JSON.parse(fs.readFileSync(path.join(projectRoot, 'manifest.webmanifest'), 'utf8'));
  assert.equal(manifest.icons[0].src, '/logo/logo.png');

  const server = app.listen(0);
  await new Promise(resolve => server.once('listening', resolve));
  const origin = `http://127.0.0.1:${server.address().port}`;
  try {
    const logoResponse = await fetch(`${origin}/logo/logo.png`);
    assert.equal(logoResponse.status, 200);
    assert.match(logoResponse.headers.get('content-type'), /image\/png/);
    const logo = Buffer.from(await logoResponse.arrayBuffer());
    assert.deepEqual([...logo.subarray(0, 8)], [137, 80, 78, 71, 13, 10, 26, 10]);
    assert.equal(logo.readUInt32BE(16), 461);
    assert.equal(logo.readUInt32BE(20), 461);

    for (const route of ['/assets/css/motion-system.css', '/assets/js/motion-system.js']) {
      const response = await fetch(`${origin}${route}`);
      assert.equal(response.status, 200, `${route} should be served`);
    }

    for (const route of ['/login', '/register']) {
      const response = await fetch(`${origin}${route}`);
      const html = await response.text();
      assert.equal(response.status, 200);
      assert.ok(html.includes('/INFINITY-CREATORS/shared/css/global.css'), `${route} should load the shared header styles`);
      assert.ok(html.includes('/INFINITY-CREATORS/shared/js/common.js'), `${route} should load the shared logo header`);
    }

    for (const route of ['/INFINITY-CREATORS/shared/css/global.css', '/INFINITY-CREATORS/shared/js/common.js']) {
      const response = await fetch(`${origin}${route}`);
      assert.equal(response.status, 200, `${route} should be served for account pages`);
    }

    for (const route of ['/login', '/admin', '/INFINITY-CREATORS/index.html', '/']) {
      const response = await fetch(`${origin}${route}`);
      assert.equal(response.status, 200, `${route} should load`);
      const html = await response.text();
      assert.ok(html.includes('/assets/css/motion-system.css'), `${route} should load shared motion styles`);
      assert.ok(html.includes('/assets/js/motion-system.js'), `${route} should load shared motion behavior`);
      assert.ok(html.includes('/logo/logo.png'), `${route} should reference the official logo`);
    }

    const manifestResponse = await fetch(`${origin}/manifest.webmanifest`);
    assert.equal(manifestResponse.status, 200);
    assert.equal((await manifestResponse.json()).icons[0].src, '/logo/logo.png');
  } finally {
    await new Promise(resolve => server.close(resolve));
    db.close();
    for (const suffix of ['', '-wal', '-shm']) fs.rmSync(`${testDataPath}${suffix}`, { force: true });
    fs.rmSync(testUploadPath, { recursive: true, force: true });
  }
});
