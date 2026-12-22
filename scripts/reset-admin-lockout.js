require('../src/config/env');

const { db, initializeDatabase } = require('../src/db/database');

initializeDatabase();

const email = String(process.argv[2] || process.env.BOOTSTRAP_ADMIN_EMAIL || '').trim().toLowerCase();
if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
  console.error('Provide a valid email: node scripts/reset-admin-lockout.js administrator@example.com');
  process.exitCode = 1;
} else {
  const result = db.prepare('DELETE FROM admin_login_attempts WHERE email=?').run(email);
  console.log(`Persistent login lockout cleared for ${email} (${result.changes} record(s)).`);
  console.log('Restart the Node server to clear any remaining in-memory IP rate-limit counter.');
}
