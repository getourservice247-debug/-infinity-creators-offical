const fs = require('node:fs');
const path = require('node:path');
const { PGlite } = require('@electric-sql/pglite');

async function rollbackSynthetic() {
  const pg = await PGlite.create();
  await pg.exec(`
    CREATE TABLE appointment_schedules (
      id integer primary key,
      staff_id integer,
      weekday integer,
      local_start_time text,
      local_end_time text,
      effective_from text,
      effective_to text,
      is_active integer
    );
    CREATE TABLE appointment_slots (
      id integer primary key,
      staff_id integer,
      starts_at_utc text,
      ends_at_utc text
    );
    CREATE TABLE appointment_bookings (
      id integer primary key,
      status text,
      updated_by_identity_id integer,
      updated_by_administrator_id integer,
      staff_note text
    );
    CREATE TABLE appointment_booking_status_history (
      id serial primary key,
      booking_id integer,
      previous_status text,
      new_status text,
      changed_by_identity_id integer,
      changed_by_administrator_id integer,
      note text
    );
    CREATE TABLE ai_knowledge_documents (
      id serial primary key,
      slug text,
      title text,
      content text
    );
  `);
  const root = path.resolve(__dirname, '..');
  await pg.exec(fs.readFileSync(path.join(root, 'postgres', 'triggers.sql'), 'utf8'));
  await pg.exec(fs.readFileSync(path.join(root, 'postgres', 'full-text-search.sql'), 'utf8'));
  await pg.exec(fs.readFileSync(path.join(root, 'postgres', 'down.sql'), 'utf8'));
  await pg.close();
  return { rollbackExecuted: true };
}

if (require.main === module) {
  rollbackSynthetic().then(result => {
    console.log(JSON.stringify({ status: 'verified-synthetic-pglite', ...result }, null, 2));
  }).catch(error => {
    console.error(error.message);
    process.exitCode = 1;
  });
}

module.exports = { rollbackSynthetic };
