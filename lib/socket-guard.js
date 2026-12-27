// Safe ownership of a unix socket path, shared by the permission socket and the internal socket.
// A second Steward instance (for instance a test server started with the production paths) must never
// replace a socket that someone still answers on: it refuses to start. Only a dead leftover file is removed.
// While running, a check verifies that the file at the path is still ours and binds again if it is not.
import fs from 'node:fs';
import network from 'node:net';

const CHECK_MS = 60_000;
const PROBE_MS = 1000;

// 'absent' | 'alive' (something accepts connections) | 'stale' (a file nobody listens on) | 'unreachable' (cannot tell)
export function probe(socket, ms = PROBE_MS) {
  return new Promise((done) => {
    if (!fs.existsSync(socket)) { done('absent'); return; }
    const c = network.createConnection(socket);
    const end = (r) => { c.destroy(); done(r); };
    c.setTimeout(ms, () => end('unreachable'));
    c.on('connect', () => end('alive'));
    c.on('error', (e) => {
      const code = /** @type {NodeJS.ErrnoException} */ (e).code;
      end(code === 'ENOENT' ? 'absent' : code === 'ECONNREFUSED' ? 'stale' : 'unreachable');
    });
  });
}

const inodeOf = (socket) => { try { const s = fs.statSync(socket); return `${s.dev}:${s.ino}`; } catch { return null; } };

// Binds `create()` (a function returning a net.Server) to the socket path. Resolves to
// { server, close(), check() }; `server` always names the current listener.
export async function serve({ socket, create, name, log = (_text) => {}, onRebind = (_text) => {}, checkMs = CHECK_MS }) {
  const state = await probe(socket);
  if (state === 'alive') throw new Error(`${name} socket ${socket} already answers: another Steward instance is running, refusing to replace it`);
  if (state === 'unreachable') throw new Error(`${name} socket ${socket} exists but cannot be checked, refusing to remove it`);
  if (state === 'stale') fs.rmSync(socket, { force: true });

  let current = null, inode = null, closed = false;
  const bind = () => new Promise((ok, fail) => {
    const s = create();
    s.once('error', fail);
    s.listen(socket, () => {
      s.off('error', fail);
      s.on('error', (e) => log(`${name} socket: ${e.message}`));
      try { fs.chmodSync(socket, 0o600); } catch (e) { log(`${name} socket: ${e.message}`); }
      current = s; inode = inodeOf(socket); ok(s);
    });
  });
  await bind();

  let rebinding = false;
  const check = async () => {
    if (closed || rebinding || inodeOf(socket) === inode) return false;
    rebinding = true;
    try {
      const old = current;
      // Closing a unix server unlinks its path, which may by now be someone else's file; we bind again right after.
      await new Promise((ok) => { old.close(() => ok()); old.closeAllConnections?.(); setTimeout(ok, 1000).unref(); });
      fs.rmSync(socket, { force: true });
      await bind();
      onRebind(`The ${name} socket ${socket} was replaced by another process; bound it again.`);
      return true;
    } catch (e) { log(`${name} socket: rebind failed: ${e.message}`); return false; } finally { rebinding = false; }
  };
  const timer = setInterval(check, checkMs);
  timer.unref();

  return {
    get server() { return current; },
    check,
    close() {
      closed = true; clearInterval(timer);
      return new Promise((ok) => {
        current.close(() => ok());
        current.closeAllConnections?.();
      });
    },
  };
}
