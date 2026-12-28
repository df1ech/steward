// Names of this Steward instance and its targets, for UI text (from GET /api/settings → site; lib/settings.js siteInfo).
// Pages that load /api/settings call setSite(); until then the defaults below apply.
import { setLocale } from './language.js';
import { LOCAL } from './shared-values.js';

export const site = {
  host: globalThis.location?.hostname, selfName: 'local', selfCt: 0, backupTarget: '', localTarget: '', playground: '', memory: '', locale: '', targets: [], healthReport: '', models: [], localModels: {}, autoTiers: [],
  limits: { attachments: Infinity, attachmentMb: Infinity, messageMb: Infinity, checkpointDays: 0 }, // the server refuses too much by itself
};
export function setSite(s) {
  if (s && typeof s === 'object') Object.assign(site, s);
  setLocale(site.locale);
  if (typeof document !== 'undefined') fillModelOptions();
}
// Label of this machine in permission windows: 'Steward (CT n)' or 'Steward'.
export const selfLabel = () => (site.selfCt ? `Steward (CT ${site.selfCt})` : 'Steward');

// Models come from the server catalog (lib/model-catalog.js) through /api/settings → site.models: no model list in a page.
// Label of any known model id, also an old one; unknown ids stay as they are.
export const catalogLabel = (id) => site.models.find((m) => m.id === String(id || '').replace(/\[.*\]$/, ''))?.label;
// Name of the local model: of the chat's choice for it, or of a configured model (local_llm.model.<id>.label).
export const localName = (id) => (id === LOCAL ? 'Local model (test)' : Object.hasOwn(site.localModels, id) ? site.localModels[id] : undefined);
// The selectable model of a family ('sonnet' → its current id), '' while the catalog has not arrived.
export const currentModelOf = (family) => site.models.find((m) => m.family === family && m.selectable)?.id || '';
// Fills every <select data-models> with the selectable models, in front of a fixed option marked data-after-models (or at the
// end). The chosen value is kept: a page may set it before the catalog arrived (data-want).
export function fillModelOptions(root = document) {
  for (const sel of /** @type {NodeListOf<HTMLSelectElement>} */ (root.querySelectorAll('select[data-models]'))) {
    const keep = sel.dataset.want ?? sel.value;
    for (const o of sel.querySelectorAll('option[data-model]')) o.remove();
    const before = sel.querySelector('option[data-after-models]');
    for (const m of site.models.filter((x) => x.selectable)) {
      const o = Object.assign(document.createElement('option'), { value: m.id, textContent: m.label });
      o.dataset.model = '1';
      sel.insertBefore(o, before);
    }
    sel.value = keep;
  }
}
