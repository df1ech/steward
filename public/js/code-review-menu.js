// Adds "Code review" to the menu when the server has it set up (admin only; other roles are not asked at all).
import { api } from './api.js';
import { isAdmin } from './me.js';
import { t } from './language.js';

export async function addCodeReviewItem(list) {
  if (location.pathname === '/code-review' || list.querySelector('a[href="/code-review"]')) return;
  let info;
  try {
    if (!(await isAdmin())) return;
    info = await api('GET', '/api/code-review/available');
  } catch { return; }
  if (!info?.available) return;
  const a = document.createElement('a');
  a.href = '/code-review'; a.textContent = t('🔎 Code review');
  const anchor = list.querySelector('a[href="/workplans"]');
  if (anchor) anchor.after(a); else list.prepend(a);
}
