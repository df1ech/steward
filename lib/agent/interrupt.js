// Interruptions of a running turn (emergency brake).
import { event } from '../db.js';
import { logger } from '../log.js';
import { stop } from './state.js';

const log = logger('agent');

// The emergency brake. An interruption (fixed regexes, no model) during a turn stops the turn at once instead of queueing;
// the message then starts as a new turn with EMERGENCY_BRAKE_LEAD_IN (for Claude only) and a system line in the chat.
// It does not force permission windows afterwards: the level of the chat keeps deciding, so an interruption on
// Everything free cannot leave an unattended work plan waiting for a click that never comes.
// Swear words: "hoer" without "hoera", plus mongool/mongol and aap/aep.
const SWEAR = /\b(fuck\w*|kut\w*|klote\w*|kanker\w*|tering\w*|tyfus\w*|godver\w*|shit\w*|sukkel\w*|idioot\w*|debiel\w*|achterlijk\w*|hoer(?!a)\w*|lul\w*|eikel\w*|gvd|wtf|verdomme|haat|mongo{1,2}l\w*|aap|aep)\b/i;
// At the start (optionally after "ok"/"nee"/"hé"): ho/nee/niet doen/hou op; "stop", "wacht", "wait", "halt" and "kap" only
// alone or with even/nou/ermee …, because "stop de container", "wait for the backup" or "kap de regels af" is an ordinary
// command for the queue.
// "nee hoor, ga maar door" tells Claude to carry on.
const CARRY_ON = String.raw`(?![\s,.!]*(?:hoor[\s,.!]*)?(?:ga\s+(?:maar\s+|gerust\s+)?(?:door|verder)|doe\s+maar|go\s+(?:ahead|on)|carry\s+on|continue)\b)`;
// Nothing but punctuation follows: "no", "cancel" and "abort" are a brake only as the whole message.
const ALONE = String.raw`(?=[\s.,!?;:…]*$)`;
const REM_BEGIN = new RegExp(String.raw`^[\s"'«(*_~>.!-]*(?:(?:ok[eé]?|nee+n?|hee+|hé|jo|zeg|no|please)[\s,!.]+)?(?:ho+|nee+n?${CARRY_ON}|(?:no|cancel|abort|annuleer|hold on)${ALONE}|niet doen|houd? op|laat maar(?=\s*(?:$|[.,!?;:…]))|(?:stop|wacht|wait|halt|kap)(?=\s*(?:$|[.,!?;:…]|\s(?:even|eens|ff|nou|nu|maar|ermee|daarmee|hiermee|meteen|direct|onmiddellijk|alles|stop|wacht|ho|now|please|there|don['’]?t|do not|a (?:sec|second|moment|minute))\b))|(?:stop|wacht|wait|halt|kap)\s+(?:it|that|this|dat|dit|doing (?:it|that|this)|met (?:dat|dit))(?=\s*(?:$|[.,!?;:…])))(?=$|[\s.,!?;:…])`, 'i');
const REM_SOMEWHERE = /\b(?:doe (?:dat|het|dit) niet|wat doe je|wat ben je (?:nu |nou |daar |hier |toch )?(?:aan het doen|mee bezig)|waar ben je (?:nu |nou |toch )?mee bezig|houd? (?:daar|er)mee op|kap (?:er|daar)mee|stop (?:er|daar)mee|what are you doing)\b|\bniet doen\s*[!.]*\s*$/i;
// A shouted STOP, not the label of something ("a STOP button", "STOP-knop", "SIG_STOP").
const SHOUTED = /(?<![-\w])STOP(?![-\w])(?!\s+(?:button|knop)\b)/;
export function isInterruption(text) {
  const t = String(text || '');
  return SWEAR.test(t) || REM_BEGIN.test(t) || REM_SOMEWHERE.test(t) || SHOUTED.test(t);
}
export const EMERGENCY_BRAKE_LEAD_IN = 'The user interrupted you. Do nothing more on systems. Say in 1–3 sentences what you were just doing and what has already changed, and wait for a go.';
export const EMERGENCY_BRAKE_TEXT = '⛔ Emergency brake: stopped, waiting for go';
// Prepare the lead-in and stop the turn.
// A summary (/compact) touches no systems and is not aborted; the message follows afterwards.
export function pullEmergencyBrake(id, s) {
  event('chat', `Chat ${id}: emergency brake (interruption during a turn)`);
  if (!s.intern) {
    s.brakeStop = true;
    // Ctrl-C, queue empty, open permissions deny + interrupt; without a turn only a sub-agent asks (#673).
    if (s.p || s.switches || !s.turn) stop(id).catch((err) => log.warn('stopping the turn failed', { conversation: id, err }));
    else { s.queue = []; s.earlyStop = true; } // even before the Claude process (choosing the model, health check): do not send the turn
  }
  s.brakeLeadIn = true; // the next user turn gets the lead-in and the system line; after stop(), which drops it
}
