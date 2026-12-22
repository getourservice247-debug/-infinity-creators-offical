const fs = require('node:fs');
const path = require('node:path');
const bcrypt = require('bcryptjs');
const { DatabaseSync } = require('node:sqlite');
const { projectRoot, envPath, loaded } = require('../src/config/env');
const { db, initializeDatabase, databasePath } = require('../src/db/database');

initializeDatabase();

function createDatabaseBackup() {
  const backupDir = path.resolve(projectRoot, process.env.BACKUP_DIR || './data/backups');
  fs.mkdirSync(backupDir, { recursive: true });
  const name = `pre-admin-change-${new Date().toISOString().replace(/[:.]/g, '-')}.db`;
  const destination = path.join(backupDir, name);
  const source = new DatabaseSync(databasePath);
  source.exec('PRAGMA foreign_keys = ON');
  source.exec(`VACUUM INTO '${destination.replace(/'/g, "''")}'`);
  source.close();
  return destination;
}

async function manageAdministrator() {
  const fullName = String(process.env.BOOTSTRAP_ADMIN_NAME || '').trim();
  const email = String(process.env.BOOTSTRAP_ADMIN_EMAIL || '').trim().toLowerCase();
  const password = String(process.env.BOOTSTRAP_ADMIN_PASSWORD || '');
  const resetMode = process.argv.includes('--reset-password');

  if (!fs.existsSync(envPath) && (!fullName || !email || !password)) {
    throw new Error(`Environment file not found: ${path.relative(projectRoot, envPath)}. Copy .env.example to .env and set private bootstrap values.`);
  }
  if (!fullName) throw new Error('BOOTSTRAP_ADMIN_NAME is required');
  if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    throw new Error('BOOTSTRAP_ADMIN_EMAIL must be a valid email address');
  }
  if (password.length < 14) {
    throw new Error('BOOTSTRAP_ADMIN_PASSWORD must contain at least 14 characters');
  }

  const role = db.prepare("SELECT id FROM roles WHERE name='SUPER_ADMIN'").get();
  if (!role) throw new Error('SUPER_ADMIN role is missing from the database');

  const existing = db.prepare(`
    SELECT id, full_name, is_active FROM administrators WHERE email=?
  `).get(email);
  db.prepare('DELETE FROM admin_login_attempts WHERE email=?').run(email);
  if (existing && !resetMode) {
    throw new Error('An administrator already exists for this email. Use node scripts/create-admin.js --reset-password to update it locally.');
  }
  const passwordHash = await bcrypt.hash(password, 12);
  const backupPath = createDatabaseBackup();

  if (existing) {
    db.prepare(`
      UPDATE administrators
      SET full_name=?, password_hash=?, role_id=?, is_active=1, updated_at=?
      WHERE id=?
    `).run(fullName, passwordHash, role.id, new Date().toISOString(), existing.id);
    console.log('Administrator password reset successfully.');
    console.log(`Database backup: ${path.relative(projectRoot, backupPath)}`);
    return;
  }

  const result = db.prepare(`
    INSERT INTO administrators (full_name,email,password_hash,role_id,is_active)
    VALUES (?, ?, ?, ?, 1)
  `).run(fullName, email, passwordHash, role.id);
  if (!result.lastInsertRowid) throw new Error('Administrator creation failed');
  console.log('Administrator created successfully.');
  console.log(`Database backup: ${path.relative(projectRoot, backupPath)}`);
}

manageAdministrator().catch(error => {
  console.error(error.message);
  process.exitCode = 1;
});
