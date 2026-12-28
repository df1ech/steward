// Start/stop a local test model (llama-server on the local_llm target) manually; models from config [local_llm.model.*].
import { setting, setSetting } from './db.js';
import { ownSshArgs } from './ssh-identity.js';
import { config } from './config.js';
import { shq } from './shell-quote.js';
import { run } from './exec.js';
import { mask } from './mask.js';
import { MINUTE } from './time.js';

// One SSH call per action, short timeouts. The target may be off or running another OS: that is a state, not an
// error. Several local models can be registered, but only one fits in VRAM at a time (same port); the choice is in
// the setting local_model. The registry is a whitelist: start script and log only come from it, never a string from
// the browser in the SSH script.
const L = config.local_llm;
const ACTIVE = L.active;
// Steward logs in on the target as its own restricted user (no free sudo): local_llm.ssh_user or the target's ssh_user.
const SSH_TARGET = L.ssh_user ? `${L.ssh_user}@${L.host}` : L.host;
const BASE_URL = L.url;
const TARGET_NAME = L.target_name || 'the local model host';
const LLM = L.models_dir || '/nonexistent';
const RUN_USER = L.run_user || 'nobody'; // owner of the llama-server process on the target
const HELPER = shq(L.helper);
const PGREP = `pgrep -u ${shq(RUN_USER)} -x llama-server`; // the name comes from config but runs in a remote shell
const CACHE_MS = 5000;
const SSH_TIMEOUT_MS = 15_000, STATUS_TIMEOUT_MS = 10_000, START_TIMEOUT_MS = 30_000, LOG_TIMEOUT_MS = 10_000;
export const HTTP_TIMEOUT_MS = 3000;
const HEALTH_POLL_MS = 2000;
const ALIVE_CHECK_MS = 10_000; // while starting: is the process still there?
const ALIVE_APPEAR_MS = 30_000; // a start script may take a while before llama-server exists
const CTX_RECHECK_MS = MINUTE;
const CTX_DEFAULT = 32768; // context window when the running model is unknown
export const LOCAL_MODELS = Object.fromEntries(Object.entries(L.active ? L.model : {}).map(([key, m]) => [key,
  { label: m.label, script: m.script, log: m.log, vramMib: m.vram_mib, vision: m.vision, startMaxMs: m.start_max_ms }]));
const DEFAULT_MODEL = Object.keys(LOCAL_MODELS)[0] ?? null;
const UNREACHABLE = `${TARGET_NAME} is unreachable${L.unreachable_hint ? ` (${L.unreachable_hint})` : ''}`;
const NOT_CONFIGURED = { state: 'off', configured: false, reachable: false, healthy: false, active: null };

// cache = { time, value } of status(); busy = 'starting' | 'switching' | 'stopping' | null (protocol values, read by the
// browser); busyModel = the model being started (also during a switch); lastError = message of the last failed
// start/stop; nCtx/activeAlias = context window and alias of the running model (null = unknown/off).
const st = { cache: null, pending: null, busy: null, busyModel: null, lastError: null, nCtx: null, ctxAsked: 0, activeAlias: null };

export const isLocalModel = (m) => typeof m === 'string' && Object.hasOwn(LOCAL_MODELS, m);
export const labelOf = (m) => LOCAL_MODELS[m]?.label || m || 'Local model';
export function chosen() { const m = setting('local_model'); return isLocalModel(m) ? m : DEFAULT_MODEL; }
const models = () => Object.entries(LOCAL_MODELS).map(([key, m]) => ({ key, label: m.label, vision: m.vision }));

// Runs a bash script on the target (via stdin, so no quoting hassle). → { code, stdout, error, timeout }; code 255 = ssh itself failed.
async function ssh(script, timeoutMs = SSH_TIMEOUT_MS) {
  const args = ['-o', 'BatchMode=yes', '-o', 'ConnectTimeout=5', '-o', 'ServerAliveInterval=5',
    '-o', 'StrictHostKeyChecking=accept-new', ...ownSshArgs(SSH_TARGET, 'local'), SSH_TARGET, 'bash -s'];
  const r = await run('ssh', args, { input: script, timeoutMs });
  return { code: r.signal ? 255 : r.code, stdout: r.stdout.trim(), error: `${r.stderr}${r.error || ''}`.trim(), timeout: !!r.signal };
}

