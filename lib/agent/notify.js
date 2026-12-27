// Notifications to the phone are best effort: a failure is logged and never stops a turn.
import { report, reportHA } from '../notifications.js';
import { logger } from '../log.js';

const log = logger('notify');

export function notify(kind, payload) {
  report(kind, payload).catch((err) => log.warn('notification failed', { kind, err }));
}

export function notifyHA(title, text) {
  reportHA(title, text).catch((err) => log.warn('Home Assistant notification failed', { err }));
}
