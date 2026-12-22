(() => {
  const search = document.getElementById('helpSearch');
  const articlesPanel = document.getElementById('helpArticles');
  const faqsPanel = document.getElementById('helpFaqs');
  const detailPanel = document.getElementById('helpArticleDetail');
  const status = document.getElementById('helpStatus');
  let timer;

  function node(tag, text, className) {
    const item = document.createElement(tag);
    if (text !== undefined && text !== null) item.textContent = text;
    if (className) item.className = className;
    return item;
  }

  async function api(url, options = {}) {
    const response = await fetch(url, options);
    const body = await response.json();
    if (!response.ok) throw new Error(body.error || 'Request failed');
    return body;
  }

  async function openArticle(slug) {
    try {
      const { article } = await api(`/api/help/articles/${encodeURIComponent(slug)}`);
      detailPanel.replaceChildren();
      detailPanel.hidden = false;
      detailPanel.append(node('h2', article.title), node('p', article.category), node('p', article.content));
      detailPanel.lastChild.style.whiteSpace = 'pre-wrap';
      if (article.video_url) {
        try {
          const video = new URL(article.video_url);
          if (['https:', 'http:'].includes(video.protocol)) {
            const link = node('a', 'Open related video');
            link.href = video.href;
            link.target = '_blank';
            link.rel = 'noopener noreferrer';
            detailPanel.append(link);
          }
        } catch (_) {
          status.textContent = 'This article has an invalid video link.';
        }
      }
      detailPanel.scrollIntoView({ behavior: 'smooth', block: 'start' });
    } catch (error) {
      status.textContent = error.message;
    }
  }

  async function feedback(faqId, helpful) {
    try {
      const csrf = await api('/api/auth/csrf');
      await api(`/api/help/faqs/${faqId}/feedback`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': csrf.csrfToken },
        body: JSON.stringify({ helpful })
      });
      status.textContent = 'Thank you for your feedback.';
    } catch (error) {
      status.textContent = error.message;
    }
  }

  async function loadHelp() {
    try {
      const query = search.value.trim();
      const params = new URLSearchParams();
      if (query) params.set('q', query);
      const [articleData, faqData] = await Promise.all([
        api(`/api/help/articles?${params}`),
        api(`/api/help/faqs?${params}`)
      ]);
      articlesPanel.replaceChildren();
      if (!articleData.articles.length) articlesPanel.append(node('p', 'No help articles found.'));
      articleData.articles.forEach(article => {
        const card = node('article', null, 'category-card');
        const title = node('button', article.title);
        title.type = 'button';
        title.addEventListener('click', () => openArticle(article.slug));
        card.append(title, node('p', article.summary || ''), node('small', `${article.category} · ${article.view_count} views`));
        articlesPanel.append(card);
      });
      faqsPanel.replaceChildren();
      if (!faqData.faqs.length) faqsPanel.append(node('p', 'No FAQs found.'));
      faqData.faqs.forEach(faq => {
        const details = document.createElement('details');
        details.append(node('summary', faq.question), node('p', faq.answer));
        const controls = node('div', null, 'support-actions');
        controls.append(node('span', `Helpful: ${faq.helpful_count} · Not helpful: ${faq.not_helpful_count}`));
        const yes = node('button', 'Helpful');
        yes.type = 'button';
        yes.addEventListener('click', () => feedback(faq.id, true));
        const no = node('button', 'Not helpful');
        no.type = 'button';
        no.addEventListener('click', () => feedback(faq.id, false));
        controls.append(yes, no);
        details.append(controls);
        faqsPanel.append(details);
      });
    } catch (error) {
      status.textContent = error.message;
    }
  }

  search.addEventListener('input', () => {
    window.clearTimeout(timer);
    timer = window.setTimeout(loadHelp, 250);
  });
  loadHelp();
})();
