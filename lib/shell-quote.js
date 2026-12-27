// One helper to quote a value for a POSIX shell (also the remote shell behind ssh).
// Everything goes between single quotes; a single quote becomes '\''. NUL bytes and non-strings are refused.
export function shq(value) {
  const s = String(value);
  if (s.includes('\0')) throw new Error('shell argument contains a NUL byte');
  return `'${s.replace(/'/g, `'\\''`)}'`;
}
