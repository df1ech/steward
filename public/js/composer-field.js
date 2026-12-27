// The composer's text field, typed (shared by the composer extras).
import { $ } from './chat-core.js';

export const field = () => /** @type {HTMLTextAreaElement} */ ($('text'));
