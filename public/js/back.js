// Tidy navigation between the pages of steward.
// Every tab keeps its own path (sessionStorage). "← Terug" goes to the previous page of steward
// in this tab, and otherwise to the chat; never to another site or out of the app.
const PATH = 'steward-pad';
const CHAT = 'steward-chat';
const HELP_TAB = 'steward-help-tab'; // this tab was opened for the Help (help-links.js): ← Back closes it
const CLOSE_MS = 300;
const here = () => location.pathname + location.hash;
const pageOf = (address) => address.split('#')[0].split('/')[1];
const read = (k, std) => { try { return JSON.parse(sessionStorage.getItem(k)) ?? std; } catch { return std; } };
const write = (k, v) => { try { sessionStorage.setItem(k, JSON.stringify(v)); } catch { /* no storage: back goes to the chat */ } };

// The chat is the start: there the path starts again. Other pages are added (no duplicates in a row).
export function remember() {
  // The Help lets go of the page that opened it, so nothing opened from here can reach that page.
  if (pageOf(location.pathname) !== 'help') write(HELP_TAB, false);
  else if (window.opener) { window.opener = null; write(HELP_TAB, true); }
  // Naast elkaar (/split) is also 'the chat': Chat in the menu and ← Terug then end up there again, with the same panels.
  const isChat = location.pathname === '/' || location.pathname === '/split';
  const filePath = isChat ? [] : read(PATH, []);
  // The chapters of the Help (/help/...) count as one page: ← Back leaves the Help, the browser's own button turns the pages.
  if (pageOf(filePath.at(-1) || '') === pageOf(location.pathname)) filePath.pop();
  filePath.push(here());
  write(PATH, filePath.slice(-20));
  // The conversation in the chat changes without a new page (#g=...): store the right address when leaving.
  if (isChat) write(CHAT, here()); // right away, not only when leaving (pagehide does not always come on a phone)
  if (isChat) addEventListener('pagehide', () => { const p = read(PATH, []); p[p.length - 1] = here(); write(PATH, p); write(CHAT, here()); });
}

export function back() {
  if (pageOf(location.pathname) === 'help' && read(HELP_TAB, false)) {
    close();
    setTimeout(goBack, CLOSE_MS); // a browser that keeps the tab: then the ordinary way
    return;
  }
  goBack();
}
function goBack() {
  const filePath = read(PATH, []);
  filePath.pop();
  const target = filePath.pop() || read(CHAT, '/');
  write(PATH, filePath);
  location.href = target;
}

// Button #terug (the links are in the hamburger menu, see menu.js).
export function linkNavigation({ escape = true } = {}) {
  remember();
  document.getElementById('back')?.addEventListener('click', back);
  // Alt-← and the browser's back button just keep working; Escape also goes back (not in input fields, not in the terminal).
  addEventListener('keydown', (e) => {
    if (!escape || e.key !== 'Escape' || e.defaultPrevented || /** @type {Element} */ (e.target).closest?.('input, textarea, select, .xterm')) return;
    back();
  });
}
