const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { PrivateStorageInterface } = require('./interface');

class LocalPrivateStorage extends PrivateStorageInterface {
  constructor({ rootDir }) {
    super();
    if (!path.isAbsolute(rootDir)) throw new Error('LocalPrivateStorage requires an absolute root directory');
    this.rootDir = path.resolve(rootDir);
    fs.mkdirSync(this.rootDir, { recursive: true, mode: 0o700 });
  }

  safeKey(category, key) {
    if (!/^[a-z0-9-]+$/i.test(String(category || ''))) throw new Error('Invalid storage category');
    if (!/^[a-zA-Z0-9._-]+$/.test(String(key || ''))) throw new Error('Invalid storage key');
    const directory = path.resolve(this.rootDir, category);
    const target = path.resolve(directory, path.basename(key));
    if (!target.startsWith(`${directory}${path.sep}`)) throw new Error('Invalid storage path');
    return { directory, target };
  }

  async put({ category, buffer, extension, key }) {
    if (!Buffer.isBuffer(buffer) || buffer.length === 0) throw new Error('Invalid upload content');
    if (!/^\.[a-z0-9]{1,10}$/i.test(extension)) throw new Error('Invalid upload extension');
    const directory = path.resolve(this.rootDir, category);
    fs.mkdirSync(directory, { recursive: true, mode: 0o700 });
    const storageKey = key || `${crypto.randomBytes(24).toString('hex')}${extension.toLowerCase()}`;
    const { target } = this.safeKey(category, storageKey);
    await fs.promises.writeFile(target, buffer, { flag: 'wx', mode: 0o600 });
    return { storageKey, filePath: target };
  }

  async get({ category, storageKey }) {
    const { target } = this.safeKey(category, storageKey);
    if (!fs.existsSync(target)) return null;
    return fs.promises.readFile(target);
  }

  async exists({ category, storageKey }) {
    const { target } = this.safeKey(category, storageKey);
    return fs.existsSync(target);
  }

  async remove({ category, storageKey }) {
    const { target } = this.safeKey(category, storageKey);
    await fs.promises.unlink(target).catch(error => {
      if (error.code !== 'ENOENT') throw error;
    });
  }

  async openStream({ category, storageKey }) {
    const { target } = this.safeKey(category, storageKey);
    if (!fs.existsSync(target)) return null;
    return fs.createReadStream(target);
  }
}

module.exports = { LocalPrivateStorage };
