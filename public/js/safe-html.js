// The one place where Markdown that Steward did not write itself (answers, plans, reviews, issue drafts) becomes part of
// a page (#323). Every page that shows such text calls safeHtml(); bin/test-safe-html.mjs refuses innerHTML elsewhere.
// An allowlist, because the defaults of DOMPurify only stop scripts: they keep <form>, <button>, <textarea>, id, name,
// class and data-*. A form in an answer posts to Steward as the logged-in user, and an element with the id of a real one
// wins from it (getElementById takes the first in the document, and the messages come before the input box and the
// permission dialog), so an answer could show another machine in the dialog or send other text than the user typed.

import { t } from './language.js';

/** @typedef {{ ALLOWED_TAGS: string[], ALLOWED_ATTR: string[], ALLOW_DATA_ATTR: boolean, ALLOW_ARIA_ATTR: boolean }} Allowed */

const TEXT_TAGS = ['p', 'br', 'code', 'pre', 'em', 'strong', 'ul', 'ol', 'li', 'blockquote'];
const NO_EXTRA = { ALLOW_DATA_ATTR: false, ALLOW_ARIA_ATTR: false }; // both are on by default, next to ALLOWED_ATTR

// Everything Markdown makes, plus the plain text tags people write as HTML in it. A tag that is not listed goes, its text stays.
/** @type {Allowed} */
const MARKDOWN = {
  ALLOWED_TAGS: [...TEXT_TAGS, 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'hr', 'a', 'img', 'input', 'b', 'i', 'u', 's', 'del', 'ins', 'sub', 'sup',
    'small', 'mark', 'kbd', 'samp', 'var', 'q', 'cite', 'abbr', 'div', 'span', 'dl', 'dt', 'dd', 'details', 'summary',
    'table', 'caption', 'thead', 'tbody', 'tfoot', 'tr', 'th', 'td'],
  // class only as the language of a code block and input only as the box of a task list: see the hooks below.
  ALLOWED_ATTR: ['href', 'title', 'src', 'alt', 'align', 'start', 'colspan', 'rowspan', 'open', 'type', 'checked', 'disabled', 'class'],
  ...NO_EXTRA,
};
// Text that may not even link or show an image (the findings of a code review).
/** @type {Allowed} */
export const TEXT_ONLY = { ALLOWED_TAGS: TEXT_TAGS, ALLOWED_ATTR: [], ...NO_EXTRA };

const LANGUAGE_CLASS = /^language-\S+$/; // one class name, as marked writes it for a ```lang block

// An own DOMPurify instance, so the hooks do not touch other users of the library and nobody else can remove them.
let purifier = null;
function ownPurifier() {
  if (purifier) return purifier;
  purifier = window.DOMPurify(window);
  purifier.addHook('uponSanitizeAttribute', (node, data) => {
    if (data.attrName === 'class' && !(node.nodeName === 'CODE' && LANGUAGE_CLASS.test(data.attrValue))) data.keepAttr = false;
  });
  purifier.addHook('afterSanitizeAttributes', (node) => {
    if (node.nodeName !== 'INPUT') return;
    if (node.getAttribute('type') !== 'checkbox') { node.remove(); return; }
    node.setAttribute('disabled', '');
    node.setAttribute('aria-label', t(node.hasAttribute('checked') ? 'Task done' : 'Task open')); // a name for screen readers (#902)
  });
  return purifier;
}

// Shows Markdown in `el`, replacing its content. Without the libraries (a page that does not load them) it stays plain text.
/** @param {Element} el @param {unknown} text @param {Allowed} [allowed] */
export function safeHtml(el, text, allowed = MARKDOWN, { breaks = false } = {}) {
  const source = String(text ?? '');
  if (!window.marked || !window.DOMPurify) { el.textContent = source; return; }
  el.innerHTML = ownPurifier().sanitize(/** @type {string} */ (window.marked.parse(source, { gfm: true, breaks })), allowed);
}
