(() => {
  const grid = document.getElementById('portfolioGrid');
  const status = document.getElementById('portfolioStatus');

  async function load() {
    try {
      const response = await fetch('/api/creative/portfolio', { headers: { Accept: 'application/json' } });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || 'Portfolio could not be loaded');
      grid.replaceChildren();
      if (!data.projects.length) {
        status.textContent = 'There are no approved public reviews yet.';
        return;
      }
      status.textContent = `${data.projects.length} approved review${data.projects.length === 1 ? '' : 's'}`;
      for (const review of data.projects) {
        const card = document.createElement('article');
        card.className = 'creative-card';
        const service = document.createElement('p');
        service.className = 'creative-card-label';
        service.textContent = review.service_name;
        const rating = document.createElement('h2');
        rating.textContent = `${review.rating} / 5`;
        const comment = document.createElement('p');
        comment.textContent = review.comment || 'Customer rating';
        const date = document.createElement('time');
        date.dateTime = review.created_at;
        date.textContent = new Date(review.created_at).toLocaleDateString();
        card.append(service, rating, comment, date);
        grid.append(card);
      }
    } catch (error) {
      status.textContent = error.message || 'Portfolio could not be loaded.';
    }
  }

  document.querySelector('.nav-toggle').addEventListener('click', event => {
    const nav = document.getElementById('portfolio-nav');
    const expanded = event.currentTarget.getAttribute('aria-expanded') === 'true';
    event.currentTarget.setAttribute('aria-expanded', String(!expanded));
    nav.classList.toggle('open', !expanded);
  });
  load();
})();
