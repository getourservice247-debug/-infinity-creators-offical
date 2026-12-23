const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { buildStaticSite } = require('../scripts/build-static-site');

async function createProjectRoot() {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'ic-static-build-'));
  await Promise.all([
    fs.mkdir(path.join(root, 'public', 'assets'), { recursive: true }),
    fs.mkdir(path.join(root, 'INFINITY-CREATORS', 'divisions', 'registration'), { recursive: true }),
    fs.mkdir(path.join(root, 'logo'), { recursive: true }),
    fs.mkdir(path.join(root, 'REGISTRATION'), { recursive: true }),
    fs.mkdir(path.join(root, 'data'), { recursive: true }),
    fs.mkdir(path.join(root, 'netlify', 'server'), { recursive: true })
  ]);
  await Promise.all([
    fs.writeFile(path.join(root, 'public', 'index.html'), '<main>public</main>'),
    fs.writeFile(path.join(root, 'public', 'assets', 'app.js'), 'window.app = true;'),
    fs.writeFile(path.join(root, 'INFINITY-CREATORS', 'divisions', 'registration', 'index.html'), '<main>registration</main>'),
    fs.writeFile(path.join(root, 'INFINITY-CREATORS', 'README.md'), 'not a page'),
    fs.writeFile(path.join(root, 'logo', 'logo.png'), 'logo'),
    fs.writeFile(path.join(root, 'REGISTRATION', 'legacy.html'), '<main>legacy</main>'),
    fs.writeFile(path.join(root, 'data', 'private.db'), 'not a real database'),
    fs.writeFile(path.join(root, 'netlify', 'server', 'index.js'), 'module.exports = {};'),
    fs.writeFile(path.join(root, 'sw.js'), 'self.skipWaiting();'),
    fs.writeFile(path.join(root, 'manifest.webmanifest'), '{"name":"test"}'),
    fs.writeFile(path.join(root, 'src.js'), 'must not publish')
  ]);
  return root;
}

test('static builder publishes only active frontend roots and required root assets', async t => {
  const root = await createProjectRoot();
  t.after(() => fs.rm(root, { recursive: true, force: true }));

  const result = await buildStaticSite({ projectRoot: root });
  const output = result.outputDir;

  assert.equal(result.fileCount, 6);
  assert.equal(await fs.readFile(path.join(output, 'index.html'), 'utf8'), '<main>public</main>');
  assert.equal(await fs.readFile(path.join(output, 'INFINITY-CREATORS', 'divisions', 'registration', 'index.html'), 'utf8'), '<main>registration</main>');
  assert.equal(await fs.readFile(path.join(output, 'logo', 'logo.png'), 'utf8'), 'logo');
  assert.equal(await fs.readFile(path.join(output, 'sw.js'), 'utf8'), 'self.skipWaiting();');
  await assert.rejects(fs.access(path.join(output, 'REGISTRATION')));
  await assert.rejects(fs.access(path.join(output, 'data')));
  await assert.rejects(fs.access(path.join(output, 'netlify')));
  await assert.rejects(fs.access(path.join(output, 'INFINITY-CREATORS', 'README.md')));
  await assert.rejects(fs.access(path.join(output, 'src.js')));
});

test('static builder rejects sensitive files inside an otherwise served root', async t => {
  const root = await createProjectRoot();
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  await fs.writeFile(path.join(root, 'public', 'private.db'), 'not a real database');

  await assert.rejects(
    buildStaticSite({ projectRoot: root }),
    /Refusing sensitive file type/
  );
  await assert.rejects(fs.access(path.join(root, 'dist')));
});

test('static builder replaces existing output with the newly built website', async t => {
  const root = await createProjectRoot();
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const output = path.join(root, 'dist');
  await fs.mkdir(output);
  await fs.writeFile(path.join(output, 'keep.txt'), 'preserve');
  await fs.writeFile(path.join(output, 'obsolete.html'), 'old content');
  await fs.writeFile(path.join(root, 'public', 'new-page.html'), '<main>new page</main>');

  const result = await buildStaticSite({ projectRoot: root, outputDir: output });

  assert.equal(result.fileCount, 7);
  assert.equal(await fs.readFile(path.join(output, 'new-page.html'), 'utf8'), '<main>new page</main>');
  assert.equal(await fs.readFile(path.join(output, 'index.html'), 'utf8'), '<main>public</main>');
  await assert.rejects(fs.access(path.join(output, 'keep.txt')));
  await assert.rejects(fs.access(path.join(output, 'obsolete.html')));
  const leftovers = (await fs.readdir(root)).filter(name => name.startsWith('.netlify-static-backup-'));
  assert.deepEqual(leftovers, []);
});

test('static builder restores existing output when installing the staged replacement fails', async t => {
  const root = await createProjectRoot();
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const output = path.join(root, 'dist');
  await fs.mkdir(output);
  await fs.writeFile(path.join(output, 'keep.txt'), 'preserve');

  const originalRename = fs.rename;
  let failedReplacement = false;
  fs.rename = async (source, destination) => {
    if (!failedReplacement && destination === output && path.basename(source).startsWith('.netlify-static-build-')) {
      failedReplacement = true;
      const error = new Error('simulated replacement failure');
      error.code = 'EIO';
      throw error;
    }
    return originalRename(source, destination);
  };
  try {
    await assert.rejects(
      buildStaticSite({ projectRoot: root, outputDir: output }),
      /simulated replacement failure/
    );
  } finally {
    fs.rename = originalRename;
  }

  assert.equal(await fs.readFile(path.join(output, 'keep.txt'), 'utf8'), 'preserve');
  await assert.rejects(fs.access(path.join(output, 'index.html')));
  const leftovers = (await fs.readdir(root)).filter(name =>
    name.startsWith('.netlify-static-build-') || name.startsWith('.netlify-static-backup-')
  );
  assert.deepEqual(leftovers, []);
});
