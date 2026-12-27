// Classic synchronous script in the <head> of every page: sets data-theme before the first paint (no flash) and
// stays CSP-clean (external file, no inline script). Preferences live in localStorage: steward-theme
// (dark | light | system, default dark) and steward-text-size (percent, 85-140, default 100).
(() => {
  const root = document.documentElement;
  const get = (k) => { try { return localStorage.getItem(k); } catch { return null; } };
  const mq = typeof matchMedia === 'function' ? matchMedia('(prefers-color-scheme: light)') : null;
  const apply = () => {
    const pref = get('steward-theme');
    const mode = pref === 'light' || pref === 'system' ? pref : 'dark';
    const theme = mode === 'system' ? (mq?.matches ? 'light' : 'dark') : mode;
    root.dataset.themePref = mode;
    root.dataset.theme = theme;
    const size = Number(get('steward-text-size'));
    if (size >= 85 && size <= 140) root.style.setProperty('--chat-font', `${size / 100}rem`); else root.style.removeProperty('--chat-font');
    // The browser bar colour follows the surface colour; the variable is only known once style.css has loaded.
    const meta = document.querySelector('meta[name=theme-color]');
    const surface = getComputedStyle(root).getPropertyValue('--area').trim();
    if (meta && surface) meta.setAttribute('content', surface);
    dispatchEvent(new CustomEvent('steward:theme', { detail: { theme, mode } }));
  };
  apply();
  mq?.addEventListener?.('change', apply);
  addEventListener('steward:theme-pref', apply); // the settings page changed a preference
  // another tab did (only the two preferences: drafts and the like live in localStorage too, #616)
  addEventListener('storage', (e) => { if (!e.key || e.key === 'steward-theme' || e.key === 'steward-text-size') apply(); });
  // The meta tag is parsed after this script: set it once the document is ready.
  document.addEventListener('DOMContentLoaded', apply, { once: true });
})();
