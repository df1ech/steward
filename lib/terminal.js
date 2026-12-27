// Terminal tab. The browser's websocket goes, after checking login, MFA and origin,
// raw to ttyd on a Unix socket (claude-ttyd.service, tmux attach -t claude).
import network from 'node:net';
import { event } from './db.js';
import { origin, pure } from './network.js';
import { session, full, windowOk, ORIGIN } from './auth.js';
import { isAdmin } from './roles.js';
import { config } from './config.js';

export const SOCKET = config.server.ttyd_socket;
const PATH = '/terminal/ws';
const CHECK_MS = 30_000; // how often an open terminal checks its session and role again
const open = new Set(); // open terminal connections

export const countOpen = () => open.size;

function deny(socket, code, text) {
  socket.end(`HTTP/1.1 ${code} ${text}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`);
}

export function link(server) {
  server.on('upgrade', (req, socket, head) => {
    socket.on('error', () => socket.destroy());
    const url = String(req.url || '').split('?')[0]; // ?t= is the one-time window ticket
    if (url !== PATH) return deny(socket, 404, 'Not Found');
    if (!origin(req.socket.remoteAddress)) return deny(socket, 403, 'Forbidden');
    // A websocket has no SameSite protection against other sites: therefore check the Origin strictly.
    if (req.headers.origin !== ORIGIN) return deny(socket, 403, 'Forbidden');
    const s = session(req);
    if (!full(s) || !windowOk(req, s)) return deny(socket, 401, 'Unauthorized');
    if (!isAdmin(s)) return deny(socket, 403, 'Forbidden'); // a shell as the service user: admin role only

    const ip = pure(req.socket.remoteAddress);
    const tty = network.connect(SOCKET);
    const begin = Date.now();
    let ready = false;
    const close = (reason) => {
      if (ready) return;
      ready = true;
      clearInterval(wait);
      open.delete(socket);
      tty.destroy(); socket.destroy();
      event('terminal', `Terminal closed (${s.name}, ${Math.round((Date.now() - begin) / 60000)} min, ${reason})`, { ip });
    };
    // If the session expires or is wiped (log out, MFA on) or the user is no longer admin, the terminal closes as well.
    const wait = setInterval(() => {
      const now = session(req, { slide: false });
      if (!full(now)) close('session expired');
      else if (!isAdmin(now)) close('no longer admin');
    }, CHECK_MS);

    tty.on('connect', () => {
      const h = req.headers;
      const rules = [
        'GET /ws HTTP/1.1', 'Host: localhost', 'Upgrade: websocket', 'Connection: Upgrade',
        `Sec-WebSocket-Key: ${h['sec-websocket-key']}`, `Sec-WebSocket-Version: ${h['sec-websocket-version']}`,
        `Sec-WebSocket-Protocol: ${h['sec-websocket-protocol'] || 'tty'}`,
      ];
      tty.write(rules.join('\r\n') + '\r\n\r\n');
      if (head?.length) tty.write(head);
      tty.pipe(socket); socket.pipe(tty);
      open.add(socket);
      event('terminal', `Terminal opened by ${s.name}`, { ip });
    });
    tty.on('error', (/** @type {NodeJS.ErrnoException} */ e) => {
      if (!open.has(socket)) { ready = true; clearInterval(wait); deny(socket, 502, 'Bad Gateway');
        event('error', `Terminal unreachable: ${e.code || e.message}`, { ip }); return; }
      close(`error ${e.code || e.message}`);
    });
    tty.on('close', () => close('ttyd closed'));
    socket.on('close', () => close('browser closed'));
  });
}

// When steward shuts down: close all terminals (otherwise the stop waits for them).
export function closeAll() { for (const s of open) s.destroy(); }
