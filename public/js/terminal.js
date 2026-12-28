// Terminal tab: xterm.js with the websocket protocol of ttyd (via steward to tmux "claude").
// @ts-expect-error -- a URL that server.js maps onto node_modules; tsc cannot resolve it (see globals.d.ts)
import { Terminal } from '/static/vendor/xterm.mjs';
// @ts-expect-error -- a URL that server.js maps onto node_modules; tsc cannot resolve it (see globals.d.ts)
import { FitAddon } from '/static/vendor/addon-fit.mjs';
// @ts-expect-error -- a URL that server.js maps onto node_modules; tsc cannot resolve it (see globals.d.ts)
import { ClipboardAddon } from '/static/vendor/addon-clipboard.mjs';
import { t, translatePage } from './language.js';
import { api, notLoggedIn, ticketUrl } from './api.js';
import { linkNavigation } from './back.js';
import { linkMenu } from './menu.js';
import { $ } from './util.js';
import { linkPrompts } from './terminal-prompts.js';

const enc = new TextEncoder();
const dec = new TextDecoder();
// xterm paints on a canvas and cannot read CSS variables, so the colours are resolved from them here.
const cssVar = (name) => getComputedStyle(document.documentElement).getPropertyValue(name).trim();
// The 16 ANSI colours too, so programs that print them stay readable on the light background.
const ANSI = ['black', 'red', 'green', 'yellow', 'blue', 'magenta', 'cyan', 'white', 'brightBlack', 'brightRed', 'brightGreen', 'brightYellow', 'brightBlue', 'brightMagenta', 'brightCyan', 'brightWhite'];
const terminalTheme = () => ({
  background: cssVar('--terminal-bg'), foreground: cssVar('--text'), cursor: cssVar('--accent'), selectionBackground: cssVar('--terminal-selection'),
  ...Object.fromEntries(ANSI.map((n, i) => [n, cssVar(`--ansi-${i}`)])),
});
const term = new Terminal({
  cursorBlink: true, fontSize: 14, minimumContrastRatio: 4.5, // the 256-colour yellow and grey on white (#643)
  scrollback: 5000, allowProposedApi: false,
  fontFamily: 'ui-monospace, "Cascadia Mono", "DejaVu Sans Mono", Menlo, monospace',
  theme: terminalTheme(),
});
addEventListener('steward:theme', () => { term.options.theme = terminalTheme(); }); // theme change: real colour values, not var() strings
const fit = new FitAddon();
term.loadAddon(fit);
// OSC 52: tmux (Ctrl-B [) and Claude Code (/copy) can write to the browser's clipboard. Reading is not allowed:
// otherwise whatever runs in the terminal could query your clipboard.
term.loadAddon(new ClipboardAddon(undefined, {
  readText: () => '',
  writeText: (_kind, text) => copy(text),
}));
term.open($('screen'));
let ws = null, had = false;

// Copying: selecting with the mouse puts the text on the clipboard right away. Ctrl-C with a selection copies
// (without a selection Ctrl-C just goes to Claude), Ctrl-Shift-C also copies, Ctrl-Shift-V pastes.
let reporter = null;
async function copy(text, quiet = false) {
  if (!text) return;
  try {
    await navigator.clipboard.writeText(text);
    if (!quiet) report(t('copied ({n} characters)', { n: text.length }));
  } catch { report(t('copying blocked by the browser')); }
}
function report(text) {
  const k = $('tkopie');
  k.textContent = text; k.classList.remove('hidden');
  clearTimeout(reporter); reporter = setTimeout(() => k.classList.add('hidden'), 1800);
}
async function paste() {
  try { const x = await navigator.clipboard.readText(); if (x) term.paste(x); }
  catch { report(t('pasting blocked by the browser: use Ctrl-V')); }
}

function state(kind, text) {
  const s = $('tstand');
  s.className = `tstand ${kind}`;
  s.textContent = t(text);
  $('top-new').classList.toggle('hidden', kind !== 'error');
}

