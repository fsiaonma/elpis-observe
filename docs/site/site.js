(function () {
  const SITE_LANG_KEY = 'observe.site.lang';
  // Shared with dashboard/src/lib/i18n.ts so clicking into demo/ keeps the selected language.
  const APP_LANG_KEY = 'observe.language';

  const TITLES = {
    en: 'elpis-observe · Trace observability with nothing invented',
    zh: 'elpis-observe · Agent 与 RAG 运行观测，所见皆为原始记录',
  };

  function setLang(lang) {
    const normalized = lang === 'zh' ? 'zh' : 'en';
    document.documentElement.lang = normalized === 'zh' ? 'zh-CN' : 'en';
    document.title = TITLES[normalized];
    document.querySelectorAll('[data-lang]').forEach((el) => {
      if (el.closest('.lang-switch')) return;
      const show = el.getAttribute('data-lang') === normalized;
      if (show) el.removeAttribute('hidden');
      else el.setAttribute('hidden', '');
    });
    document.querySelectorAll('.lang-switch button').forEach((btn) => {
      btn.classList.toggle('active', btn.dataset.lang === normalized);
    });
    try {
      localStorage.setItem(SITE_LANG_KEY, normalized);
      localStorage.setItem(APP_LANG_KEY, normalized);
    } catch (_) {
      /* ignore */
    }
  }

  document.querySelectorAll('.lang-switch button').forEach((btn) => {
    btn.addEventListener('click', () => setLang(btn.dataset.lang || 'en'));
  });

  let initial = 'en';
  try {
    initial = localStorage.getItem(SITE_LANG_KEY) || localStorage.getItem(APP_LANG_KEY) || 'en';
  } catch (_) {
    /* ignore */
  }
  setLang(initial);

  /** Blocks rise into place the first time they are scrolled into view. */
  function initReveal() {
    const reduced = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    if (reduced || !('IntersectionObserver' in window)) {
      return;
    }
    const targets = document.querySelectorAll(
      '.section-head, .feature-card, .compare-table, .elpis-band',
    );
    const observer = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          if (entry.isIntersecting) {
            entry.target.classList.add('is-in');
            observer.unobserve(entry.target);
          }
        }
      },
      { rootMargin: '0px 0px -8% 0px', threshold: 0.05 },
    );
    targets.forEach((el) => {
      const index = el.parentElement ? Array.prototype.indexOf.call(el.parentElement.children, el) : 0;
      el.style.setProperty('--d', `${(index % 4) * 70}ms`);
      el.classList.add('reveal');
      observer.observe(el);
    });
  }

  /** Cards are lit from where the pointer is. */
  function initSpotlight() {
    document.addEventListener(
      'pointermove',
      (event) => {
        const card = event.target instanceof Element ? event.target.closest('.feature-card') : null;
        if (!card) {
          return;
        }
        const rect = card.getBoundingClientRect();
        card.style.setProperty('--mx', `${event.clientX - rect.left}px`);
        card.style.setProperty('--my', `${event.clientY - rect.top}px`);
      },
      { passive: true },
    );
  }

  initReveal();
  initSpotlight();

  document.querySelectorAll('[data-copy]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const text = btn.getAttribute('data-copy') || '';
      try {
        await navigator.clipboard.writeText(text);
        const prev = btn.textContent;
        btn.textContent = document.documentElement.lang.startsWith('zh') ? '已复制' : 'Copied';
        setTimeout(() => {
          btn.textContent = prev;
        }, 1600);
      } catch (_) {
        /* ignore */
      }
    });
  });
})();
