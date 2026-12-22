function registerAppointmentRoutes(app, {
  db,
  requireSession,
  requireCsrf,
  requirePermission
}) {
  const adminOnly = [requireSession('admin'), requirePermission('crm:manage')];
  const customerOnly = [requireSession('recipient')];
  const statuses = new Set(['REQUESTED', 'CONFIRMED', 'COMPLETED', 'CANCELLED', 'DECLINED', 'NO_SHOW']);
  const postgres = Boolean(db && typeof db.query === 'function' && typeof db.transaction === 'function');

  function toSqlite(sql) {
    return sql.replace(/\$(\d+)/g, '?').replace(/=\s*(TRUE|FALSE)\b/gi, (_match, value) => `=${value.toUpperCase() === 'TRUE' ? '1' : '0'}`);
  }

  async function all(client, sql, params = []) {
    if (postgres) {
      const result = await client.query(sql, params);
      return result.rows || [];
    }
    return client.prepare(toSqlite(sql)).all(...params);
  }

  async function get(client, sql, params = []) {
    if (postgres) {
      const result = await client.query(sql, params);
      return result.rows?.[0] || null;
    }
    return client.prepare(toSqlite(sql)).get(...params) || null;
  }

  async function run(client, sql, params = []) {
    if (postgres) return client.query(sql, params);
    return client.prepare(toSqlite(sql)).run(...params);
  }

  async function insertReturning(client, sql, params = []) {
    if (postgres) {
      const result = await client.query(`${sql} RETURNING id`, params);
      return result.rows?.[0]?.id;
    }
    const result = await run(client, sql, params);
    return Number(result.lastInsertRowid);
  }

  async function identityForSession(session) {
    if (session.userType === 'recipient') {
      return get(db, 'SELECT * FROM unified_user_identities WHERE recipient_id=$1', [session.userId]);
    }
    return get(db, 'SELECT * FROM unified_user_identities WHERE administrator_id=$1', [session.userId]);
  }

  function validTimezone(timezone) {
    try {
      new Intl.DateTimeFormat('en', { timeZone: timezone }).format(new Date());
      return true;
    } catch (_) {
      return false;
    }
  }

  function parseInstant(value) {
    if (typeof value !== 'string' || !/^\d{4}-\d\d-\d\dT\d\d:\d\d(?::\d\d(?:\.\d{1,3})?)?(?:Z|[+-]\d\d:\d\d)$/.test(value)) return null;
    const instant = new Date(value);
    return Number.isFinite(instant.getTime()) ? instant.toISOString() : null;
  }

  function validDate(value) {
    if (typeof value !== 'string' || !/^\d{4}-\d\d-\d\d$/.test(value)) return false;
    const date = new Date(`${value}T00:00:00.000Z`);
    return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value;
  }

  function localParts(instant, timezone) {
    const values = Object.fromEntries(new Intl.DateTimeFormat('en-CA', {
      timeZone: timezone, year: 'numeric', month: '2-digit', day: '2-digit',
      hour: '2-digit', minute: '2-digit', weekday: 'short', hourCycle: 'h23'
    }).formatToParts(new Date(instant)).map(part => [part.type, part.value]));
    const weekdays = { Sun: 0, Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6 };
    return {
      date: `${values.year}-${values.month}-${values.day}`,
      time: `${values.hour}:${values.minute}`,
      weekday: weekdays[values.weekday]
    };
  }

  async function transaction(work) {
    if (postgres) return db.transaction(async client => work(client));
    db.exec('BEGIN IMMEDIATE');
    try {
      const result = await work(db);
      db.exec('COMMIT');
      return result;
    } catch (error) {
      db.exec('ROLLBACK');
      throw error;
    }
  }

  async function appointmentDetails(client, bookingId) {
    return get(client, `
      SELECT b.id,b.status,b.customer_note,b.staff_note,b.created_at,b.updated_at,
        b.customer_timezone,b.recipient_id,b.service_id,
        s.starts_at_utc,s.ends_at_utc,s.timezone AS staff_timezone,s.id AS slot_id,
        s.staff_id,i.id AS staff_identity_id,i.full_name AS staff_name,
        r.full_name AS customer_name,r.email AS customer_email,
        cs.name AS service_name
      FROM appointment_bookings b
      JOIN appointment_slots s ON s.id=b.slot_id
      JOIN appointment_staff ast ON ast.id=s.staff_id
      JOIN unified_user_identities i ON i.id=ast.identity_id
      JOIN recipients r ON r.id=b.recipient_id
      LEFT JOIN crm_services cs ON cs.id=b.service_id
      WHERE b.id=$1
    `, [bookingId]);
  }

  async function notifyBooking(client, booking, title, message, template) {
    if (!booking) return;
    const targets = [
      await get(client, 'SELECT id,normalized_email,recipient_id,administrator_id FROM unified_user_identities WHERE recipient_id=$1', [booking.recipient_id]),
      await get(client, 'SELECT id,normalized_email,recipient_id,administrator_id FROM unified_user_identities WHERE id=$1', [booking.staff_identity_id])
    ];
    for (const target of targets) {
      if (!target) continue;
      await run(client, `
        INSERT INTO unified_notifications (identity_id,category,title,message,relevant_url)
        VALUES ($1, 'APPOINTMENTS', $2, $3, $4)
      `, [target.id, title, message, target.recipient_id ? '/appointments' : '/admin/appointments']);
      await run(client, `
        INSERT INTO notification_history
          (recipient_id,administrator_id,channel,template_name,recipient_address,subject,delivery_status)
        VALUES ($1,$2,'IN_APP',$3,$4,$5,'QUEUED')
      `, [target.recipient_id || null, target.administrator_id || null, template,
        target.normalized_email || null, title]);
    }
  }

  function errorResponse(res, error) {
    const code = error.code;
    if (code === '23505' || code === '23P01' ||
        /overlap|UNIQUE constraint failed|duplicate key|appointment_booking_active_slot|appointment slot overlaps/i.test(error.message || '')) {
      return res.status(409).json({ error: 'The requested appointment time is no longer available.' });
    }
    if (code === '23503' || /FOREIGN KEY constraint failed|violates foreign key constraint/i.test(error.message || '')) {
      return res.status(400).json({ error: 'The selected appointment reference is invalid.' });
    }
    console.error('Appointment request failed:', error);
    return res.status(500).json({ error: 'Appointment request could not be completed.' });
  }

  app.get('/api/appointments/services', async (req, res) => {
    try {
      const services = await all(db, `
        SELECT id,name,description,indicative_price_minor,currency
        FROM crm_services WHERE is_active=TRUE AND is_public=TRUE ORDER BY name
      `);
      res.json({ services });
    } catch (error) { return errorResponse(res, error); }
  });

  app.get('/api/appointments/slots', async (req, res) => {
    const from = parseInstant(req.query.from) || new Date().toISOString();
    const to = parseInstant(req.query.to) || new Date(Date.now() + 30 * 86400000).toISOString();
    if (to <= from || Date.parse(to) - Date.parse(from) > 31 * 86400000) {
      return res.status(400).json({ error: 'Choose a valid date range of up to 31 days.' });
    }
    const serviceId = req.query.serviceId ? Number(req.query.serviceId) : null;
    const serviceFilter = serviceId ? 'AND (s.service_id IS NULL OR s.service_id=$3)' : '';
    const params = serviceId ? [from, to, serviceId] : [from, to];
    try {
      const slots = await all(db, `
        SELECT s.id,s.starts_at_utc,s.ends_at_utc,s.timezone,i.full_name AS staff_name,
          cs.id AS service_id,cs.name AS service_name
        FROM appointment_slots s
        JOIN appointment_staff ast ON ast.id=s.staff_id AND ast.is_active=TRUE
        JOIN organization_employees oe ON oe.id=ast.organization_employee_id AND oe.employment_status='ACTIVE'
        JOIN unified_user_identities i ON i.id=ast.identity_id AND i.account_status='ACTIVE'
        LEFT JOIN crm_services cs ON cs.id=s.service_id
        WHERE s.status='OPEN' AND s.starts_at_utc>= $1 AND s.ends_at_utc<= $2 ${serviceFilter}
        ORDER BY s.starts_at_utc
      `, params);
      return res.json({ slots });
    } catch (error) { return errorResponse(res, error); }
  });

  app.get('/api/appointments/bookings', ...customerOnly, async (req, res) => {
    const identity = await identityForSession(req.session);
    if (!identity?.recipient_id) return res.status(403).json({ error: 'Customer identity is required.' });
    try {
      const bookings = await all(db, `
        SELECT b.id,b.status,b.customer_note,b.customer_timezone,b.created_at,b.updated_at,
          s.starts_at_utc,s.ends_at_utc,s.timezone AS staff_timezone,
          staff.full_name AS staff_name,cs.name AS service_name
        FROM appointment_bookings b
        JOIN appointment_slots s ON s.id=b.slot_id
        JOIN appointment_staff ast ON ast.id=s.staff_id
        JOIN unified_user_identities staff ON staff.id=ast.identity_id
        LEFT JOIN crm_services cs ON cs.id=b.service_id
        WHERE b.recipient_id=$1 ORDER BY s.starts_at_utc DESC
      `, [identity.recipient_id]);
      res.json({ bookings });
    } catch (error) { return errorResponse(res, error); }
  });

  app.post('/api/appointments/bookings', ...customerOnly, requireCsrf, async (req, res) => {
    const identity = await identityForSession(req.session);
    if (!identity?.recipient_id) return res.status(403).json({ error: 'Customer identity is required.' });
    const slotId = Number(req.body.slotId);
    const serviceId = req.body.serviceId ? Number(req.body.serviceId) : null;
    const timezone = String(req.body.timezone || '');
    const note = String(req.body.note || '').trim();
    if (!Number.isSafeInteger(slotId) || slotId <= 0 || !validTimezone(timezone) || note.length > 1000) {
      return res.status(400).json({ error: 'Choose a valid slot and timezone; notes are limited to 1000 characters.' });
    }
    if (serviceId) {
      const service = await get(db, 'SELECT id FROM crm_services WHERE id=$1 AND is_active=TRUE AND is_public=TRUE', [serviceId]);
      if (!service) return res.status(400).json({ error: 'The selected service is unavailable.' });
    }
    try {
      const bookingId = await transaction(async client => {
        const slot = await get(client, `
          SELECT s.*,a.identity_id AS staff_identity_id
          FROM appointment_slots s JOIN appointment_staff a ON a.id=s.staff_id
          JOIN organization_employees e ON e.id=a.organization_employee_id
          WHERE s.id=$1 AND s.status='OPEN' AND s.starts_at_utc>$2 AND a.is_active=TRUE
            AND e.employment_status='ACTIVE'
        `, [slotId, new Date().toISOString()]);
        if (!slot) throw new Error('slot overlap or unavailable');
        if (slot.service_id && serviceId && slot.service_id !== serviceId) throw new Error('invalid service');
        const selectedService = serviceId || slot.service_id;
        const bookingId = await insertReturning(client, `
          INSERT INTO appointment_bookings
            (slot_id,recipient_id,service_id,customer_timezone,status,customer_note,created_by_identity_id,updated_by_identity_id)
          VALUES ($1,$2,$3,$4,'REQUESTED',$5,$6,$7)
        `, [slotId, identity.recipient_id, selectedService, timezone, note || null, identity.id, identity.id]);
        await run(client, "UPDATE appointment_slots SET status='BOOKED' WHERE id=$1 AND status='OPEN'", [slotId]);
        if (postgres) await run(client, `
          INSERT INTO appointment_booking_status_history
            (booking_id,previous_status,new_status,changed_by_identity_id,note)
          VALUES ($1,NULL,'REQUESTED',$2,'Booking created')
        `, [bookingId, identity.id]);
        return Number(bookingId);
      });
      const booking = await appointmentDetails(db, bookingId);
      await notifyBooking(db, booking, 'Appointment request received',
        `Your appointment with ${booking.staff_name} has been requested.`, 'appointment.requested');
      res.status(201).json({ booking: { id: booking.id, status: booking.status } });
    } catch (error) {
      if (/invalid service/.test(error.message)) return res.status(400).json({ error: 'The selected service does not match this slot.' });
      return errorResponse(res, error);
    }
  });

  app.post('/api/appointments/bookings/:id/cancel', ...customerOnly, requireCsrf, async (req, res) => {
    const identity = await identityForSession(req.session);
    if (!identity?.recipient_id) return res.status(403).json({ error: 'Customer identity is required.' });
    const bookingId = Number(req.params.id);
    try {
      const booking = await transaction(async client => {
        const current = await get(client, `
          SELECT b.*,s.id AS slot_id FROM appointment_bookings b
          JOIN appointment_slots s ON s.id=b.slot_id
          WHERE b.id=$1 AND b.recipient_id=$2
        `, [bookingId, identity.recipient_id]);
        if (!current) return null;
        if (!['REQUESTED','CONFIRMED'].includes(current.status)) throw new Error('invalid booking status');
        const now = new Date().toISOString();
        await run(client, `
          UPDATE appointment_bookings SET status='CANCELLED',updated_by_identity_id=$1,updated_by_administrator_id=NULL,
            updated_at=$2 WHERE id=$3
        `, [identity.id, now, bookingId]);
        await run(client, "UPDATE appointment_slots SET status='OPEN' WHERE id=$1 AND starts_at_utc>$2", [current.slot_id, now]);
        if (postgres) await run(client, `
          INSERT INTO appointment_booking_status_history
            (booking_id,previous_status,new_status,changed_by_identity_id,note)
          VALUES ($1,$2,'CANCELLED',$3,NULL)
        `, [bookingId, current.status, identity.id]);
        return appointmentDetails(client, bookingId);
      });
      if (!booking) return res.status(404).json({ error: 'Appointment not found.' });
      await notifyBooking(db, booking, 'Appointment cancelled', 'The customer cancelled an appointment.', 'appointment.cancelled');
      return res.json({ ok: true, booking: { id: booking.id, status: booking.status } });
    } catch (error) {
      if (/invalid booking status/.test(error.message)) return res.status(409).json({ error: 'This appointment can no longer be cancelled.' });
      return errorResponse(res, error);
    }
  });

  app.get('/api/admin/appointments', ...adminOnly, async (req, res) => {
    try {
      const [staff, schedules, slots, bookings] = await Promise.all([
        all(db, `
          SELECT ast.id,ast.identity_id,ast.organization_employee_id,ast.is_active,i.full_name,
            oe.employee_id,oe.employment_status
          FROM appointment_staff ast JOIN unified_user_identities i ON i.id=ast.identity_id
          JOIN organization_employees oe ON oe.id=ast.organization_employee_id ORDER BY i.full_name
        `),
        all(db, `
          SELECT sc.*,i.full_name AS staff_name FROM appointment_schedules sc
          JOIN appointment_staff ast ON ast.id=sc.staff_id JOIN unified_user_identities i ON i.id=ast.identity_id
          ORDER BY i.full_name,sc.weekday,sc.local_start_time
        `),
        all(db, `
          SELECT s.id,s.starts_at_utc,s.ends_at_utc,s.timezone,s.status,staff.full_name AS staff_name,cs.name AS service_name
          FROM appointment_slots s JOIN appointment_staff ast ON ast.id=s.staff_id
          JOIN unified_user_identities staff ON staff.id=ast.identity_id
          LEFT JOIN crm_services cs ON cs.id=s.service_id
          WHERE s.starts_at_utc>= $1 ORDER BY s.starts_at_utc LIMIT 200
        `, [new Date().toISOString()]),
        all(db, `
          SELECT b.id,b.status,b.customer_note,b.staff_note,b.customer_timezone,b.created_at,
            s.starts_at_utc,s.ends_at_utc,s.timezone AS staff_timezone,
            customer.full_name AS customer_name,customer.normalized_email AS customer_email,
            staff.full_name AS staff_name,cs.name AS service_name
          FROM appointment_bookings b JOIN appointment_slots s ON s.id=b.slot_id
          JOIN unified_user_identities customer ON customer.recipient_id=b.recipient_id
          JOIN appointment_staff ast ON ast.id=s.staff_id JOIN unified_user_identities staff ON staff.id=ast.identity_id
          LEFT JOIN crm_services cs ON cs.id=b.service_id
          ORDER BY s.starts_at_utc DESC LIMIT 200
        `)
      ]);
      res.json({ staff, schedules, slots, bookings });
    } catch (error) { return errorResponse(res, error); }
  });

  app.get('/api/admin/appointments/employees', ...adminOnly, async (req, res) => {
    try {
      const employees = await all(db, `
        SELECT e.id AS organization_employee_id,e.employee_id,i.id AS identity_id,i.full_name
        FROM organization_employees e JOIN unified_user_identities i ON i.id=e.identity_id
        WHERE e.employment_status='ACTIVE' AND i.account_status='ACTIVE'
          AND NOT EXISTS (SELECT 1 FROM appointment_staff a WHERE a.organization_employee_id=e.id)
        ORDER BY i.full_name
      `);
      res.json({ employees });
    } catch (error) { return errorResponse(res, error); }
  });

  app.post('/api/admin/appointments/staff', ...adminOnly, requireCsrf, async (req, res) => {
    const identityId = Number(req.body.identityId);
    try {
      const employee = await get(db, `
        SELECT e.id AS employee_id,e.identity_id FROM organization_employees e
        JOIN unified_user_identities i ON i.id=e.identity_id
        WHERE i.id=$1 AND e.employment_status='ACTIVE' AND i.account_status='ACTIVE'
      `, [identityId]);
      if (!employee) return res.status(400).json({ error: 'Select an active organization employee.' });
      const staffId = await insertReturning(db, 'INSERT INTO appointment_staff (identity_id,organization_employee_id) VALUES ($1,$2)', [identityId, employee.employee_id]);
      return res.status(201).json({ staffId: Number(staffId) });
    } catch (error) { return errorResponse(res, error); }
  });

  app.post('/api/admin/appointments/schedules', ...adminOnly, requireCsrf, async (req, res) => {
    const staffId = Number(req.body.staffId);
    const weekday = Number(req.body.weekday);
    const start = String(req.body.startTime || '');
    const end = String(req.body.endTime || '');
    const timezone = String(req.body.timezone || '');
    const from = String(req.body.effectiveFrom || '');
    const to = req.body.effectiveTo ? String(req.body.effectiveTo) : null;
    if (!Number.isSafeInteger(staffId) || !Number.isInteger(weekday) || weekday < 0 || weekday > 6 ||
        !/^([01]\d|2[0-3]):[0-5]\d$/.test(start) || !/^([01]\d|2[0-3]):[0-5]\d$/.test(end) ||
        start >= end || !validTimezone(timezone) || !validDate(from) || (to && !validDate(to)) || (to && from > to)) {
      return res.status(400).json({ error: 'Check the day, time range, effective dates, and IANA timezone.' });
    }
    try {
      const activeStaff = await get(db, `
        SELECT a.id FROM appointment_staff a JOIN organization_employees e ON e.id=a.organization_employee_id
        WHERE a.id=$1 AND a.is_active=TRUE AND e.employment_status='ACTIVE'
      `, [staffId]);
      if (!activeStaff) return res.status(400).json({ error: 'The selected appointment staff member is inactive.' });
      const scheduleId = await insertReturning(db, `
        INSERT INTO appointment_schedules
          (staff_id,weekday,local_start_time,local_end_time,timezone,effective_from,effective_to)
        VALUES ($1,$2,$3,$4,$5,$6,$7)
      `, [staffId, weekday, start, end, timezone, from, to]);
      return res.status(201).json({ scheduleId: Number(scheduleId) });
    } catch (error) { return errorResponse(res, error); }
  });

  app.post('/api/admin/appointments/slots', ...adminOnly, requireCsrf, async (req, res) => {
    const staffId = Number(req.body.staffId);
    const start = parseInstant(req.body.startsAt);
    const end = parseInstant(req.body.endsAt);
    const timezone = String(req.body.timezone || '');
    const serviceId = req.body.serviceId ? Number(req.body.serviceId) : null;
    if (!Number.isSafeInteger(staffId) || !start || !end || end <= start || !validTimezone(timezone)) {
      return res.status(400).json({ error: 'Choose a valid staff member, service, time range, and timezone.' });
    }
    try {
      if (serviceId) {
        const service = await get(db, 'SELECT id FROM crm_services WHERE id=$1 AND is_active=TRUE', [serviceId]);
        if (!service) return res.status(400).json({ error: 'Choose a valid staff member, service, time range, and timezone.' });
      }
      const localStart = localParts(start, timezone);
      const localEnd = localParts(new Date(Date.parse(end) - 1).toISOString(), timezone);
      const schedule = await get(db, `
        SELECT id FROM appointment_schedules WHERE staff_id=$1 AND weekday=$2 AND timezone=$3 AND is_active=TRUE
          AND effective_from<= $4 AND (effective_to IS NULL OR effective_to>= $5)
          AND local_start_time<= $6 AND local_end_time>= $7
      `, [staffId, localStart.weekday, timezone, localStart.date, localStart.date, localStart.time, localEnd.time]);
      if (!schedule || localEnd.date !== localStart.date) {
        return res.status(400).json({ error: 'The slot must fit within an active staff schedule in its timezone.' });
      }
      const slotId = await insertReturning(db, `
        INSERT INTO appointment_slots (staff_id,service_id,starts_at_utc,ends_at_utc,timezone,created_by_administrator_id)
        VALUES ($1,$2,$3,$4,$5,$6)
      `, [staffId, serviceId, start, end, timezone, req.session.userId]);
      return res.status(201).json({ slotId: Number(slotId) });
    } catch (error) { return errorResponse(res, error); }
  });

  app.patch('/api/admin/appointments/bookings/:id', ...adminOnly, requireCsrf, async (req, res) => {
    const bookingId = Number(req.params.id);
    const nextStatus = String(req.body.status || '').toUpperCase();
    const note = String(req.body.note || '').trim();
    if (!Number.isSafeInteger(bookingId) || !statuses.has(nextStatus) || note.length > 1000) {
      return res.status(400).json({ error: 'Choose a valid status and a note no longer than 1000 characters.' });
    }
    try {
      const booking = await transaction(async client => {
        const current = await get(client, 'SELECT * FROM appointment_bookings WHERE id=$1', [bookingId]);
        if (!current) return null;
        const allowed = {
          REQUESTED: ['CONFIRMED', 'DECLINED', 'CANCELLED'],
          CONFIRMED: ['COMPLETED', 'CANCELLED', 'NO_SHOW']
        };
        if (nextStatus !== current.status && !(allowed[current.status] || []).includes(nextStatus)) {
          throw new Error('invalid status transition');
        }
        const now = new Date().toISOString();
        await run(client, `
          UPDATE appointment_bookings SET status=$1,staff_note=$2,updated_by_identity_id=NULL,
            updated_by_administrator_id=$3,updated_at=$4 WHERE id=$5
        `, [nextStatus, note || null, req.session.userId, now, bookingId]);
        if (['CANCELLED', 'DECLINED'].includes(nextStatus)) {
          await run(client, "UPDATE appointment_slots SET status='OPEN' WHERE id=$1 AND starts_at_utc>$2", [current.slot_id, now]);
        } else if (['REQUESTED', 'CONFIRMED'].includes(nextStatus)) {
          await run(client, "UPDATE appointment_slots SET status='BOOKED' WHERE id=$1", [current.slot_id]);
        }
        if (postgres && nextStatus !== current.status) await run(client, `
          INSERT INTO appointment_booking_status_history
            (booking_id,previous_status,new_status,changed_by_administrator_id,note)
          VALUES ($1,$2,$3,$4,$5)
        `, [bookingId, current.status, nextStatus, req.session.userId, note || null]);
        return appointmentDetails(client, bookingId);
      });
      if (!booking) return res.status(404).json({ error: 'Appointment not found.' });
      await notifyBooking(db, booking, `Appointment ${booking.status.toLowerCase()}`,
        note || `Your appointment status is now ${booking.status.toLowerCase()}.`,
        `appointment.${booking.status.toLowerCase()}`);
      return res.json({ ok: true, booking: { id: booking.id, status: booking.status } });
    } catch (error) {
      if (/invalid status transition/.test(error.message)) return res.status(409).json({ error: 'This appointment status transition is not allowed.' });
      return errorResponse(res, error);
    }
  });

  app.get('/api/admin/appointments/bookings/:id/history', ...adminOnly, async (req, res) => {
    const bookingId = Number(req.params.id);
    if (!Number.isSafeInteger(bookingId)) return res.status(400).json({ error: 'Invalid appointment.' });
    const exists = await get(db, 'SELECT id FROM appointment_bookings WHERE id=$1', [bookingId]);
    if (!exists) return res.status(404).json({ error: 'Appointment not found.' });
    try {
      const history = await all(db, `
        SELECT h.previous_status,h.new_status,h.note,h.created_at,
          COALESCE(i.full_name,a.full_name,'System') AS changed_by
        FROM appointment_booking_status_history h
        LEFT JOIN unified_user_identities i ON i.id=h.changed_by_identity_id
        LEFT JOIN administrators a ON a.id=h.changed_by_administrator_id
        WHERE h.booking_id=$1 ORDER BY h.id
      `, [bookingId]);
      return res.json({ history });
    } catch (error) { return errorResponse(res, error); }
  });
}

module.exports = { registerAppointmentRoutes };
