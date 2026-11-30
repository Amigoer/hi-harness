(() => {
  const root = document.documentElement;
  const system = matchMedia('(prefers-color-scheme: dark)');
  const themeKey = 'hi-harness-theme';
  const languageKey = 'hi-harness-docs-language';
  function read(key) {
    try {
      return localStorage.getItem(key);
    } catch {
      return null;
    }
  }
  function save(key, value) {
    try {
      localStorage.setItem(key, value);
    } catch {
      /* Preferences still work for this page. */
    }
  }
  const storedTheme = read(themeKey);
  let theme = ['dark', 'light'].includes(storedTheme) ? storedTheme : null;
  const zh = root.lang === 'zh-CN';
  function updateTheme() {
    const dark = theme ? theme === 'dark' : system.matches;
    root.dataset.theme = dark ? 'dark' : 'light';
    const button = document.querySelector('.theme-control');
    if (!button) return;
    const label = zh
      ? dark
        ? '切换到浅色模式'
        : '切换到深色模式'
      : dark
        ? 'Switch to light mode'
        : 'Switch to dark mode';
    button.title = label;
    button.setAttribute('aria-label', label);
  }
  updateTheme();
  system.addEventListener('change', updateTheme);
  document.addEventListener('DOMContentLoaded', () => {
    const menu = document.querySelector('.language-control');
    const onDocs = root.hasAttribute('data-docs');
    function updateLanguage() {
      const locale = onDocs ? root.lang : read(languageKey) === 'zh-CN' ? 'zh-CN' : 'en';
      menu.querySelector('summary span').textContent = locale === 'zh-CN' ? '中文' : 'EN';
      for (const link of menu.querySelectorAll('a')) {
        if (link.hreflang === locale) link.setAttribute('aria-current', 'true');
        else link.removeAttribute('aria-current');
      }
      for (const link of document.querySelectorAll('[data-docs-link]'))
        link.href = locale === 'zh-CN' ? '/docs/zh/' : '/docs/';
    }
    if (onDocs) save(languageKey, root.lang);
    updateLanguage();
    updateTheme();
    document.querySelector('.theme-control').addEventListener('click', () => {
      theme = root.dataset.theme === 'dark' ? 'light' : 'dark';
      save(themeKey, theme);
      updateTheme();
    });
    for (const link of menu.querySelectorAll('a')) {
      link.addEventListener('click', () => {
        if (onDocs) link.hash = location.hash;
        save(languageKey, link.hreflang);
        menu.open = false;
      });
    }
    document.addEventListener('click', (event) => {
      if (!menu.contains(event.target)) menu.open = false;
    });
    document.addEventListener('keydown', (event) => {
      if (event.key === 'Escape' && menu.open) {
        menu.open = false;
        menu.querySelector('summary').focus();
      }
    });
    window.addEventListener('pageshow', () => {
      theme = read(themeKey) || theme;
      updateTheme();
      updateLanguage();
    });
  });
})();