// ttyd: every message starts with one character for the kind. From us: '0' input, '1' size. To us: '0' output, '1' title.
function send(kind, data) {
  if (ws?.readyState !== WebSocket.OPEN) return;
  const b = typeof data === 'string' ? enc.encode(data) : data;
  const u = new Uint8Array(b.length + 1);
  u[0] = kind.charCodeAt(0); u.set(b, 1);
  ws.send(u);
}

async function connect() {
  state('', 'connecting...');
  had = false;
  let url;
  try { url = await ticketUrl('/terminal/ws'); } catch (e) {
    state('error', 'no access or unreachable');
    if (notLoggedIn(e)) location.href = '/login';
    return;
  }
  ws = new WebSocket(`${location.protocol === 'http:' ? 'ws' : 'wss'}://${location.host}${url}`, ['tty']);
  ws.binaryType = 'arraybuffer';
  ws.onopen = () => {
    fit.fit();
    ws.send(enc.encode(JSON.stringify({ AuthToken: '', columns: term.cols, rows: term.rows })));
    had = true;
    state('ok', 'connected');
    term.focus();
  };
  ws.onmessage = (e) => {
    const u = new Uint8Array(e.data);
    const kind = String.fromCharCode(u[0]);
    if (kind === '0') term.write(u.subarray(1));
    else if (kind === '1') document.title = `${dec.decode(u.subarray(1))} · Terminal`;
  };
  ws.onclose = (_e) => {
    state('error', !had ? 'no access or unreachable' : 'connection closed');
    // No session any more: to the login.
    // No session any more or window locked: api() then redirects to the login itself.
    api('GET', '/api/me').catch((e) => { if (notLoggedIn(e)) location.href = '/login'; });
  };
}

term.attachCustomKeyEventHandler((e) => {
  if (e.type !== 'keydown') return true;
  const k = e.key.toLowerCase();
  if (e.ctrlKey && !e.altKey && k === 'c' && (e.shiftKey || term.hasSelection())) {
    copy(term.getSelection()); term.clearSelection(); e.preventDefault(); return false;
  }
  if (e.ctrlKey && e.shiftKey && k === 'v') { paste(); e.preventDefault(); return false; }
  return true;
});
term.onSelectionChange(() => { if (term.hasSelection()) copy(term.getSelection(), true); });

term.onData((d) => send('0', d));
term.onBinary((d) => send('0', Uint8Array.from(d, (c) => c.charCodeAt(0))));
term.onResize(({ cols, rows }) => send('1', JSON.stringify({ columns: cols, rows })));
new ResizeObserver(() => fit.fit()).observe($('screen'));

// pagop = Ctrl-B PageUp: tmux's default key for 'copy-mode -u' (enter scroll mode, or if already in it: one screen back).
// pagneer = PageDown, in scroll mode one screen further.
const KEY = { esc: '\x1b', tab: '\t', ctrlc: '\x03', ctrlb: '\x02', op: '\x1b[A', neer: '\x1b[B', rechts: '\x1b[C', links: '\x1b[D',
  pagop: '\x02\x1b[5~', pagneer: '\x1b[6~' };
$('keys').addEventListener('click', (e) => {
  const k = /** @type {Element} */ (e.target).closest('button')?.dataset.key;
  if (!k) return;
  send('0', KEY[k]);
  term.focus();
});
$('top-new').addEventListener('click', () => { term.reset(); connect(); });
linkPrompts(term, (d) => send('0', d), $('keys')); // #128: buttons for numbered TUI choices
// For the phone (selecting is awkward there): the selection, or otherwise the whole visible screen.
$('tkopieer').addEventListener('click', () => {
  if (term.hasSelection()) { copy(term.getSelection()); term.clearSelection(); }
  else {
    const b = term.buffer.active, rules = [];
    for (let i = b.viewportY; i < b.viewportY + term.rows; i++) rules.push(b.getLine(i)?.translateToString(true) ?? '');
    copy(rules.join('\n').trimEnd());
  }
  term.focus();
});
$('tplak').addEventListener('click', () => { paste(); term.focus(); });

translatePage();
linkNavigation({ escape: false });
linkMenu();
connect();
