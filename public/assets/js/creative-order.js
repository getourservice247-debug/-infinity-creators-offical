(() => {
  const form = document.getElementById('crmOrderForm');
  const status = document.getElementById('orderStatus');
  const category = document.getElementById('orderCategory');
  const serviceSelect = document.getElementById('orderService');
  const packageSelect = document.getElementById('orderPackage');
  const price = document.getElementById('orderPrice');
  const addonFieldset = document.getElementById('orderAddons');
  const addonList = document.getElementById('orderAddonList');
  const query = new URLSearchParams(window.location.search);
  let catalogue = { categories: [], services: [] };
  let currentRequestKey = createRequestKey();

  function createRequestKey() {
    if (crypto.randomUUID) return crypto.randomUUID();
    return Array.from(crypto.getRandomValues(new Uint8Array(24)), value => value.toString(16).padStart(2, '0')).join('');
  }

  function money(minor, currency) {
    return `${currency} ${(Number(minor) / 100).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
  }

  function currentService() {
    return catalogue.services.find(service => service.id === Number(serviceSelect.value));
  }

  function renderServiceOptions(preferredSlug) {
    const categoryId = Number(category.value);
    const options = catalogue.services.filter(service => service.category_id === categoryId);
    serviceSelect.replaceChildren();
    for (const service of options) {
      const option = document.createElement('option');
      option.value = String(service.id);
      option.textContent = service.name;
      option.dataset.slug = service.slug;
      serviceSelect.append(option);
    }
    if (preferredSlug && options.some(service => service.slug === preferredSlug)) {
      serviceSelect.value = String(options.find(service => service.slug === preferredSlug).id);
    }
    renderPackages();
  }

  function renderPackages(preferredPackageId) {
    const service = currentService();
    packageSelect.replaceChildren();
    addonList.replaceChildren();
    if (!service) {
      packageSelect.disabled = true;
      addonFieldset.hidden = true;
      price.textContent = 'No service is available in this category.';
      return;
    }
    packageSelect.disabled = false;
    const custom = document.createElement('option');
    custom.value = '';
    custom.textContent = service.pricing_type === 'QUOTE_ONLY' || !service.packages.length
      ? 'Request a custom quotation'
      : 'Select a package';
    packageSelect.append(custom);
    for (const item of service.packages) {
      const option = document.createElement('option');
      option.value = String(item.id);
      option.textContent = `${item.name} — ${money(item.price_minor, item.currency)} · ${item.delivery_days} days`;
      packageSelect.append(option);
    }
    if (preferredPackageId && service.packages.some(item => item.id === Number(preferredPackageId))) {
      packageSelect.value = String(preferredPackageId);
    }
    const selected = service.packages.find(item => item.id === Number(packageSelect.value));
    price.textContent = selected
      ? `Configured total: ${money(selected.price_minor, selected.currency)}. Optional add-ons are shown separately.`
      : service.pricing_type === 'QUOTE_ONLY' || !service.packages.length
        ? 'This service requires a custom quotation. No price will be charged until a quotation is approved.'
        : 'Select a configured package to see its price.';
    addonFieldset.hidden = service.addons.length === 0;
    for (const item of service.addons) {
      const label = document.createElement('label');
      label.className = 'creative-addon';
      const checkbox = document.createElement('input');
      checkbox.type = 'checkbox';
      checkbox.value = String(item.id);
      checkbox.name = 'addon';
      const caption = document.createElement('span');
      caption.textContent = `${item.name} — ${money(item.price_minor, item.currency)}`;
      label.append(checkbox, caption);
      addonList.append(label);
    }
  }

  async function loadCatalogue() {
    const response = await fetch('/api/creative/catalogue', { headers: { Accept: 'application/json' } });
    const data = await response.json();
    if (!response.ok) throw new Error(data.error || 'The service catalogue could not be loaded');
    catalogue = data;
    category.replaceChildren();
    for (const item of catalogue.categories) {
      const option = document.createElement('option');
      option.value = String(item.id);
      option.textContent = item.name;
      category.append(option);
    }
    const requestedService = catalogue.services.find(service => service.slug === query.get('service'));
    if (requestedService) category.value = String(requestedService.category_id);
    renderServiceOptions(requestedService?.slug);
    if (query.has('package')) renderPackages(query.get('package'));
  }

  category.addEventListener('change', () => renderServiceOptions());
  serviceSelect.addEventListener('change', () => renderPackages());
  packageSelect.addEventListener('change', () => renderPackages(packageSelect.value));

  form.addEventListener('submit', async event => {
    event.preventDefault();
    const submit = form.querySelector('button[type="submit"]');
    submit.disabled = true;
    status.textContent = 'Submitting your order…';
    try {
      const csrfResponse = await fetch('/api/auth/csrf', { headers: { Accept: 'application/json' } });
      const csrf = await csrfResponse.json();
      if (!csrfResponse.ok) throw new Error('Please sign in to submit a service order. Use My account to sign in.');
      const data = new FormData(form);
      data.set('serviceId', serviceSelect.value);
      data.set('packageId', packageSelect.value);
      data.set('addonIds', JSON.stringify(Array.from(form.querySelectorAll('input[name="addon"]:checked'), input => Number(input.value))));
      const response = await fetch('/api/creative/orders', {
        method: 'POST',
        headers: { 'X-CSRF-Token': csrf.csrfToken, 'Idempotency-Key': currentRequestKey, Accept: 'application/json' },
        body: data
      });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error || 'The order could not be submitted');
      status.textContent = result.duplicate
        ? `This request was already received: ${result.orderNumber}.`
        : `Order submitted: ${result.orderNumber}. Configured total: ${money(result.totalMinor, result.currency)}.`;
      form.reset();
      currentRequestKey = createRequestKey();
      renderServiceOptions();
    } catch (error) {
      status.textContent = error.message || 'The order could not be submitted.';
    } finally {
      submit.disabled = false;
    }
  });

  loadCatalogue().catch(error => {
    status.textContent = error.message || 'The service catalogue could not be loaded.';
  });
})();
