const fs = require('node:fs');
const path = require('node:path');
const { PGlite } = require('@electric-sql/pglite');

async function migrateSynthetic() {
  const root = path.resolve(__dirname, '..');
  const pg = await PGlite.create();
  const statements = [
    fs.readFileSync(path.join(root, 'postgres', 'triggers.sql'), 'utf8'),
    fs.readFileSync(path.join(root, 'postgres', 'full-text-search.sql'), 'utf8')
  ];
  try {
    await pg.exec(`
      CREATE TABLE appointment_schedules (
        id integer primary key,
        staff_id integer not null,
        weekday integer not null,
        local_start_time text not null,
        local_end_time text not null,
        effective_from text not null,
        effective_to text,
        is_active integer not null default 1
      );
      CREATE TABLE appointment_slots (
        id integer primary key,
        staff_id integer not null,
        starts_at_utc text not null,
        ends_at_utc text not null
      );
      CREATE TABLE appointment_bookings (
        id integer primary key,
        status text not null,
        updated_by_identity_id integer,
        updated_by_administrator_id integer,
        staff_note text
      );
      CREATE TABLE appointment_booking_status_history (
        id serial primary key,
        booking_id integer not null,
        previous_status text,
        new_status text,
        changed_by_identity_id integer,
        changed_by_administrator_id integer,
        note text
      );
      CREATE TABLE ai_knowledge_documents (
        id serial primary key,
        slug text not null unique,
        title text not null,
        content text not null,
        source_type text not null,
        source_key text,
        source_url text,
        visibility text not null default 'PUBLIC',
        status text not null default 'DRAFT'
      );
    `);
    for (const statement of statements) await pg.exec(statement);
    await pg.query(`
      INSERT INTO appointment_schedules
        (id,staff_id,weekday,local_start_time,local_end_time,effective_from,effective_to,is_active)
      VALUES (1,10,1,'09:00','12:00','2026-01-01','2026-12-31',1)
    `);
    let overlapRejected = false;
    try {
      await pg.query(`
        INSERT INTO appointment_schedules
          (id,staff_id,weekday,local_start_time,local_end_time,effective_from,effective_to,is_active)
        VALUES (2,10,1,'11:00','13:00','2026-01-01','2026-12-31',1)
      `);
    } catch (_) {
      overlapRejected = true;
    }
    await pg.query(`
      INSERT INTO ai_knowledge_documents(slug,title,content,source_type,status)
      VALUES ('synthetic','Certificate Verification','Verify certificates using the public identifier','PLATFORM','PUBLISHED')
    `);
    const search = await pg.query(`
      SELECT title FROM ai_knowledge_documents
      WHERE search_vector @@ plainto_tsquery('english','certificate')
    `);
    await pg.close();
    if (!overlapRejected) throw new Error('Synthetic overlap trigger did not reject the conflicting schedule');
    if (search.rows.length !== 1) throw new Error('Synthetic PostgreSQL FTS did not return the knowledge document');
    return { overlapRejected, ftsRows: search.rows.length };
  } catch (error) {
    await pg.close();
    throw error;
  }
}

if (require.main === module) {
  migrateSynthetic().then(result => {
    console.log(JSON.stringify({ status: 'verified-synthetic-pglite', ...result }, null, 2));
  }).catch(error => {
    console.error(error.message);
    process.exitCode = 1;
  });
}

module.exports = { migrateSynthetic };
