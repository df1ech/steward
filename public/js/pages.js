// The pages of Steward, one list for the ☰ menu (menu.js) and the command palette (palette.js). admin = not for role user.
export const MENU_PAGES = [
  { href: '/', name: 'Chat' }, { href: '/split', name: 'Side by side' }, { href: '/terminal', name: 'Terminal', admin: true },
  { href: '/status', name: 'Status' }, { href: '/memory', name: 'Memory' }, { href: '/workplans', name: '📋 Work plans' },
  { href: '/settings', name: 'Settings', admin: true }, { href: '/help', name: 'Help' },
];
// Only in the palette: the menu adds these itself when they apply (role, code review configured).
export const MORE_PAGES = [
  { href: '/code-review', name: '🔎 Code review', admin: true }, { href: '/users', name: 'Users', admin: true },
  { href: '/claude-config', name: 'Claude configuration', admin: true },
];
