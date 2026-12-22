class PGlitePool {
  constructor(pglite) {
    if (!pglite || typeof pglite.query !== 'function') {
      throw new TypeError('PGlitePool requires a PGlite instance');
    }
    this.pglite = pglite;
  }

  async query(sql, values = []) {
    const result = await this.pglite.query(sql, values);
    return {
      rows: result.rows || [],
      rowCount: result.rows?.length || 0,
      fields: result.fields || []
    };
  }

  async connect() {
    const pool = this;
    return {
      async query(sql, values = []) {
        return pool.query(sql, values);
      },
      release() {}
    };
  }

  async end() {}
}

module.exports = { PGlitePool };
