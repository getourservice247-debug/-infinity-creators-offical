const crypto = require('node:crypto');
const { Readable } = require('node:stream');
const { PrivateStorageInterface } = require('./interface');

class MemoryPrivateStorage extends PrivateStorageInterface {
  constructor() {
    super();
    this.objects = new Map();
  }

  key(category, storageKey) {
    return `${category}/${storageKey}`;
  }

  async put({ category, buffer, extension, key }) {
    if (!Buffer.isBuffer(buffer) || buffer.length === 0) throw new Error('Invalid upload content');
    if (!/^\.[a-z0-9]{1,10}$/i.test(extension)) throw new Error('Invalid upload extension');
    const storageKey = key || `synthetic-${crypto.randomBytes(12).toString('hex')}${extension.toLowerCase()}`;
    this.objects.set(this.key(category, storageKey), Buffer.from(buffer));
    return { storageKey, filePath: null };
  }

  async get({ category, storageKey }) {
    return this.objects.get(this.key(category, storageKey)) || null;
  }

  async exists({ category, storageKey }) {
    return this.objects.has(this.key(category, storageKey));
  }

  async remove({ category, storageKey }) {
    this.objects.delete(this.key(category, storageKey));
  }

  async openStream({ category, storageKey }) {
    const value = await this.get({ category, storageKey });
    return value ? Readable.from(value) : null;
  }
}

module.exports = { MemoryPrivateStorage };
