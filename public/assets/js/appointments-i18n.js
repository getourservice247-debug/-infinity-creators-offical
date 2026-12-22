(() => {
  const dictionaries = {
    en: {
      appointments: 'Appointments',
      home: 'Home',
      account: 'My account',
      admin: 'Appointment administration',
      intro: 'Choose a service and a time that works for you.',
      translationNote: 'Urdu wording is a preliminary interface translation and has not undergone professional translation review.',
      language: 'Language',
      english: 'English',
      urdu: 'اردو',
      service: 'Service',
      anyService: 'Any available service',
      availableTimes: 'Available times',
      loadTimes: 'Find available times',
      requestAppointment: 'Request appointment',
      note: 'Note for the team (optional)',
      signInToBook: 'Sign in as a customer to request an appointment.',
      yourAppointments: 'Your appointments',
      loading: 'Loading…',
      noSlots: 'No matching times are currently available.',
      noBookings: 'You have no appointments yet.',
      cancel: 'Cancel',
      staff: 'Staff',
      status: 'Status',
      dateTime: 'Date and time',
      serviceLabel: 'Service',
      requestSent: 'Your appointment request was sent.',
      cancelled: 'Appointment cancelled.',
      failed: 'Something went wrong. Please try again.',
      adminIntro: 'Manage appointment staff, schedules, availability, and booking status.',
      addStaff: 'Add appointment staff',
      employee: 'Organization employee',
      add: 'Add',
      schedule: 'Create a weekly schedule',
      weekday: 'Day of week',
      sunday: 'Sunday',
      monday: 'Monday',
      tuesday: 'Tuesday',
      wednesday: 'Wednesday',
      thursday: 'Thursday',
      friday: 'Friday',
      saturday: 'Saturday',
      startTime: 'Start time',
      endTime: 'End time',
      timezone: 'IANA timezone',
      effectiveFrom: 'Effective from',
      effectiveTo: 'Effective to (optional)',
      saveSchedule: 'Save schedule',
      createSlot: 'Add available slot',
      startDateTime: 'Start date and time',
      endDateTime: 'End date and time',
      slotService: 'Service (optional)',
      anyServiceSlot: 'Any service',
      saveSlot: 'Add slot',
      bookings: 'Bookings',
      customer: 'Customer',
      actions: 'Actions',
      updateStatus: 'Update status',
      requested: 'Requested',
      confirmed: 'Confirmed',
      completed: 'Completed',
      declined: 'Declined',
      noShow: 'No-show',
      appointmentCancelled: 'Cancelled',
      noteLabel: 'Staff note (optional)',
      save: 'Save',
      noAdminAccess: 'Sign in with an appointment-management permission to continue.',
      saved: 'Saved.',
      employeesUnavailable: 'No eligible organization employees are available.',
      history: 'Status history',
      request: 'Request'
    },
    ur: {
      appointments: 'ملاقاتیں',
      home: 'ہوم',
      account: 'میرا اکاؤنٹ',
      admin: 'ملاقاتوں کا انتظام',
      intro: 'اپنی سہولت کے مطابق سروس اور وقت منتخب کریں۔',
      translationNote: 'اردو عبارت ابتدائی انٹرفیس ترجمہ ہے اور اس کا پیشہ ورانہ ترجمہ جائزہ نہیں لیا گیا۔',
      language: 'زبان',
      english: 'English',
      urdu: 'اردو',
      service: 'سروس',
      anyService: 'کوئی بھی دستیاب سروس',
      availableTimes: 'دستیاب اوقات',
      loadTimes: 'دستیاب اوقات تلاش کریں',
      requestAppointment: 'ملاقات کی درخواست',
      note: 'ٹیم کے لیے نوٹ (اختیاری)',
      signInToBook: 'ملاقات کی درخواست کے لیے بطور صارف سائن اِن کریں۔',
      yourAppointments: 'آپ کی ملاقاتیں',
      loading: 'لوڈ ہو رہا ہے…',
      noSlots: 'فی الحال کوئی موزوں وقت دستیاب نہیں۔',
      noBookings: 'ابھی آپ کی کوئی ملاقات نہیں۔',
      cancel: 'منسوخ کریں',
      staff: 'عملہ',
      status: 'حالت',
      dateTime: 'تاریخ اور وقت',
      serviceLabel: 'سروس',
      requestSent: 'آپ کی ملاقات کی درخواست بھیج دی گئی ہے۔',
      cancelled: 'ملاقات منسوخ کر دی گئی۔',
      failed: 'کچھ غلط ہوا۔ دوبارہ کوشش کریں۔',
      adminIntro: 'ملاقات کے عملے، شیڈول، دستیابی اور بکنگ کی حالت کا انتظام کریں۔',
      addStaff: 'ملاقات کا عملہ شامل کریں',
      employee: 'ادارے کا ملازم',
      add: 'شامل کریں',
      schedule: 'ہفتہ وار شیڈول بنائیں',
      weekday: 'ہفتے کا دن',
      sunday: 'اتوار',
      monday: 'پیر',
      tuesday: 'منگل',
      wednesday: 'بدھ',
      thursday: 'جمعرات',
      friday: 'جمعہ',
      saturday: 'ہفتہ',
      startTime: 'شروع ہونے کا وقت',
      endTime: 'اختتام کا وقت',
      timezone: 'IANA ٹائم زون',
      effectiveFrom: 'لاگو ہونے کی تاریخ',
      effectiveTo: 'اختتام کی تاریخ (اختیاری)',
      saveSchedule: 'شیڈول محفوظ کریں',
      createSlot: 'دستیاب وقت شامل کریں',
      startDateTime: 'شروع کی تاریخ اور وقت',
      endDateTime: 'اختتام کی تاریخ اور وقت',
      slotService: 'سروس (اختیاری)',
      anyServiceSlot: 'کوئی بھی سروس',
      saveSlot: 'وقت شامل کریں',
      bookings: 'بکنگز',
      customer: 'صارف',
      actions: 'اقدامات',
      updateStatus: 'حالت تبدیل کریں',
      requested: 'درخواست موصول',
      confirmed: 'تصدیق شدہ',
      completed: 'مکمل',
      declined: 'مسترد',
      noShow: 'غیر حاضر',
      appointmentCancelled: 'منسوخ',
      noteLabel: 'عملے کا نوٹ (اختیاری)',
      save: 'محفوظ کریں',
      noAdminAccess: 'جاری رکھنے کے لیے ملاقاتوں کے انتظام کی اجازت کے ساتھ سائن اِن کریں۔',
      saved: 'محفوظ ہو گیا۔',
      employeesUnavailable: 'کوئی اہل ادارہ جاتی ملازم دستیاب نہیں۔',
      history: 'حالت کی تاریخ',
      request: 'درخواست'
    }
  };
  const languageKey = 'infinity-creators-language';
  let language = 'en';
  let timezone = Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';

  function applyLanguage(next) {
    language = next === 'ur' ? 'ur' : 'en';
    document.documentElement.lang = language === 'ur' ? 'ur' : 'en';
    document.documentElement.dir = language === 'ur' ? 'rtl' : 'ltr';
    document.querySelectorAll('[data-i18n]').forEach(element => {
      const translated = dictionaries[language][element.dataset.i18n];
      if (translated) element.textContent = translated;
    });
    document.querySelectorAll('[data-i18n-placeholder]').forEach(element => {
      const translated = dictionaries[language][element.dataset.i18nPlaceholder];
      if (translated) element.setAttribute('placeholder', translated);
    });
    document.querySelectorAll('[data-language-selector]').forEach(select => {
      select.value = language;
    });
    window.dispatchEvent(new CustomEvent('appointments:languagechange', { detail: { language } }));
  }

  async function saveLanguage(next) {
    applyLanguage(next);
    try { localStorage.setItem(languageKey, language); } catch (_) {}
    try {
      const csrfResponse = await fetch('/api/auth/csrf');
      if (!csrfResponse.ok) return;
      const { csrfToken } = await csrfResponse.json();
      await fetch('/api/preferences', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': csrfToken },
        body: JSON.stringify({ language })
      });
    } catch (_) {}
  }

  document.querySelectorAll('[data-language-selector]').forEach(select => {
    select.addEventListener('change', () => saveLanguage(select.value));
  });

  let savedLanguage = 'en';
  try { savedLanguage = localStorage.getItem(languageKey) || 'en'; } catch (_) {}
  applyLanguage(savedLanguage);
  fetch('/api/preferences').then(response => response.ok ? response.json() : null).then(result => {
    if (result?.preferences?.language === 'en' || result?.preferences?.language === 'ur') {
      applyLanguage(result.preferences.language);
      try { localStorage.setItem(languageKey, language); } catch (_) {}
    }
    if (result?.preferences?.timezone) timezone = result.preferences.timezone;
  }).catch(() => {});

  window.AppointmentsI18n = {
    t(key) { return dictionaries[language][key] || dictionaries.en[key] || key; },
    get language() { return language; },
    get timezone() { return timezone; },
    formatDate(value, timezone) {
      return new Intl.DateTimeFormat(language === 'ur' ? 'ur-PK' : 'en-PK', {
        dateStyle: 'medium', timeStyle: 'short', timeZone: timezone || this.timezone
      }).format(new Date(value));
    }
  };
})();
