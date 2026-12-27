// One line per item in the measurements file, to adjust the estimation rules later. Tokens per item = the tokens of the
// subchat at the end minus the value at the start (not 0 for a bundle); piek = highest context, compacts = number of
// compactions.
import fs from 'node:fs';
import { event } from '../db.js';
import { MEASUREMENTS } from '../paths.js';
import { utcMinute } from '../time.js';

const MEASUREMENTS_HEAD = 'datum,plan,punt,schatting,werkelijk,last,route,uitkomst,piek,compacts';

export function measure(run, r) {
  try {
    const head = fs.existsSync(MEASUREMENTS) ? '' : `${MEASUREMENTS_HEAD}\n`;
    const route = r.bundled ? 'bundle' : 'subchat';
    fs.appendFileSync(MEASUREMENTS, `${head}${utcMinute()},${run.name},${r.number},${r.last?.estimate ?? ''},${r.actual},${r.last?.kind || ''},${route},${r.outcome},${r.peak ?? ''},${r.compacts ?? ''}\n`);
  } catch (e) { event('error', `Work plan ${run.name}: measurement not written: ${e.message}`); }
}
