const { translateSqlitePlaceholders } = require('../db/postgres/placeholder-translation');

function isPostgres(db) {
  return Boolean(db && typeof db.query === 'function');
}

async function get(db, sql, values = []) {
  if (isPostgres(db)) {
    const result = await db.query(translateSqlitePlaceholders(sql, values), values);
    return result.rows?.[0] || null;
  }
  return db.prepare(sql).get(...values);
}

async function all(db, sql, values = []) {
  if (isPostgres(db)) {
    const result = await db.query(translateSqlitePlaceholders(sql, values), values);
    return result.rows || [];
  }
  return db.prepare(sql).all(...values);
}

async function run(db, sql, values = []) {
  if (isPostgres(db)) return db.query(translateSqlitePlaceholders(sql, values), values);
  return db.prepare(sql).run(...values);
}

async function calendarFor(db, departmentId) {
  const calendar = departmentId
    ? await get(db, 'SELECT * FROM support_sla_calendars WHERE department_id=?', [departmentId])
      || await get(db, 'SELECT * FROM support_sla_calendars WHERE department_id IS NULL')
    : await get(db, 'SELECT * FROM support_sla_calendars WHERE department_id IS NULL');
  if (!calendar) return null;
  return {
    timezone: calendar.timezone,
    weeklyHours: JSON.parse(calendar.weekly_hours_json),
    holidays: new Set(JSON.parse(calendar.holiday_dates_json))
  };
}

function localParts(date, timezone) {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: timezone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    weekday: 'short',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23'
  }).formatToParts(date);
  const values = Object.fromEntries(parts.map(part => [part.type, part.value]));
  return {
    year: Number(values.year),
    month: Number(values.month),
    day: Number(values.day),
    weekday: ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].indexOf(values.weekday),
    hour: Number(values.hour),
    minute: Number(values.minute)
  };
}

function localTimeToDate(dateParts, time, timezone) {
  const [hour, minute] = time.split(':').map(Number);
  const target = Date.UTC(dateParts.year, dateParts.month - 1, dateParts.day, hour, minute);
  let timestamp = target;
  for (let attempt = 0; attempt < 4; attempt++) {
    const observed = localParts(new Date(timestamp), timezone);
    const observedDate = Date.UTC(observed.year, observed.month - 1, observed.day, observed.hour, observed.minute);
    const difference = target - observedDate;
    timestamp += difference;
    if (difference === 0) break;
  }
  return new Date(timestamp);
}

function localDateText(parts) {
  return `${String(parts.year).padStart(4, '0')}-${String(parts.month).padStart(2, '0')}-${String(parts.day).padStart(2, '0')}`;
}

function nextLocalDate(parts) {
  const next = new Date(Date.UTC(parts.year, parts.month - 1, parts.day + 1));
  return { year: next.getUTCFullYear(), month: next.getUTCMonth() + 1, day: next.getUTCDate() };
}

async function addSlaMinutes(db, startValue, minutes, departmentId) {
  const start = new Date(startValue);
  if (!Number.isFinite(start.getTime()) || !Number.isSafeInteger(minutes) || minutes < 0) {
    throw new TypeError('Invalid SLA deadline input');
  }
  const calendar = await calendarFor(db, departmentId);
  if (!calendar || minutes === 0) return new Date(start.getTime() + minutes * 60_000).toISOString();
  let remaining = minutes;
  let cursor = start;
  for (let days = 0; days < 3660; days++) {
    const localDate = localParts(cursor, calendar.timezone);
    const dateText = localDateText(localDate);
    const hours = calendar.weeklyHours[String(localDate.weekday)];
    if (hours && !calendar.holidays.has(dateText)) {
      const intervalStart = localTimeToDate(localDate, hours.start, calendar.timezone);
      const intervalEnd = localTimeToDate(localDate, hours.end, calendar.timezone);
      const activeStart = new Date(Math.max(cursor.getTime(), intervalStart.getTime()));
      const available = Math.max(0, Math.floor((intervalEnd.getTime() - activeStart.getTime()) / 60_000));
      if (available >= remaining) return new Date(activeStart.getTime() + remaining * 60_000).toISOString();
      remaining -= available;
    }
    const nextDate = nextLocalDate(localDate);
    cursor = localTimeToDate(nextDate, '00:00', calendar.timezone);
  }
  throw new RangeError('Configured SLA calendar does not provide enough working time');
}

