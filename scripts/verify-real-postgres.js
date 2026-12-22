const fs = require('node:fs');
const path = require('node:path');
const { normalizeConnectionString } = require('../src/db/postgres/adapter');

async function verifyRealPostgres({ connectionString, Pool } = {}) {
  const urlValue = connectionString || process.env.TEST_DATABASE_URL;
  if (process.env.REAL_POSTGRES_AUTHORIZED !== '1') {
    throw new Error('Real PostgreSQL verification requires REAL_POSTGRES_AUTHORIZED=1');
  }
  if (!urlValue) throw new Error('Real PostgreSQL verification requires TEST_DATABASE_URL');

  const normalized = normalizeConnectionString(urlValue);
  const parsed = new URL(normalized);
  const databaseName = decodeURIComponent(parsed.pathname.replace(/^\//, ''));
  if (!/(test|synthetic|isolated)/i.test(databaseName)) {
    throw new Error('TEST_DATABASE_URL must identify an isolated test/synthetic database');
  }

  const PoolClass = Pool || require('pg').Pool;
  const pool = new PoolClass({ connectionString: normalized, max: 3, connectionTimeoutMillis: 5000 });
  let cleanupAllowed = false;
  try {
    await pool.query('SELECT 1 AS connected');
    const existing = await pool.query(`
      SELECT COUNT(*)::integer AS count
      FROM information_schema.tables
      WHERE table_schema='public'
    `);
    if (existing.rows[0].count !== 0) {
      throw new Error('Real PostgreSQL verification requires an empty public schema');
    }
    cleanupAllowed = true;

    const root = path.resolve(__dirname, '..');
    await pool.query(fs.readFileSync(path.join(root, 'POSTGRES_SCHEMA.generated.sql'), 'utf8'));
    await pool.query(fs.readFileSync(path.join(root, 'postgres', 'triggers.sql'), 'utf8'));
    await pool.query(fs.readFileSync(path.join(root, 'postgres', 'full-text-search.sql'), 'utf8'));

    const inventory = await pool.query(`
      SELECT COUNT(*)::integer AS count
      FROM information_schema.tables
      WHERE table_schema='public' AND table_type='BASE TABLE'
    `);

    const role = await pool.query(`
      INSERT INTO roles(name,permissions)
      VALUES ('SUPER_ADMIN','["*"]')
      RETURNING id
    `);
    const superAdmin = await pool.query(`
      INSERT INTO administrators(full_name,email,password_hash,role_id,is_active)
      VALUES ('Synthetic Owner','owner@example.test','synthetic-not-a-password',$1,1)
      RETURNING id
    `, [role.rows[0].id]);
    const recipient = await pool.query(`
      INSERT INTO recipients(recipient_id,full_name,email,password_hash,account_status)
      VALUES ('IC-TEST-1','Synthetic Customer','customer@example.test','synthetic-not-a-password','ACTIVE')
      RETURNING id
    `);
    await pool.query(`
      INSERT INTO crm_customer_profiles(recipient_id,username,account_status)
      VALUES ($1,'synthetic-customer','ACTIVE')
    `, [recipient.rows[0].id]);
    const order = await pool.query(`
      INSERT INTO crm_orders(order_number,recipient_id,project_title,status)
      VALUES ('IC-TEST-ORDER-1',$1,'Synthetic CRM transaction','DRAFT')
      RETURNING id
    `, [recipient.rows[0].id]);
    await pool.query(`
      INSERT INTO audit_logs(administrator_id,action,entity_type,entity_id,details)
      VALUES ($1,'real-postgres.synthetic','CRM_ORDER',$2,'{"synthetic":true}')
    `, [superAdmin.rows[0].id, String(order.rows[0].id)]);

    await pool.query(`
      INSERT INTO owner_setup_items
        (item_key,title,description,required_action,verification_instructions,status,updated_at)
      VALUES ('REAL_POSTGRES_TEST','Synthetic Owner Setup','Synthetic verification','Verify safely','Use synthetic evidence','NOT STARTED',to_char(now() AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS"Z"'))
    `);

    await pool.query(`
      INSERT INTO sessions(session_id_hash,user_type,user_id,csrf_token,expires_at)
      VALUES ('synthetic-session-hash','admin',$1,'synthetic-csrf','2099-01-01T00:00:00Z')
    `, [superAdmin.rows[0].id]);

    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      await client.query(`
        UPDATE owner_setup_items SET status='IN PROGRESS',updated_at=to_char(now() AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS"Z"')
        WHERE item_key='REAL_POSTGRES_TEST'
      `);
      await client.query(`
        INSERT INTO audit_logs(administrator_id,action,entity_type,entity_id,details)
        VALUES ($1,'owner.setup.synthetic','OWNER_SETUP_ITEM','REAL_POSTGRES_TEST','{"synthetic":true}')
      `, [superAdmin.rows[0].id]);
      await client.query('COMMIT');
    } finally {
      client.release();
    }

    const rollbackClient = await pool.connect();
    try {
      await rollbackClient.query('BEGIN');
      await rollbackClient.query(`
        UPDATE crm_orders SET status='CANCELLED',updated_at=to_char(now() AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS"Z"')
        WHERE id=$1
      `, [order.rows[0].id]);
      await rollbackClient.query('SELECT 1/0');
    } catch (_) {
      await rollbackClient.query('ROLLBACK');
    } finally {
      rollbackClient.release();
    }

    const finalOrder = await pool.query('SELECT status FROM crm_orders WHERE id=$1', [order.rows[0].id]);
    const finalOwner = await pool.query("SELECT status FROM owner_setup_items WHERE item_key='REAL_POSTGRES_TEST'");
    const auditCount = await pool.query(`
      SELECT COUNT(*)::integer AS count FROM audit_logs WHERE action IN ('real-postgres.synthetic','owner.setup.synthetic')
    `);
    const sessionCount = await pool.query("SELECT COUNT(*)::integer AS count FROM sessions WHERE session_id_hash='synthetic-session-hash'");

    return {
      schemaTables: inventory.rows[0].count,
      crmStatusAfterRollback: finalOrder.rows[0].status,
      ownerSetupStatus: finalOwner.rows[0].status,
      auditWrites: auditCount.rows[0].count,
      sessionWrites: sessionCount.rows[0].count,
      realPostgresServerVerified: true
    };
  } finally {
    if (cleanupAllowed) {
      try {
        await pool.query('DROP SCHEMA public CASCADE');
        await pool.query('CREATE SCHEMA public');
      } catch (_) {}
    }
    await pool.end();
  }
}

async function main() {
  if (process.env.RUN_REAL_POSTGRES_TESTS !== '1') {
    console.log(JSON.stringify({
      status: 'BLOCKED',
      reason: 'Set RUN_REAL_POSTGRES_TESTS=1 and provide REAL_POSTGRES_AUTHORIZED=1 plus TEST_DATABASE_URL',
      realPostgresServerVerified: false
    }, null, 2));
    return;
  }
  const result = await verifyRealPostgres();
  console.log(JSON.stringify({ status: 'VERIFIED_REAL_POSTGRES', ...result }, null, 2));
}

if (require.main === module) {
  main().catch(error => {
    console.error(error.message);
    process.exitCode = 1;
  });
}

module.exports = { verifyRealPostgres };
