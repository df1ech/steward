// A fake Forgejo for the tests of the issue features: a loopback HTTP server that records every request, a token
// credential in a throwaway folder and a config with two repositories, all set in the environment before lib/ loads.
// answer(req, { url, path, raw, json }) answers one request; json(code, object) sends it.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { fileURLToPath } from 'node:url';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
export const FAKE_TOKEN = 'tok-0123456789abcdef-for-the-fake';

export async function fakeForgejo(prefix, answer) {
  const cred = fs.mkdtempSync(path.join(os.tmpdir(), `${prefix}-cred-`));
  fs.writeFileSync(path.join(cred, 'forgejo-token'), `${FAKE_TOKEN}\n`);
  process.env.CREDENTIALS_DIRECTORY = cred;
  const seen = [];
  const server = http.createServer((req, res) => {
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      const raw = Buffer.concat(chunks);
      const json = (code, o) => { res.writeHead(code, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(o)); };
      seen.push({ method: req.method, url: req.url, auth: req.headers.authorization, type: req.headers['content-type'] || '', raw });
      answer(req, { path: String(req.url).split('?')[0], raw, json });
    });
  });
  await new Promise((r) => { server.listen(0, '127.0.0.1', () => r(undefined)); });
  process.env.STEWARD_FORGEJO_URL = `http://127.0.0.1:${/** @type {import('node:net').AddressInfo} */ (server.address()).port}`;
  process.env.STEWARD_CONFIG_DIR = fs.mkdtempSync(path.join(os.tmpdir(), `${prefix}-cfg-`));
  const toml = path.join(process.env.STEWARD_CONFIG_DIR, 'steward.toml');
  fs.copyFileSync(path.join(ROOT, 'bin/fixtures/config/steward.toml'), toml);
  fs.appendFileSync(toml, '\n[forgejo]\nallow_insecure = true\nrepos = ["projecten/steward", "projecten/homelab-tools"]\n');
  return { seen, close: () => server.close() };
}