async function businessMinutesBetween(db, startValue, endValue, departmentId) {
  const start = new Date(startValue);
  const end = new Date(endValue);
  if (!Number.isFinite(start.getTime()) || !Number.isFinite(end.getTime()) || end <= start) return 0;
  const calendar = await calendarFor(db, departmentId);
  if (!calendar) return Math.floor((end.getTime() - start.getTime()) / 60_000);
  let total = 0;
  let cursor = start;
  for (let days = 0; days < 3660 && cursor < end; days++) {
    const localDate = localParts(cursor, calendar.timezone);
    const dateText = localDateText(localDate);
    const hours = calendar.weeklyHours[String(localDate.weekday)];
    if (hours && !calendar.holidays.has(dateText)) {
      const intervalStart = localTimeToDate(localDate, hours.start, calendar.timezone);
      const intervalEnd = localTimeToDate(localDate, hours.end, calendar.timezone);
      const overlapStart = Math.max(start.getTime(), intervalStart.getTime());
      const overlapEnd = Math.min(end.getTime(), intervalEnd.getTime());
      if (overlapEnd > overlapStart) total += Math.floor((overlapEnd - overlapStart) / 60_000);
    }
    const nextDate = nextLocalDate(localDate);
    cursor = localTimeToDate(nextDate, '00:00', calendar.timezone);
  }
  return total;
}

async function createSlaEvents(db, ticket, now = new Date(), includeFirstResponse = !ticket.first_response_at) {
  const policy = await get(db, `
    SELECT * FROM support_sla_policies
    WHERE is_active=1 AND priority=? AND (department_id=? OR department_id IS NULL)
    ORDER BY CASE WHEN department_id=? THEN 0 ELSE 1 END LIMIT 1
  `, [ticket.priority, ticket.department_id, ticket.department_id]);
  if (!policy) return [];
  const cycleRow = await get(db, `
    SELECT COALESCE(MAX(cycle_number),0)+1 AS cycle FROM support_sla_events WHERE ticket_id=?
  `, [ticket.id]);
  const cycle = Number(cycleRow.cycle);
  const events = [];
  if (includeFirstResponse) events.push(['FIRST_RESPONSE', policy.first_response_minutes]);
  events.push(['RESOLUTION', policy.resolution_minutes]);
  for (const [eventType, minutes] of events) {
    const deadline = await addSlaMinutes(db, now, minutes, ticket.department_id);
    await run(db, `
      INSERT INTO support_sla_events (ticket_id,event_type,deadline_at,cycle_number)
      VALUES (?, ?, ?, ?)
    `, [ticket.id, eventType, deadline, cycle]);
  }
  const resolution = events.find(([eventType]) => eventType === 'RESOLUTION');
  if (resolution) {
    await run(db, 'UPDATE support_tickets SET due_at=? WHERE id=?', [
      await addSlaMinutes(db, now, resolution[1], ticket.department_id), ticket.id
    ]);
  }
  return events;
}

async function pauseTicketSla(db, ticket, now = new Date()) {
  if (ticket.sla_paused_at) return;
  const resolutionEvents = await all(db, `
    SELECT * FROM support_sla_events
    WHERE ticket_id=? AND event_type='RESOLUTION' AND completed_at IS NULL AND breached=0
    ORDER BY cycle_number DESC
  `, [ticket.id]);
  for (const event of resolutionEvents) {
    const remaining = event.deadline_at
      ? await businessMinutesBetween(db, now.toISOString(), event.deadline_at, ticket.department_id)
      : null;
    await run(db, 'UPDATE support_sla_events SET remaining_minutes=? WHERE id=?', [remaining, event.id]);
  }
  await run(db, 'UPDATE support_tickets SET sla_paused_at=? WHERE id=?', [now.toISOString(), ticket.id]);
}

async function resumeTicketSla(db, ticket, now = new Date()) {
  if (!ticket.sla_paused_at) return;
  const pausedMinutes = Math.max(0, Math.floor((now.getTime() - new Date(ticket.sla_paused_at).getTime()) / 60_000));
  const resolutionEvents = await all(db, `
    SELECT * FROM support_sla_events
    WHERE ticket_id=? AND event_type='RESOLUTION' AND completed_at IS NULL AND breached=0
    ORDER BY cycle_number DESC
  `, [ticket.id]);
  for (const event of resolutionEvents) {
    if (event.remaining_minutes === null || event.remaining_minutes === undefined) continue;
    const deadline = await addSlaMinutes(db, now, event.remaining_minutes, ticket.department_id);
    await run(db, 'UPDATE support_sla_events SET deadline_at=?,remaining_minutes=NULL WHERE id=?', [deadline, event.id]);
    await run(db, 'UPDATE support_tickets SET due_at=? WHERE id=?', [deadline, ticket.id]);
  }
  await run(db, `
    UPDATE support_tickets SET sla_paused_at=NULL,sla_paused_minutes=sla_paused_minutes+? WHERE id=?
  `, [pausedMinutes, ticket.id]);
}

