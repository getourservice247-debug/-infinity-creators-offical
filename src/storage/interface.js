class PrivateStorageInterface {
  async put() { throw new Error('PrivateStorageInterface.put() is not implemented'); }
  async get() { throw new Error('PrivateStorageInterface.get() is not implemented'); }
  async exists() { throw new Error('PrivateStorageInterface.exists() is not implemented'); }
  async remove() { throw new Error('PrivateStorageInterface.remove() is not implemented'); }
  async openStream() { throw new Error('PrivateStorageInterface.openStream() is not implemented'); }
}

module.exports = { PrivateStorageInterface };
