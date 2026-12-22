(() => {
  const revealSelector = [
    '[data-motion="reveal"]',
    '.ic-card',
    '.division-card',
    '.quick-link',
    '.category-card',
    '.step-card',
    '.stat-card',
    '.recent-card',
    '.service-card',
    '.course-card',
    '.profile-card',
    '.department-card',
    '.verification-card',
    '.verification-result',
    '.profile-document',
    '.enterprise-metric',
    '.enterprise-secondary-metrics > article',
    '.enterprise-panel',
    '.admin-panel',
    '.support-ticket-card',
    '.service-order-card',
    '.portfolio-card',
    '.page-breadcrumb',
    '.timeline-item',
    '.activity-item',
    '.ic-ai-message',
    '.ic-grid > article',
    '.card-grid > article',
    '.steps > article'
  ].join(',');
  const reducedMotion = window.matchMedia?.('(prefers-reduced-motion: reduce)');
  const feedbackSelector = '[role="status"],.form-status,.ic-status,.toast,.notification';
  let intersectionObserver = null;
  let mutationObserver = null;

  function isReducedMotion() {
    return Boolean(reducedMotion?.matches);
  }

  function revealImmediately(element) {
    element.classList.add('ic-motion-visible');
  }

  function createIntersectionObserver() {
    if (intersectionObserver || !('IntersectionObserver' in window) || isReducedMotion()) return;
    intersectionObserver = new IntersectionObserver(entries => {
      entries.forEach(entry => {
        if (!entry.isIntersecting) return;
        revealImmediately(entry.target);
        intersectionObserver.unobserve(entry.target);
      });
    }, { threshold: 0.12, rootMargin: '0px 0px -18px 0px' });
  }

  function track(element) {
    if (!element || element.nodeType !== 1 || element.hasAttribute('data-motion-none')) return;
    if (element.classList.contains('reveal') || element.classList.contains('ic-motion-item')) return;
    if (element.closest('[data-motion-none], .reveal')) return;

    element.classList.add('ic-motion-item');
    const siblings = Array.from(element.parentElement?.children || [])
      .filter(sibling => sibling.matches(revealSelector));
    const stagger = Math.min(siblings.indexOf(element), 5);
    if (stagger > 0) element.style.setProperty('--ic-motion-delay', `${stagger * 32}ms`);

    if (isReducedMotion() || !('IntersectionObserver' in window)) {
      revealImmediately(element);
      return;
    }

    createIntersectionObserver();
    intersectionObserver.observe(element);
  }

  function refresh(scope = document) {
    if (scope.nodeType === 1 && scope.matches(revealSelector)) track(scope);
    scope.querySelectorAll?.(revealSelector).forEach(track);
  }

  function animateFeedback(element) {
    if (!element || element.nodeType !== 1) return;
    const feedback = element.matches(feedbackSelector) ? element : element.closest(feedbackSelector);
    if (!feedback) return;
    feedback.classList.remove('ic-motion-feedback');
    window.requestAnimationFrame(() => {
      if (feedback.isConnected) feedback.classList.add('ic-motion-feedback');
    });
  }

  function stopObservers() {
    intersectionObserver?.disconnect();
    mutationObserver?.disconnect();
    intersectionObserver = null;
    mutationObserver = null;
  }

  if (!document.body) return;
  document.documentElement.classList.add('ic-motion-ready');
  refresh();

  if ('MutationObserver' in window && !isReducedMotion()) {
    mutationObserver = new MutationObserver(records => {
      records.forEach(record => {
        animateFeedback(record.target);
        record.addedNodes.forEach(node => {
          if (node.nodeType !== 1) return;
          refresh(node);
          animateFeedback(node);
          node.querySelectorAll?.(feedbackSelector).forEach(animateFeedback);
        });
      });
    });
    mutationObserver.observe(document.body, { childList: true, characterData: true, subtree: true });
  }

  reducedMotion?.addEventListener?.('change', event => {
    if (!event.matches) return;
    document.querySelectorAll('.ic-motion-item').forEach(revealImmediately);
    stopObservers();
  });

  window.addEventListener('pagehide', stopObservers, { once: true });
  window.InfinityMotion = Object.freeze({ refresh });
})();
