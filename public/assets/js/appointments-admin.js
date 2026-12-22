(() => {
  const $ = selector => document.querySelector(selector);
  const workspace = $('#adminWorkspace');
  let state = { staff: [], schedules: [], slots: [], bookings: [], employees: [], services: [] };
  const statusKeys = {
    REQUESTED: 'requested',
    CONFIRMED: 'confirmed',
    COMPLETED: 'completed',
    CANCELLED: 'appointmentCancelled',
    DECLINED: 'declined',
    NO_SHOW: 'noShow'
  };

  async function request(url, options = {}) {
    const response = await fetch(url, options);
    const result = await response.json().catch(() => ({}));
    if (!response.ok) throw Object.assign(new Error(result.error || 'Request failed'), { status: response.status });
    return result;
  }

  async function withCsrf(url, method, data) {
    const { csrfToken } = await request('/api/auth/csrf');
    return request(url, {
      method,
      headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': csrfToken },
      body: JSON.stringify(data)
    });
  }

  function option(value, label) {
    const element = document.createElement('option');
    element.value = value;
    element.textContent = label;
    return element;
  }

  function populateSelects() {
    const staffOptions = state.staff.map(staff => option(staff.id, staff.full_name));
    for (const selector of ['#scheduleStaff', '#slotStaff']) {
      const select = $(selector);
      select.replaceChildren(...staffOptions.map(item => item.cloneNode(true)));
    }
    const employees = $('#employeeSelect');
    employees.replaceChildren(...state.employees.map(employee => option(employee.identity_id, `${employee.full_name} (${employee.employee_id})`)));
    const services = $('#slotService');
    services.replaceChildren(option('', window.AppointmentsI18n.t('anyServiceSlot')));
    services.append(...state.services.map(service => option(service.id, service.name)));
  }

  function localizedStatus(status) {
    return window.AppointmentsI18n.t(statusKeys[status] || status);
  }

  function appendText(parent, tag, content) {
    const node = document.createElement(tag);
    node.textContent = content;
    parent.append(node);
    return node;
  }

  function renderBookings() {
    const root = $('#adminBookings');
    root.replaceChildren();
    if (!state.bookings.length) {
      root.textContent = window.AppointmentsI18n.t('noBookings');
      return;
    }
    for (const booking of state.bookings) {
      const card = document.createElement('article');
      card.className = 'appointment-card';
      appendText(card, 'h3', window.AppointmentsI18n.formatDate(booking.starts_at_utc));
      appendText(card, 'p', `${window.AppointmentsI18n.t('customer')}: ${booking.customer_name} · ${window.AppointmentsI18n.t('staff')}: ${booking.staff_name}`);
      appendText(card, 'p', `${window.AppointmentsI18n.t('serviceLabel')}: ${booking.service_name || window.AppointmentsI18n.t('anyService')} · ${window.AppointmentsI18n.t('status')}: ${localizedStatus(booking.status)}`);
      if (booking.customer_note) appendText(card, 'p', `${window.AppointmentsI18n.t('note')}: ${booking.customer_note}`);
      if (['REQUESTED', 'CONFIRMED'].includes(booking.status)) {
        const actions = document.createElement('form');
        actions.className = 'appointment-actions';
        const select = document.createElement('select');
        select.setAttribute('aria-label', window.AppointmentsI18n.t('updateStatus'));
        const transitions = booking.status === 'REQUESTED'
          ? ['CONFIRMED', 'DECLINED', 'CANCELLED']
          : ['COMPLETED', 'CANCELLED', 'NO_SHOW'];
        for (const status of transitions) select.append(option(status, localizedStatus(status)));
        const note = document.createElement('input');
        note.type = 'text';
        note.maxLength = 1000;
        note.setAttribute('aria-label', window.AppointmentsI18n.t('noteLabel'));
        note.placeholder = window.AppointmentsI18n.t('noteLabel');
        const save = document.createElement('button');
        save.type = 'submit';
        save.textContent = window.AppointmentsI18n.t('save');
        actions.append(select, note, save);
        actions.addEventListener('submit', event => {
          event.preventDefault();
          updateBooking(booking.id, select.value, note.value);
        });
        card.append(actions);
      }
      root.append(card);
    }
  }

  async function load() {
    const [main, employees, services] = await Promise.all([
      request('/api/admin/appointments'),
      request('/api/admin/appointments/employees'),
      request('/api/appointments/services')
    ]);
    state = { ...main, employees: employees.employees, services: services.services };
    workspace.hidden = false;
    $('#adminStatus').textContent = '';
    populateSelects();
    renderBookings();
  }

  async function updateBooking(id, status, note) {
    try {
      await withCsrf(`/api/admin/appointments/bookings/${id}`, 'PATCH', { status, note });
      $('#adminStatus').textContent = window.AppointmentsI18n.t('saved');
      await load();
    } catch (_) {
      $('#adminStatus').textContent = window.AppointmentsI18n.t('failed');
    }
  }

  function localDateTimeToIso(value, timezone) {
    const match = /^(\d{4})-(\d\d)-(\d\d)T(\d\d):(\d\d)$/.exec(value);
    if (!match) throw new Error('invalid date');
    const wanted = Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3]), Number(match[4]), Number(match[5]));
    let candidate = wanted;
    const formatter = new Intl.DateTimeFormat('en-CA', {
      timeZone: timezone, year: 'numeric', month: '2-digit', day: '2-digit',
      hour: '2-digit', minute: '2-digit', hourCycle: 'h23'
    });
    for (let attempt = 0; attempt < 4; attempt += 1) {
      const parts = Object.fromEntries(formatter.formatToParts(new Date(candidate)).map(part => [part.type, part.value]));
      const actual = Date.UTC(Number(parts.year), Number(parts.month) - 1, Number(parts.day), Number(parts.hour), Number(parts.minute));
      candidate += wanted - actual;
    }
    const check = Object.fromEntries(formatter.formatToParts(new Date(candidate)).map(part => [part.type, part.value]));
    if (Number(check.year) !== Number(match[1]) || Number(check.month) !== Number(match[2]) ||
        Number(check.day) !== Number(match[3]) || Number(check.hour) !== Number(match[4]) ||
        Number(check.minute) !== Number(match[5])) throw new Error('invalid local time');
    return new Date(candidate).toISOString();
  }

  $('#staffForm').addEventListener('submit', async event => {
    event.preventDefault();
    try {
      await withCsrf('/api/admin/appointments/staff', 'POST', { identityId: Number($('#employeeSelect').value) });
      $('#adminStatus').textContent = window.AppointmentsI18n.t('saved');
      await load();
    } catch (_) {
      $('#adminStatus').textContent = window.AppointmentsI18n.t('failed');
    }
  });

  $('#scheduleForm').addEventListener('submit', async event => {
    event.preventDefault();
    try {
      await withCsrf('/api/admin/appointments/schedules', 'POST', {
        staffId: Number($('#scheduleStaff').value),
        weekday: Number($('#scheduleWeekday').value),
        startTime: $('#scheduleStart').value,
        endTime: $('#scheduleEnd').value,
        timezone: $('#scheduleTimezone').value.trim(),
        effectiveFrom: $('#scheduleFrom').value,
        effectiveTo: $('#scheduleTo').value || null
      });
      $('#adminStatus').textContent = window.AppointmentsI18n.t('saved');
      await load();
    } catch (_) {
      $('#adminStatus').textContent = window.AppointmentsI18n.t('failed');
    }
  });

  $('#slotForm').addEventListener('submit', async event => {
    event.preventDefault();
    try {
      const timezone = $('#slotTimezone').value.trim();
      await withCsrf('/api/admin/appointments/slots', 'POST', {
        staffId: Number($('#slotStaff').value),
        serviceId: $('#slotService').value || null,
        startsAt: localDateTimeToIso($('#slotStart').value, timezone),
        endsAt: localDateTimeToIso($('#slotEnd').value, timezone),
        timezone
      });
      $('#adminStatus').textContent = window.AppointmentsI18n.t('saved');
      await load();
    } catch (_) {
      $('#adminStatus').textContent = window.AppointmentsI18n.t('failed');
    }
  });

  window.addEventListener('appointments:languagechange', () => {
    populateSelects();
    renderBookings();
  });
  load().catch(error => {
    $('#adminStatus').textContent = error.status === 401 || error.status === 403
      ? window.AppointmentsI18n.t('noAdminAccess')
      : window.AppointmentsI18n.t('failed');
  });
})();
