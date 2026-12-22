const fs = require('node:fs');
const fsp = require('node:fs/promises');
const path = require('node:path');

const STATIC_ROOTS = [
  { source: 'public', destination: '' },
  { source: 'INFINITY-CREATORS', destination: 'INFINITY-CREATORS' },
  { source: 'logo', destination: 'logo' }
];
const ROOT_FILES = ['sw.js', 'manifest.webmanifest'];
const FORBIDDEN_SEGMENTS = new Set([
  '.git', 'node_modules', 'data', 'uploads', 'private-uploads',
  'private-documents', 'customer-records', 'student-records',
  'certificates', 'backups', 'snapshots', 'logs', 'tmp', 'temp', '.cache'
]);
const FORBIDDEN_EXTENSIONS = new Set([
  '.db', '.sqlite', '.sqlite3', '.sqlitedb', '.db-wal', '.db-shm',
  '.sqlite-wal', '.sqlite-shm', '.pem', '.key', '.p12', '.pfx',
  '.jks', '.keystore', '.ppk', '.crt', '.cer', '.der', '.backup',
  '.dump', '.bak', '.log'
]);

function assertSafeRelativePath(relativePath) {
  const segments = relativePath.split(/[\\/]+/).filter(Boolean);
  if (!segments.length || segments.some(segment => segment === '..' || segment.startsWith('.'))) {
    throw new Error(`Refusing hidden or traversing static path: ${relativePath}`);
  }
  if (segments.some(segment => FORBIDDEN_SEGMENTS.has(segment.toLowerCase()))) {
    throw new Error(`Refusing sensitive directory in static source: ${relativePath}`);
  }
  const filename = segments[segments.length - 1];
  if (/^\.env(?:\.|$)/i.test(filename)) {
    throw new Error(`Refusing environment file in static source: ${relativePath}`);
  }
  if (FORBIDDEN_EXTENSIONS.has(path.extname(filename).toLowerCase())) {
    throw new Error(`Refusing sensitive file type in static source: ${relativePath}`);
  }
}

async function collectFiles(projectRoot) {
  const files = [];
  const outputPaths = new Set();

  async function addFile(sourcePath, relativeOutputPath) {
    const stat = await fsp.lstat(sourcePath);
    if (!stat.isFile()) throw new Error(`Static input must be a regular file: ${sourcePath}`);
    assertSafeRelativePath(relativeOutputPath);
    const key = relativeOutputPath.toLowerCase();
    if (outputPaths.has(key)) throw new Error(`Duplicate static output path: ${relativeOutputPath}`);
    outputPaths.add(key);
    files.push({ sourcePath, relativeOutputPath });
  }

  async function walk(sourceDirectory, destinationPrefix) {
    const directoryStat = await fsp.lstat(sourceDirectory);
    if (!directoryStat.isDirectory()) throw new Error(`Static input must be a regular directory: ${sourceDirectory}`);
    const entries = await fsp.readdir(sourceDirectory, { withFileTypes: true });
    for (const entry of entries) {
      const sourcePath = path.join(sourceDirectory, entry.name);
      const relativeOutputPath = path.join(destinationPrefix, entry.name);
      if (entry.isFile() && /\.md$/i.test(entry.name)) continue;
      assertSafeRelativePath(relativeOutputPath);
      if (entry.isSymbolicLink()) throw new Error(`Symbolic links are not allowed in static source: ${sourcePath}`);
      if (entry.isDirectory()) {
        await walk(sourcePath, relativeOutputPath);
      } else if (entry.isFile()) {
        await addFile(sourcePath, relativeOutputPath);
      } else {
        throw new Error(`Unsupported static input type: ${sourcePath}`);
      }
    }
  }

  for (const root of STATIC_ROOTS) {
    await walk(path.join(projectRoot, root.source), root.destination);
  }
  for (const filename of ROOT_FILES) {
    await addFile(path.join(projectRoot, filename), filename);
  }

  return files;
}