// HTTP straight to llama-server: the response, or null when it does not answer.
async function get(urlPath) {
  try { return await fetch(`${BASE_URL}${urlPath}`, { signal: AbortSignal.timeout(HTTP_TIMEOUT_MS) }); } catch { return null; }
}
// 200 = healthy, 503 = the model is still loading.
async function health() {
  const r = await get('/health');
  return r ? { reachable: true, ok: r.status === 200, code: r.status } : { reachable: false, ok: false, code: 0 };
}
// → the parsed JSON or text of a llama-server endpoint, or null for no answer, an error status or invalid JSON.
async function getJson(urlPath) { const r = await get(urlPath); try { return r?.ok ? await r.json() : null; } catch { return null; } }
async function getText(urlPath) { const r = await get(urlPath); try { return r?.ok ? await r.text() : null; } catch { return null; } }

const STATUS_SCRIPT = `
pid=$(${PGREP} | head -1)
echo "pid=$pid"
[ -n "$pid" ] && echo "uptime=$(ps -o etimes= -p "$pid" | tr -d ' ')"
echo "vram=$(nvidia-smi --query-gpu=memory.used,memory.total --format=csv,noheader,nounits 2>/dev/null | head -1 | tr -d ' ')"
echo "gpu=$(nvidia-smi --query-gpu=utilization.gpu,temperature.gpu,power.draw --format=csv,noheader,nounits 2>/dev/null | head -1 | tr -d ' ')"
echo "load=$(cut -d' ' -f1-3 /proc/loadavg | tr ' ' ',')"
echo "cores=$(nproc)"
echo "ram=$(free -m | awk '/^Mem:/{print $3","$2}')"
echo "inhibit=$(systemd-inhibit --list --no-legend 2>/dev/null | grep -c llama-server)"
`;

const number = (x) => (x === '' || x == null || !Number.isFinite(Number(x)) ? null : Number(x));
const nCtxOf = (props) => number(props?.default_generation_settings?.n_ctx);
// Model and load info directly from llama-server (/props, /slots, /metrics; /metrics needs --metrics in the start script).
async function modelInfo() {
  const [props, slots, metrics] = await Promise.all([getJson('/props'), getJson('/slots'), getText('/metrics')]);
  const m = {};
  if (props) Object.assign(m, propsInfo(props));
  if (Array.isArray(slots)) m.slots = { busy: slots.filter((s) => s.is_processing).length, total: slots.length };
  if (metrics) {
    const w = (name) => number(metrics.match(new RegExp(`^llamacpp:${name}\\s+(\\S+)`, 'm'))?.[1]);
    m.tokPerSec = w('predicted_tokens_seconds');
    m.requests = w('requests_processing');
  }
  return m;
}
function propsInfo(props) {
  const m = { alias: props.model_alias || null };
  st.activeAlias = m.alias;
  const ctx = nCtxOf(props);
  if (ctx) { st.nCtx = ctx; m.ctx = ctx; }
  const file = String(props.model_path || '').split('/').pop().replace(/(-\d{5}-of-\d{5})?\.gguf$/i, '');
  const q = file.match(/^(.*?)-((?:UD-)?(?:I?Q\d\w*|BF16|F16|F32))$/i);
  m.name = q ? q[1] : file || props.model_alias || '';
  m.quant = q ? q[2] : props.model_ftype || '';
  return m;
}
// Alias of the running model, fresh from /props (null = nothing healthy); also refreshes n_ctx (other model = other window).
export async function active() {
  const p = await getJson('/props');
  st.activeAlias = p?.model_alias || null;
  const c = nCtxOf(p);
  if (c) st.nCtx = c;
  return st.activeAlias;
}
// Synchronous for the CLI options: last known running alias, otherwise the choice.
export const currentModel = () => st.activeAlias || chosen();
// Context window of the local model (for the When-full threshold); refreshed in the background, at most once per CTX_RECHECK_MS.
export function contextSize() {
  if (!st.nCtx && Date.now() - st.ctxAsked > CTX_RECHECK_MS) {
    st.ctxAsked = Date.now();
    void getJson('/props').then((p) => { const c = nCtxOf(p); if (c) st.nCtx = c; });
  }
  return st.nCtx || CTX_DEFAULT;
}

