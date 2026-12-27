// Command registry: one place where actions, their keyboard shortcuts and the Escape layers are registered.
// Loaded on every page except login and offline, before the page scripts, so actions with pages: ['*'] work anywhere.
// The command palette and the shortcut overview read list(page); a feature registers its actions here and nobody has
// to edit the palette or the overview. Shortcuts outside SHORTCUTS_ALLOWED are refused, so two features cannot grab
// the same key unnoticed (bin/test-commands.mjs).

// Keys a registered command may use (a command's `keys` entries must be in this list), in the form "Ctrl+Shift+Alt+Key".
// Ctrl also matches Cmd. Keys that belong to the page itself (input fields, dialogs, the terminal) are in `local`:
// documented so the allowed table is complete, but handled by their own listeners, not registered here.
export const SHORTCUTS_ALLOWED = {
  global: [
    'Alt+N', 'Alt+ArrowUp', 'Alt+ArrowDown', 'Alt+T', 'Alt+X', 'Alt+L', 'Alt+A', 'Alt+P', 'Alt+B', 'Alt+F', 'Alt+E', 'Alt+M',
    'Alt+1', 'Alt+2', 'Alt+3', 'Ctrl+O', 'Ctrl+/', 'Ctrl+K', 'Ctrl+F',
  ],
  // Scan of the keyboard handlers of Steward 1.52 (the baseline), plus the keys of the planned lightbox and palette.
  local: [
    { keys: 'Enter', where: 'chat-composer', what: 'send the message' },
    { keys: 'Shift+Enter', where: 'chat-composer', what: 'new line' },
    { keys: 'Ctrl+C', where: 'chat-composer, terminal', what: 'stop the running task (when no text is selected)' },
    { keys: 'Escape', where: 'chat-keys, chat-head, bell, back, menu, issue', what: 'close the top layer; it never answers a permission request' },
    { keys: '/', where: 'chat-slash', what: 'command list at the start of a message' },
    { keys: 'Enter', where: 'chat-search', what: 'open the first search hit' },
    { keys: 'Escape', where: 'chat-search', what: 'clear the sidebar search' },
    { keys: 'Enter', where: 'chat-model, chat-usage, chat-core, chat-messages', what: 'activate a button-like element (not the permission buttons)' },
    { keys: 'Space', where: 'chat-core, chat-messages', what: 'activate a button-like element (not the permission buttons)' },
    { keys: 'Ctrl+S', where: 'memory, workplans', what: 'save in the editor' },
    { keys: 'ArrowLeft', where: 'settings tabs', what: 'previous tab' },
    { keys: 'ArrowRight', where: 'settings tabs', what: 'next tab' },
    { keys: 'Home', where: 'settings tabs', what: 'first tab' },
    { keys: 'End', where: 'settings tabs', what: 'last tab' },
    { keys: 'Alt+1', where: 'split', what: 'focus pane 1 (also 2 and 3)' },
    { keys: 'Ctrl+Shift+C', where: 'terminal', what: 'copy the selection' },
    { keys: 'Ctrl+Shift+V', where: 'terminal', what: 'paste' },
    { keys: 'Tab', where: 'focus trap of the palette, lightbox and big editor', what: 'next element inside the layer' },
    { keys: 'Shift+Tab', where: 'focus trap of the palette, lightbox and big editor', what: 'previous element inside the layer' },
    { keys: 'Enter', where: 'field of the issue window', what: 'confirm' },
    { keys: 'Enter', where: 'deny reason field of the permission dialog', what: 'deny with the reason' },
    { keys: 'ArrowLeft', where: 'lightbox', what: 'previous image' },
    { keys: 'ArrowRight', where: 'lightbox', what: 'next image' },
    { keys: '+', where: 'lightbox', what: 'zoom in' },
    { keys: '-', where: 'lightbox', what: 'zoom out' },
    { keys: '0', where: 'lightbox', what: 'reset zoom' },
    { keys: 'ArrowUp', where: 'palette, find bar', what: 'previous hit' },
    { keys: 'ArrowDown', where: 'palette, find bar', what: 'next hit' },
    { keys: 'Shift+Enter', where: 'find bar', what: 'previous hit' },
    { keys: 'Ctrl+Enter', where: 'chat-composer', what: 'send on a touch device and in the large editor, where Enter is a new line' },
    { keys: '=', where: 'lightbox', what: 'zoom in (the + key without Shift)' },
    { keys: 'Printable', where: 'chat-keys, split', what: 'typing anywhere puts the character in the message field' },
  ],
};

// Escape closes the top layer only, in this order (first = on top). 'windows' are the existing dialogs of the chat page.
// 'popup' = small popovers (send later); 'dialogs' = windows that register themselves (fork tree, net diff, profiles, repo view).
export const ESCAPE_ORDER = ['lightbox', 'palette', 'find', 'popup', 'dialogs', 'windows', 'big-editor'];

