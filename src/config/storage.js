const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { projectRoot } = require('./env');

const uploadSetting = process.env.UPLOAD_DIR || './data/uploads';
const uploadDir = path.isAbsolute(uploadSetting) ? path.resolve(uploadSetting) : path.resolve(projectRoot, uploadSetting);
fs.mkdirSync(uploadDir, { recursive: true });

function categoryDirectory(category) {
  if (!/^[a-z0-9-]+$/i.test(String(category || ''))) throw new Error('Invalid private storage category');
  const directory = path.resolve(uploadDir, String(category));
  fs.mkdirSync(directory, { recursive: true, mode: 0o700 });
  return directory;
}

function legacyCategoryDirectory(category) {
  return path.resolve(projectRoot, 'data', String(category));
}

function validStorageKey(storageKey, extensions) {
  if (typeof storageKey !== 'string') return false;
  const suffix = extensions.map(extension => extension.replace(/^\./, '')).join('|');
  return new RegExp(`^[a-f0-9]{48}\\.(?:${suffix})$`, 'i').test(storageKey);
}

function safeStoredPath(category, storageKey, extensions) {
  if (!validStorageKey(storageKey, extensions)) return null;
  const directory = categoryDirectory(category);
  const resolved = path.resolve(directory, path.basename(storageKey));
  return resolved.startsWith(`${directory}${path.sep}`) ? resolved : null;
}

function existingStoredPath(category, storageKey, extensions) {
  const preferred = safeStoredPath(category, storageKey, extensions);
  if (preferred && fs.existsSync(preferred)) return preferred;
  if (!validStorageKey(storageKey, extensions)) return null;
  const legacyDir = legacyCategoryDirectory(category);
  const legacy = path.resolve(legacyDir, path.basename(storageKey));
  return legacy.startsWith(`${legacyDir}${path.sep}`) && fs.existsSync(legacy) ? legacy : null;
}

function writePrivateFile(category, buffer, extension) {
  if (!Buffer.isBuffer(buffer) || buffer.length === 0) throw new Error('Invalid upload content');
  if (!/^\.[a-z0-9]{1,10}$/i.test(extension)) throw new Error('Invalid upload extension');
  const directory = categoryDirectory(category);
  for (let attempt = 0; attempt < 10; attempt += 1) {
    const storageKey = `${crypto.randomBytes(24).toString('hex')}${extension.toLowerCase()}`;
    const target = path.resolve(directory, storageKey);
    if (!target.startsWith(`${directory}${path.sep}`)) throw new Error('Invalid upload path');
    try {
      fs.writeFileSync(target, buffer, { flag: 'wx', mode: 0o600 });
      return { storageKey, filePath: target };
    } catch (error) {
      if (error.code !== 'EEXIST') throw error;
    }
  }
  throw new Error('Unable to allocate private upload storage name');
}

module.exports = { uploadDir, categoryDirectory, legacyCategoryDirectory, validStorageKey, safeStoredPath, existingStoredPath, writePrivateFile };