// "key=value" lines of a script → object.
function parse(stdout) {
  const v = {};
  for (const r of stdout.split('\n')) { const i = r.indexOf('='); if (i > 0) v[r.slice(0, i)] = r.slice(i + 1); }
  return v;
}

// State: uit | laden | draait | fout | onbereikbaar (protocol values). Cached CACHE_MS; a running start/stop shows 'loading'.
export async function status({ fresh = false } = {}) {
  if (!ACTIVE) return { ...NOT_CONFIGURED, busy: st.busy, ...choiceInfo() };
  if (!fresh && st.cache && Date.now() - st.cache.time < CACHE_MS) return { ...st.cache.value, busy: st.busy, ...choiceInfo() };
  // Requests at the same time share one query (one ssh connection), not one each (#578).
  if (fresh || !st.pending) {
    const query = queryStatus().finally(() => { if (st.pending === query) st.pending = null; });
    st.pending = query;
  }
  return { ...(await st.pending), busy: st.busy, ...choiceInfo() };
}
async function queryStatus() {
  const [r, h] = await Promise.all([ssh(STATUS_SCRIPT, STATUS_TIMEOUT_MS), health()]);
  const w = r.code === 255 || r.timeout
    ? { state: 'unreachable', reachable: false, healthy: h.ok, notification: UNREACHABLE }
    : await targetState(parse(r.stdout), h);
  if (st.lastError && w.state !== 'running') { w.error = st.lastError; if (w.state === 'off') w.state = 'error'; }
  if ((st.busy === 'starting' || st.busy === 'switching') && w.reachable && !w.healthy) w.state = 'loading';
  if (w.active === undefined) w.active = null;
  st.cache = { time: Date.now(), value: w };
  return w;
}
// The reachable target: process, VRAM, system info, sleep inhibitor and (when healthy) the model.
async function targetState(v, h) {
  const [used, total] = (v.vram || '').split(',').map(Number);
  const pid = v.pid ? Number(v.pid) : null;
  const w = { state: h.ok ? 'running' : pid ? 'loading' : 'off', reachable: true, healthy: h.ok, pid, uptime: v.uptime ? Number(v.uptime) : null,
    vram: Number.isFinite(used) && Number.isFinite(total) ? { used, total } : null };
  const [gl, gt, gw] = (v.gpu || '').split(',').map(number);
  w.gpu = { load: gl, temp: gt, watt: gw };
  const [l1, l5, l15] = (v.load || '').split(',').map(number);
  w.cpu = { load: [l1, l5, l15], cores: number(v.cores) };
  const [rg, rt] = (v.ram || '').split(',').map(number);
  w.ram = rt ? { used: rg, total: rt } : null;
  w.sleepBlocked = pid ? number(v.inhibit) > 0 : null;
  if (h.ok) w.model = await modelInfo(); else st.activeAlias = null;
  w.active = h.ok ? w.model?.alias || null : null;
  if (pid && !h.reachable) w.notification = 'llama-server is running but port 8080 does not answer';
  return w;
}
const choiceInfo = () => ({ chosen: chosen(), models: models(), busyModel: st.busyModel });

// Remove password/key-like pieces from log lines before they go to the browser. The shared patterns and API keys go
// before the cut, so a cut never leaves a key too short to be recognised. The broad key pattern comes after it: it
// backtracks quadratically on one long line full of key words, and cutting only removes text.
const LOG_LINE_MAX = 500;
const cutLines = (t) => t.split('\n').map((l) => (l.length > LOG_LINE_MAX ? `${l.slice(0, LOG_LINE_MAX)}…` : l)).join('\n');
export const withoutSecrets = (t) => cutLines(mask(t).replace(/\b(sk-[A-Za-z0-9_-]{8,})/g, '***')) // nosemgrep: node_secret — the masking pattern for secrets, holds none
  .replace(/((?:api[_-]?key|token|secret|password|authorization)\S*\s*[=:]\s*)\S+/gi, '$1***');

