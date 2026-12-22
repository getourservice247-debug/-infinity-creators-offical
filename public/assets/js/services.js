(() => {
  const grid = document.getElementById('serviceGrid');
  const status = document.getElementById('serviceStatus');
  const category = document.getElementById('serviceCategory');
  const search = document.getElementById('serviceSearch');
  let catalogue = { categories: [], services: [] };

  const money = (minor, currency) => `${currency} ${(Number(minor) / 100).toLocaleString(undefined, {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2
  })}`;

  function render() {
    const categorySlug = category.value;
    const query = search.value.trim().toLocaleLowerCase();
    const services = catalogue.services.filter(service => (!categorySlug || service.category_slug === categorySlug) &&
      (!query || `${service.name} ${service.description || ''} ${service.category_name}`.toLocaleLowerCase().includes(query)));
    grid.replaceChildren();
    if (!services.length) {
      status.textContent = 'No configured services match these filters.';
      return;
    }
    status.textContent = `${services.length} service${services.length === 1 ? '' : 's'} available`;
    for (const service of services) {
      const card = document.createElement('article');
      card.className = 'creative-card';
      const label = document.createElement('p');
      label.className = 'creative-card-label';
      label.textContent = service.category_name;
      const title = document.createElement('h3');
      title.textContent = service.name;
      const description = document.createElement('p');
      description.textContent = service.description || 'Contact us to discuss this service.';
      const price = document.createElement('p');
      price.className = 'creative-price';
      if (service.pricing_type === 'QUOTE_ONLY') {
        price.textContent = 'Custom quotation';
      } else if (service.packages.length) {
        const minimum = Math.min(...service.packages.map(item => Number(item.price_minor)));
        price.textContent = service.pricing_type === 'FIXED'
          ? money(minimum, service.currency)
          : `Starting at ${money(minimum, service.currency)}`;
      } else {
        price.textContent = service.pricing_type === 'STARTING_AT'
          ? `Starting at ${money(service.indicative_price_minor, service.currency)}`
          : money(service.indicative_price_minor, service.currency);
      }
      const delivery = document.createElement('p');
      delivery.textContent = service.estimated_days > 0
        ? `Estimated delivery: ${service.estimated_days} days`
        : 'Delivery estimate provided after requirements review';
      const packageList = document.createElement('ul');
      packageList.className = 'creative-package-list';
      for (const item of service.packages) {
        const line = document.createElement('li');
        line.textContent = `${item.name}: ${money(item.price_minor, item.currency)} · ${item.delivery_days} days · ${item.revision_count} revisions`;
        packageList.append(line);
      }
      const actions = document.createElement('div');
      actions.className = 'creative-card-actions';
      const orderLink = document.createElement('a');
      orderLink.className = 'creative-button';
      orderLink.textContent = service.pricing_type === 'QUOTE_ONLY' ? 'Request a quotation' : 'Order this service';
      orderLink.href = `/service-order?service=${encodeURIComponent(service.slug)}`;
      const detailsLink = document.createElement('a');
      detailsLink.className = 'creative-text-link';
      detailsLink.textContent = 'Service details';
      detailsLink.href = `/service-order?service=${encodeURIComponent(service.slug)}`;
      actions.append(orderLink, detailsLink);
      card.append(label, title, description, price, delivery, packageList, actions);
      grid.append(card);
    }
  }

  async function load() {
    try {
      const response = await fetch('/api/creative/catalogue', { headers: { Accept: 'application/json' } });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || 'Could not load services');
      catalogue = data;
      for (const item of catalogue.categories) {
        const option = document.createElement('option');
        option.value = item.slug;
        option.textContent = item.name;
        category.append(option);
      }
      render();
    } catch (error) {
      status.textContent = error.message || 'Services could not be loaded.';
    }
  }

  document.getElementById('serviceFilters').addEventListener('submit', event => event.preventDefault());
  category.addEventListener('change', render);
  search.addEventListener('input', render);
  document.querySelector('.nav-toggle').addEventListener('click', event => {
    const nav = document.getElementById('services-nav');
    const expanded = event.currentTarget.getAttribute('aria-expanded') === 'true';
    event.currentTarget.setAttribute('aria-expanded', String(!expanded));
    nav.classList.toggle('open', !expanded);
  });
  load();
})();
