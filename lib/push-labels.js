// #84: the texts of the Deny / Allow once buttons and the follow-up notifications. The service worker has no
// dictionary of its own, so they come with the push, in the interface language of the site (setting 'language').
import { setting } from './db.js';
import { tIn } from '../public/js/language.js';

export function answerLabels(lang = setting('language')) {
  const l = lang === 'en' ? 'en' : 'nl';
  return {
    deny: tIn(l, 'Deny'),
    allow: tIn(l, 'Allow once'),
    allowed: tIn(l, 'Allowed from the notification'),
    denied: tIn(l, 'Denied from the notification'),
    gone: tIn(l, 'This question was already answered.'),
    failed: tIn(l, 'Could not answer from the notification: tap to open Steward.'),
  };
}