// Script for one model from the registry (m = registry object; only fixed values, never browser input).
// After a stop the VRAM may need a few seconds: measure again for up to 10 s.
const startScript = (m) => `
if ${PGREP} >/dev/null; then echo "already=1"; exit 0; fi
[ -x ${shq(`${LLM}/${m.script}`)} ] || { echo "no-script=1"; exit 4; }
for i in $(seq 1 6); do
  read used total < <(nvidia-smi --query-gpu=memory.used,memory.total --format=csv,noheader,nounits | head -1 | tr -d ' ' | tr ',' ' ')
  free=$((total - used))
  [ "$free" -ge ${m.vramMib} ] && break
  sleep 2
done
echo "free=$free"
if [ "$free" -lt ${m.vramMib} ]; then
  nvidia-smi --query-compute-apps=pid,process_name,used_memory --format=csv,noheader | while IFS=, read p n m; do
    echo "app=$(echo $p),$(basename $(echo $n | cut -d' ' -f1)),$(echo $m)"; done
  exit 3
fi
sudo -n ${HELPER} start ${shq(m.script)}
echo "started=1"
`;

// Core of start (without the busy lock). → { ok, notification, … }.
/** @param {string} key @returns {Promise<{ ok: boolean, notification: string, model?: string, seconds?: number }>} */
async function startCore(key) {
  const m = LOCAL_MODELS[key];
  st.busyModel = key; st.lastError = null; st.cache = null;
  const r = await ssh(startScript(m), START_TIMEOUT_MS);
  if (r.code === 255 || r.timeout) return failed(UNREACHABLE, { unreachable: true });
  const v = parse(r.stdout);
  if (r.code === 3) return vramShortage(m, v, r.stdout);
  if (r.code === 4) return failed(`Start script ${LLM}/${m.script} is missing (is ${LLM} mounted?)`);
  if (r.code !== 0) return failed(`Starting failed: ${(r.error || r.stdout).split('\n').pop()}`);
  return waitHealthy(key, m, !!v.already);
}
function vramShortage(m, v, stdout) {
  const apps = stdout.split('\n').filter((x) => x.startsWith('app=')).map((x) => {
    const [pid, name, mem] = x.slice(4).split(',');
    return { pid: Number(pid), name, usage: (mem || '').trim() };
  });
  const inUse = apps.map((a) => `${a.name} (${a.usage})`).join(', ') || 'unknown';
  return failed(`Too little free VRAM for ${m.label}: ${v.free} MiB free, ${m.vramMib} MiB needed. In use: ${inUse}`, { vram: true, apps });
}
// Health every HEALTH_POLL_MS until startMaxMs; a process that is gone ends the wait at once (#578). Then the tail of the log.
async function waitHealthy(key, m, already) {
  const t0 = Date.now();
  const gone = watchProcess(t0, already);
  while (Date.now() - t0 < m.startMaxMs) {
    if ((await health()).ok) {
      const alias = await active();
      st.cache = null;
      if (already && alias && alias !== key) return failed(`${labelOf(alias)} is already running; use Switch to go to ${m.label}.`, { otherModel: alias });
      return { ok: true, model: alias || key, notification: already ? `${m.label} was already running.` : `${m.label} is running.`, seconds: Math.round((Date.now() - t0) / 1000) };
    }
    if (await gone()) return startFailed(m, `${m.label} stopped during the start (no llama-server process).`);
    await new Promise((z) => setTimeout(z, HEALTH_POLL_MS));
  }
  return startFailed(m, `${m.label} not healthy after ${m.startMaxMs / 1000} s.`);
}
// → a check that says, at most every ALIVE_CHECK_MS, whether the process is gone (or never came).
function watchProcess(t0, seen) {
  let checked = t0;
  return async () => {
    if (Date.now() - checked < ALIVE_CHECK_MS) return false;
    checked = Date.now();
    const alive = await processAlive(); // null = could not ask: keep waiting
    if (alive) seen = true;
    return alive === false && (seen || Date.now() - t0 >= ALIVE_APPEAR_MS);
  };
}
async function processAlive() {
  const r = await ssh(`if ${PGREP} >/dev/null; then echo alive=1; else echo alive=0; fi`, STATUS_TIMEOUT_MS);
  const v = parse(r.stdout).alive;
  return r.code !== 0 || v === undefined ? null : v === '1';
}
async function startFailed(m, text) {
  const log = await ssh(`tail -n 20 ${shq(`${LLM}/${m.log}`)} 2>/dev/null`, LOG_TIMEOUT_MS);
  return failed(text, { log: withoutSecrets(log.stdout) });
}

