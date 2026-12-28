// Long pastes become a text attachment (#100). Pure helpers, no DOM, so node can test them.
export const PASTE_CHARS = 1500;
export const PASTE_LINES = 25;
export const PASTE_MAX_BYTES = 12 * 1024 * 1024; // or the limit of one attachment, when that is lower; anything larger pastes as it always did

export const lineCount = (text) => String(text).split('\n').length;
export const isLongPaste = (text) => typeof text === 'string' && (text.length > PASTE_CHARS || lineCount(text) > PASTE_LINES);

// pasted-text.txt, then pasted-text-2.txt, ... so two pastes in one message do not share a name.
export function pasteName(names) {
  const taken = new Set(names);
  if (!taken.has('pasted-text.txt')) return 'pasted-text.txt';
  for (let n = 2; ; n++) if (!taken.has(`pasted-text-${n}.txt`)) return `pasted-text-${n}.txt`;
}

// UTF-8 text → base64 (btoa alone fails on anything beyond Latin-1); chunked so a big paste does not overflow the stack.
export function toBase64(text) {
  const bytes = new TextEncoder().encode(text);
  let bin = '';
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return { data: btoa(bin), size: bytes.length };
}
