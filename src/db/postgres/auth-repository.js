const crypto = require('node:crypto');

function hashSessionId(id) {
  return crypto.createHash('sha256').update(String(id)).digest('hex');
}

class PostgreSqlAuthRepository {
  constructor(database) {
    if (!database || typeof database.query !== 'function' || typeof database.transaction !== 'function') {
      throw new TypeError('PostgreSQL auth repository requires an async PostgreSQL database');
    }
    this.database = database;
  }

  async findRecipientById(recipientId) {
    const result = await this.database.query(
      'SELECT id, full_name, email, account_status FROM recipients WHERE id = $1',
      [recipientId]
    );
    return result.rows[0] || null;
  }

  async createSession({ userType, userId }) {
    if (!['recipient', 'admin'].includes(userType)) throw new Error('Invalid session user type');
    const id = crypto.randomBytes(32).toString('hex');
    const csrfToken = crypto.randomBytes(24).toString('base64url');
    const expiresAt = new Date(Date.now() + 8 * 60 * 60 * 1000).toISOString();
    await this.database.query(`
      INSERT INTO sessions (session_id_hash,user_type,user_id,csrf_token,expires_at)
      VALUES ($1,$2,$3,$4,$5)
    `, [hashSessionId(id), userType, userId, csrfToken, expiresAt]);
    return { id, csrfToken, expiresAt };
  }

  async sessionFromId(id) {
    if (!id) return null;
    const result = await this.database.query(`
      SELECT user_type,user_id,csrf_token,expires_at
      FROM sessions
      WHERE session_id_hash=$1 AND expires_at>$2
    `, [hashSessionId(id), new Date().toISOString()]);
    return result.rows[0] || null;
  }

  async destroySession(id) {
    if (!id) return;
    await this.database.query(
      'DELETE FROM sessions WHERE session_id_hash=$1',
      [hashSessionId(id)]
    );
  }
}

module.exports = { PostgreSqlAuthRepository, hashSessionId };