const BUSY_TEXT = { starting: 'start', switching: 'switch', stopping: 'stop' }; // keyed by the values of st.busy
const busyNotification = () => ({ ok: false, notification: `A ${BUSY_TEXT[st.busy] || 'stop'} is already running.` });
function choose(model) {
  if (model === undefined || model === null || model === '') return chosen();
  if (!isLocalModel(model)) throw new Error('Unknown local model.');
  setSetting('local_model', model);
  return model;
}
function failed(notification, extra = {}) {
  st.lastError = notification;
  return { ok: false, notification, ...extra };
}

// Starts the chosen (or given) model: VRAM check, start, health until startMaxMs.
/** @param {{ model?: string }} [choice] */
export async function start({ model } = {}) {
  if (!ACTIVE) return failed('local model not configured');
  if (st.busy) return busyNotification();
  const key = choose(model);
  st.busy = 'starting';
  try { return await startCore(key); } finally { st.busy = null; st.busyModel = null; st.cache = null; }
}

// Switch = stop → wait until gone (STOP_SCRIPT waits) → start the other model. If nothing is running, just start.
/** @param {{ model?: string }} [choice] */
export async function toggle({ model } = {}) {
  if (!ACTIVE) return failed('local model not configured');
  if (st.busy) return busyNotification();
  const key = choose(model);
  st.busy = 'switching'; st.busyModel = key;
  try {
    const now = await active();
    if (now === key) return { ok: true, model: key, notification: `${labelOf(key)} was already running.` };
    const s = await stopCore();
    if (!s.ok) return s;
    const r = await startCore(key);
    if (r.ok) r.notification = `Switched${now ? ` from ${labelOf(now)}` : ''} to ${labelOf(key)} (${r.seconds} s).`;
    return r;
  } finally { st.busy = null; st.busyModel = null; st.cache = null; }
}

const STOP_SCRIPT = `
${PGREP} >/dev/null || { echo "was-off=1"; exit 0; }
sudo -n ${HELPER} stop
for i in $(seq 1 10); do ${PGREP} >/dev/null || { echo "stopped=1"; exit 0; }; sleep 1; done
echo "stuck=1"; exit 5
`;

async function stopCore() {
  st.cache = null;
  const was = st.activeAlias;
  const r = await ssh(STOP_SCRIPT);
  st.activeAlias = null; st.nCtx = null;
  if (r.code === 255 || r.timeout) return { ok: false, notification: UNREACHABLE, unreachable: true };
  if (r.code === 5) return failed('llama-server does not stop within 10 s.');
  if (r.code !== 0) return failed(`Stopping failed: ${(r.error || r.stdout).split('\n').pop()}`);
  st.lastError = null;
  const name = was ? labelOf(was) : 'Local model';
  return { ok: true, notification: parse(r.stdout)['was-off'] ? 'No local model was running.' : `${name} stopped.` };
}

export async function stop() {
  if (!ACTIVE) return failed('local model not configured');
  if (st.busy) return busyNotification();
  st.busy = 'stopping';
  try { return await stopCore(); } finally { st.busy = null; st.cache = null; }
}
