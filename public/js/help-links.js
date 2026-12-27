// Which section of the manual belongs to which page, settings tab or window: the one table behind "Help" in the ☰ menu
// and the command palette, and behind the small ? of a window. bin/test-help-links.mjs checks that every page, tab and ?
// is in it and that every section exists.
export const HELP = {
  '/': 'getting-started#the-main-screen',
  '/split': 'managing-chats#side-by-side',
  '/terminal': 'terminal-local-model-and-developer-tools#the-terminal-page',
  '/status': 'status-and-usage#the-status-page-at-a-glance',
  '/memory': 'memory-users-and-claude-configuration#memory',
  '/workplans': 'work-plans#the-work-plans-page',
  '/users': 'memory-users-and-claude-configuration#users',
  '/code-review': 'terminal-local-model-and-developer-tools#code-review',
  '/claude-config': 'memory-users-and-claude-configuration#claude-configuration',
  '/settings': 'settings#the-settings-page',
  '/settings#algemeen': 'settings#language-and-appearance',
  '/settings#beveiliging': 'settings#sign-in-security',
  '/settings#meldingen': 'notifications-and-scheduled-tasks#notifications-on-your-devices',
  '/settings#koppelingen': 'settings#connections',
  '/settings#planning': 'notifications-and-scheduled-tasks#scheduled-tasks',
  // windows: <a data-help="permission">
  permission: 'permissions-and-safety#the-permission-window',
  'permission-plan': 'permissions-and-safety#approving-a-plan',
  access: 'work-plans#starting-a-work-plan',
  context: 'reading-answers-and-results#the-context-window',
};
// Pages with something that must stay as it is (a half typed message, an open permission request, a terminal): there the
// Help opens in a new tab. On the other pages it opens in the same one, and ← Back returns.
export const NEW_TAB_PAGES = ['/', '/split', '/terminal'];

const address = (key) => (HELP[key] ? `/help/${HELP[key]}` : '/help');

// The Help for what is on screen now: the page, on Settings the open tab.
export function helpHere() {
  const page = location.pathname.replace(/\/$/, '') || '/';
  const tab = page === '/settings' ? /** @type {HTMLElement | null} */ (document.querySelector('.tabs .tab[aria-selected="true"]'))?.dataset.tab : '';
  return { href: address(tab ? `${page}#${tab}` : page), newTab: NEW_TAB_PAGES.includes(page) };
}
// rel=opener: the new tab knows the way back (back.js closes it); it lets go of the opener itself at once.
export function aimHelpLink(link) {
  const { href, newTab } = helpHere();
  link.href = href;
  if (newTab) { link.target = '_blank'; link.rel = 'opener'; }
}
// The ? of a window is an ordinary link to a new tab, so it can never answer what the window asks.
export function aimHelpMark(mark, name = mark.dataset.help) {
  mark.dataset.help = name; mark.href = address(name);
}
