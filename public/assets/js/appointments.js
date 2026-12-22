(() => {
  const $ = selector => document.querySelector(selector);
  const serviceSelect = $('#appointmentService');
  const slotsRoot = $('#appointmentSlots');
  const bookingsRoot = $('#myAppointments');
  let slotData = [];
  let bookingData = [];

  async function jsonRequest(url, options = {}) {
    const response = await fetch(url, options);
    const body = await response.json().catch(() => ({}));
    if (!response.ok) throw Object.assign(new Error(body.error || 'Request failed'), { status: response.status });
    return body;
  }

  async function csrf() {
    return (await jsonRequest('/api/auth/csrf')).csrfToken;
  }

  function button(label, action) {
    const element = document.createElement('button');
    element.type = 'button';
    element.textContent = label;
    element.addEventListener('click', action);
    return element;
  }

  function renderSlots() {
    slotsRoot.replaceChildren();
    if (!slotData.length) {
      slotsRoot.textContent = window.AppointmentsI18n.t('noSlots');
      return;
    }
    for (const slot of slotData) {
      const card = document.createElement('article');
      card.className = 'appointment-card';
      const heading = document.createElement('h3');
      heading.textContent = window.AppointmentsI18n.formatDate(slot.starts_at_utc);
      const detail = document.createElement('p');
      detail.textContent = `${window.AppointmentsI18n.t('staff')}: ${slot.staff_name} · ${window.AppointmentsI18n.t('serviceLabel')}: ${slot.service_name || window.AppointmentsI18n.t('anyService')}`;
      card.append(heading, detail, button(window.AppointmentsI18n.t('request'), () => book(slot)));
      slotsRoot.append(card);
    }
  }

  function renderBookings() {
    bookingsRoot.replaceChildren();
    if (!bookingData.length) {
      bookingsRoot.textContent = window.AppointmentsI18n.t('noBookings');
      return;
    }
    for (const booking of bookingData) {
      const card = document.createElement('article');
      card.className = 'appointment-card';
      const heading = document.createElement('h3');
      heading.textContent = window.AppointmentsI18n.formatDate(booking.starts_at_utc);
      const detail = document.createElement('p');
      detail.textContent = `${window.AppointmentsI18n.t('staff')}: ${booking.staff_name} · ${window.AppointmentsI18n.t('serviceLabel')}: ${booking.service_name || window.AppointmentsI18n.t('anyService')} · ${window.AppointmentsI18n.t('status')}: ${booking.status}`;
      card.append(heading, detail);
      if (['REQUESTED', 'CONFIRMED'].includes(booking.status)) {
        card.append(button(window.AppointmentsI18n.t('cancel'), () => cancel(booking.id)));
      }
      bookingsRoot.append(card);
    }
  }

  async function loadServices() {
    const { services } = await jsonRequest('/api/appointments/services');
    for (const service of services) {
      const option = document.createElement('option');
      option.value = service.id;
      option.textContent = service.name;
      serviceSelect.append(option);
    }
  }

  async function loadSlots(event) {
    event?.preventDefault();
    const status = $('#appointmentStatus');
    status.textContent = window.AppointmentsI18n.t('loading');
    const from = new Date();
    const to = new Date(from.getTime() + 30 * 86400000);
    const query = new URLSearchParams({ from: from.toISOString(), to: to.toISOString() });
    if (serviceSelect.value) query.set('serviceId', serviceSelect.value);
    try {
      slotData = (await jsonRequest(`/api/appointments/slots?${query}`)).slots;
      status.textContent = '';
      renderSlots();
    } catch (_) {
      status.textContent = window.AppointmentsI18n.t('failed');
    }
  }

  async function loadBookings() {
    try {
      bookingData = (await jsonRequest('/api/appointments/bookings')).bookings;
      $('#bookingStatus').textContent = '';
    } catch (error) {
      bookingData = [];
      $('#bookingStatus').textContent = error.status === 401
        ? window.AppointmentsI18n.t('signInToBook')
        : window.AppointmentsI18n.t('failed');
    }
    renderBookings();
  }

  async function book(slot) {
    const status = $('#appointmentStatus');
    status.textContent = window.AppointmentsI18n.t('loading');
    try {
      const csrfToken = await csrf();
      await jsonRequest('/api/appointments/bookings', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': csrfToken },
        body: JSON.stringify({
          slotId: slot.id,
          serviceId: serviceSelect.value || slot.service_id || null,
          timezone: window.AppointmentsI18n.timezone || slot.timezone,
          note: $('#appointmentNote').value.trim()
        })
      });
      status.textContent = window.AppointmentsI18n.t('requestSent');
      await Promise.all([loadSlots(), loadBookings()]);
    } catch (error) {
      status.textContent = error.status === 401 ? window.AppointmentsI18n.t('signInToBook') : window.AppointmentsI18n.t('failed');
    }
  }

  async function cancel(id) {
    try {
      const csrfToken = await csrf();
      await jsonRequest(`/api/appointments/bookings/${id}/cancel`, {
        method: 'POST', headers: { 'X-CSRF-Token': csrfToken }
      });
      $('#bookingStatus').textContent = window.AppointmentsI18n.t('cancelled');
      await Promise.all([loadSlots(), loadBookings()]);
    } catch (_) {
      $('#bookingStatus').textContent = window.AppointmentsI18n.t('failed');
    }
  }

  $('#appointmentSearch').addEventListener('submit', loadSlots);
  window.addEventListener('appointments:languagechange', () => {
    renderSlots();
    renderBookings();
  });
  Promise.all([loadServices(), loadBookings()]).then(() => loadSlots()).catch(() => {
    $('#appointmentStatus').textContent = window.AppointmentsI18n.t('failed');
  });
})();