async function buildStaticSite({
  projectRoot = path.resolve(__dirname, '..'),
  outputDir = path.join(projectRoot, 'dist')
} = {}) {
  const resolvedRoot = path.resolve(projectRoot);
  const resolvedOutput = path.resolve(outputDir);
  const relativeOutput = path.relative(resolvedRoot, resolvedOutput);
  if (!relativeOutput || relativeOutput.startsWith('..') || path.isAbsolute(relativeOutput)) {
    throw new Error('Static output must be a child directory of the conversion project.');
  }

  for (const root of STATIC_ROOTS) {
    const sourceDirectory = path.resolve(resolvedRoot, root.source);
    const outputWithinSource = path.relative(sourceDirectory, resolvedOutput);
    const sourceWithinOutput = path.relative(resolvedOutput, sourceDirectory);
    if (
      outputWithinSource === '' ||
      (!outputWithinSource.startsWith('..') && !path.isAbsolute(outputWithinSource)) ||
      sourceWithinOutput === '' ||
      (!sourceWithinOutput.startsWith('..') && !path.isAbsolute(sourceWithinOutput))
    ) {
      throw new Error('Static output must not overlap a static source directory.');
    }
  }

  const files = await collectFiles(resolvedRoot);
  const outputParent = path.dirname(resolvedOutput);
  await fsp.mkdir(outputParent, { recursive: true });

  let stagingDirectory;
  let backupContainer;
  let backupDirectory;
  try {
    stagingDirectory = await fsp.mkdtemp(path.join(outputParent, '.netlify-static-build-'));
    for (const file of files) {
      const destinationPath = path.join(stagingDirectory, file.relativeOutputPath);
      const relativeDestination = path.relative(stagingDirectory, destinationPath);
      if (relativeDestination.startsWith('..') || path.isAbsolute(relativeDestination)) {
        throw new Error(`Static output path escaped its staging directory: ${file.relativeOutputPath}`);
      }
      await fsp.mkdir(path.dirname(destinationPath), { recursive: true });
      await fsp.copyFile(file.sourcePath, destinationPath, fs.constants.COPYFILE_EXCL);
    }

    try {
      await fsp.lstat(resolvedOutput);
      backupContainer = await fsp.mkdtemp(path.join(outputParent, '.netlify-static-backup-'));
      backupDirectory = path.join(backupContainer, path.basename(resolvedOutput));
      await fsp.rename(resolvedOutput, backupDirectory);
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
    }

    try {
      await fsp.rename(stagingDirectory, resolvedOutput);
      stagingDirectory = null;
    } catch (replaceError) {
      if (!backupDirectory) throw replaceError;
      try {
        await fsp.rename(backupDirectory, resolvedOutput);
        backupDirectory = null;
      } catch (restoreError) {
        backupContainer = null;
        throw new AggregateError(
          [replaceError, restoreError],
          `Static output replacement failed and the previous output could not be restored; it remains at ${backupDirectory}`
        );
      }
      throw replaceError;
    }

    if (backupContainer) {
      await fsp.rm(backupContainer, { recursive: true, force: true });
      backupContainer = null;
      backupDirectory = null;
    }
  } catch (error) {
    const cleanupPaths = [stagingDirectory, backupContainer].filter(Boolean);
    const cleanupErrors = [];
    for (const cleanupPath of cleanupPaths) {
      try {
        await fsp.rm(cleanupPath, { recursive: true, force: true });
      } catch (cleanupError) {
        cleanupErrors.push(cleanupError);
      }
    }
    if (cleanupErrors.length) {
      throw new AggregateError([error, ...cleanupErrors], 'Static site build failed and temporary directory cleanup was incomplete.');
    }
    throw error;
  }

  return { outputDir: resolvedOutput, fileCount: files.length };
}

if (require.main === module) {
  buildStaticSite()
    .then(({ outputDir, fileCount }) => {
      console.log(`Static site built at ${outputDir} (${fileCount} files).`);
    })
    .catch(error => {
      console.error(`Static site build failed: ${error.message}`);
      process.exitCode = 1;
    });
}

module.exports = { buildStaticSite };
