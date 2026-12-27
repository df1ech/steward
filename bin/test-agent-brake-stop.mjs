#!/usr/bin/env node
// Audit 1.71b item 6: stop button before the process exists (Auto), the idle clock hold, and the shutdown flag.
// Usage: node bin/test-agent-brake-stop.mjs
import './fixtures/env.mjs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { tempData, counter } from './fixtures/harness.mjs';

const tmp = tempData('agent-brake-stop');
const fake = path.join(path.dirname(fileURLToPath(import.meta.url)), 'fixtures', 'fake-claude-control.mjs');
process.env.STEWARD_PERMISSION = path.join(tmp, 'p.sock');
const { ok, done } = counter();
await import('../lib/agent.js'); // initialises the database
const st = await import('../lib/agent/state.js');
const cli = await import('../lib/cli.js');

// P8: a busy turn without a process (Auto is choosing): stop sets earlyStop and empties the queue
const s = st.state('t-early');
s.turn = Promise.resolve(); s.queue = [{ text: 'x' }];
st.setStatus('t-early', 'busy', 'choosing');
ok(await st.stop('t-early') === true, 'stop during Auto returns true');
ok(s.earlyStop === true, 'earlyStop set');
ok(s.queue.length === 0, 'queue emptied');
// idle chat: nothing to stop
const s2 = st.state('t-idle'); st.setStatus('t-idle', 'done');
ok(await st.stop('t-idle') === false && !s2.earlyStop, 'stop on an idle chat returns false');

// small: hold() keeps the idle clock from closing a process that is about to get a turn
const p = new cli.Process({ bin: fake, inactiveMs: 150 });
p.hold();
await new Promise((r) => setTimeout(r, 400));
ok(p.alive && !p.closing, 'held process is still open after inactiveMs');
await p.close(500);

// P7: the shutdown flag
ok(st.isClosing() === false, 'not closing yet');
st.finish();
ok(st.isClosing() === true, 'closing after finish()');
done();