const commands = new Map(); // id → command
const layers = new Map(); // layer → [{ isOpen, close }] (several windows may share one layer; the first open one closes)

const MODS = ['ctrl', 'alt', 'shift'];
// "alt+n" form of a key description; the order of the modifiers is fixed so two spellings compare equal.
const canonical = (keys) => {
  const parts = String(keys).split('+'); // 'Ctrl+/' → ['Ctrl', '/'], 'Ctrl++' would be '+' with Ctrl: not used
  const key = parts.pop().toLowerCase();
  const mods = parts.map((m) => m.toLowerCase());
  return [...MODS.filter((m) => mods.includes(m)), key].join('+');
};
const ALLOWED = new Set(SHORTCUTS_ALLOWED.global.map(canonical));

const pageOf = (p) => ({ '/': 'chat', '/split': 'split' }[p] || String(p).replace(/^\//, '').split('/')[0] || 'chat');
export const currentPage = () => pageOf(globalThis.location?.pathname || '/');
const onPage = (c, page) => c.pages.includes('*') || c.pages.includes(page);

export function register(cmd) {
  const { id, title, group = '', keys = [], pages = ['*'], run, danger = false, help, skip } = cmd || {};
  if (!id || typeof id !== 'string') throw new Error('command without id');
  if (typeof title !== 'string' || typeof run !== 'function') throw new Error(`command ${id}: title and run are required`);
  if (commands.has(id)) throw new Error(`command ${id} is already registered`);
  const list = Array.isArray(keys) ? keys : [keys];
  for (const k of list) {
    if (!ALLOWED.has(canonical(k))) throw new Error(`command ${id}: shortcut ${k} is not in SHORTCUTS_ALLOWED`);
    for (const other of commands.values()) {
      if (other.keys.some((o) => canonical(o) === canonical(k)) && other.pages.some((p) => pages.includes(p) || p === '*' || pages.includes('*'))) {
        throw new Error(`command ${id}: shortcut ${k} is already used by ${other.id}`);
      }
    }
  }
  const entry = { id, title, group, keys: list, pages: Array.isArray(pages) ? pages : [pages], run, danger: !!danger, help, skip };
  commands.set(id, entry);
  return () => { commands.delete(id); };
}

// The commands of a page (in registration order), including those for every page.
export const list = (page = currentPage()) => [...commands.values()].filter((c) => onPage(c, page));

export function registerEscape(layer, isOpen, close) {
  if (!ESCAPE_ORDER.includes(layer)) throw new Error(`unknown escape layer ${layer}`);
  if (typeof isOpen !== 'function' || typeof close !== 'function') throw new Error('registerEscape needs isOpen and close');
  const entries = layers.get(layer) || [];
  const entry = { isOpen, close };
  layers.set(layer, [...entries.filter((x) => x.close !== close), entry]);
  return () => { layers.set(layer, (layers.get(layer) || []).filter((x) => x !== entry)); };
}

// Candidate key descriptions of an event: by e.key and by the physical key (Alt+N is "ñ" on a Mac); Shift only counts
// when the command asks for it, as before (Alt+Shift+N still opens a new chat).
function candidates(e) {
  const mods = [(e.ctrlKey || e.metaKey) && 'ctrl', e.altKey && 'alt'].filter(Boolean);
  const names = [e.key, e.code?.replace(/^(Key|Digit)/, '')].filter(Boolean).map((n) => n.toLowerCase());
  const out = [];
  for (const shift of e.shiftKey ? [true, false] : [false]) for (const n of names) out.push([...mods, ...(shift ? ['shift'] : []), n].join('+'));
  return out;
}

export function onKeydown(e) {
  if (e.isComposing) return;
  if (e.key === 'Escape') {
    // The top open layer closes and nothing else sees the key (a pending permission request is not denied by it).
    // No open layer: the key stays untouched, so Escape still reaches vim, less and the terminal.
    for (const name of ESCAPE_ORDER) {
      const layer = (layers.get(name) || []).find((x) => x.isOpen());
      if (layer) { e.preventDefault(); e.stopImmediatePropagation(); layer.close(); return; }
    }
    return;
  }
  if (e.defaultPrevented || e.key === 'Alt' || e.key === 'Control' || e.key === 'Shift' || e.key === 'Meta') return;
  const page = currentPage();
  const wanted = candidates(e);
  for (const c of commands.values()) {
    if (!onPage(c, page) || !c.keys.length) continue;
    if (c.keys.some((k) => wanted.includes(canonical(k)))) {
      // skip(e): the key stays the browser's (Ctrl+F while the find bar itself has the focus).
      if (c.skip?.(e)) return;
      e.preventDefault(); c.run(e); return;
    }
  }
}

// Window, capture phase: before the listeners of the page, so a closed layer is not also handled elsewhere.
if (typeof window !== 'undefined' && window.addEventListener) window.addEventListener('keydown', onKeydown, true);

// For tests: forget everything registered.
export function reset() { commands.clear(); layers.clear(); }