async function completeFirstResponse(db, ticketId, now = new Date()) {
  await run(db, `
    UPDATE support_sla_events SET completed_at=?
    WHERE ticket_id=? AND event_type='FIRST_RESPONSE' AND completed_at IS NULL
  `, [now.toISOString(), ticketId]);
}

async function runSlaSweep(db, now = new Date()) {
  const sweep = async database => {
    const timestamp = now.toISOString();
    const breached = [];
    const dueEvents = await all(database, `
      SELECT e.id,e.ticket_id,e.event_type,e.cycle_number,t.ticket_number,t.priority,t.department_id,
        t.assigned_identity_id,t.sla_paused_at
      FROM support_sla_events e JOIN support_tickets t ON t.id=e.ticket_id
      WHERE e.completed_at IS NULL AND e.breached=0 AND e.deadline_at<=?
        AND (e.event_type!='RESOLUTION' OR t.sla_paused_at IS NULL)
        AND t.status NOT IN ('RESOLVED','CLOSED')
      ORDER BY e.deadline_at,e.id
    `, [timestamp]);
    for (const event of dueEvents) {
      const changed = await run(database, `
        UPDATE support_sla_events SET breached=1
        WHERE id=? AND breached=0 AND completed_at IS NULL
        RETURNING id
      `, [event.id]);
      if ((isPostgres(database) ? Math.max(Number(changed.rowCount) || 0, changed.rows?.length || 0) : changed.changes) !== 1) continue;
      const rule = await get(database, `
        SELECT * FROM support_sla_escalation_rules
        WHERE is_active=1 AND priority=? AND event_type=? AND (department_id=? OR department_id IS NULL)
        ORDER BY CASE WHEN department_id=? THEN 0 ELSE 1 END LIMIT 1
      `, [event.priority, event.event_type, event.department_id, event.department_id]);
      if (rule) {
        await run(database, `
          INSERT INTO support_escalations
            (ticket_id,escalated_to_identity_id,sla_event_id,reason,status)
          VALUES (?, ?, ?, ?, 'OPEN')
        `, [event.ticket_id, rule.escalated_to_identity_id, event.id,
          `SLA ${event.event_type.toLowerCase().replace('_', ' ')} target breached`]);
        await run(database, 'UPDATE support_sla_events SET escalated=1 WHERE id=?', [event.id]);
        if (rule.escalated_to_identity_id) {
          await run(database, `
            INSERT INTO unified_notifications (identity_id,category,title,message,relevant_url)
            SELECT ?, 'SUPPORT', 'Support SLA breached', ?, '/admin'
            WHERE NOT EXISTS (
              SELECT 1 FROM support_notification_preferences
              WHERE identity_id=? AND assignments_enabled=0
            )
          `, [rule.escalated_to_identity_id,
            `${event.ticket_number} breached its ${event.event_type.toLowerCase().replace('_', ' ')} target.`,
            rule.escalated_to_identity_id]);
        }
      }
      await run(database, `
        INSERT INTO audit_logs (administrator_id,action,entity_type,entity_id,details)
        VALUES (NULL,'SUPPORT_SLA_BREACH','support_ticket',?,?)
      `, [String(event.ticket_id), JSON.stringify({ eventType: event.event_type, escalationRuleId: rule?.id || null })]);
      breached.push({ ticketId: event.ticket_id, eventType: event.event_type, escalationRuleId: rule?.id || null });
    }
    return breached;
  };
  if (typeof db.transaction === 'function') return db.transaction(sweep);
  if (isPostgres(db)) return sweep(db);
  db.exec('BEGIN IMMEDIATE');
  try {
    const result = await sweep(db);
    db.exec('COMMIT');
    return result;
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
}

module.exports = {
  addSlaMinutes,
  businessMinutesBetween,
  completeFirstResponse,
  createSlaEvents,
  pauseTicketSla,
  resumeTicketSla,
  runSlaSweep
};
