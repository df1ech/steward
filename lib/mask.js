// The one table of what a secret looks like in a text, used for everything that is shown, stored, exported or sent out:
// mask() replaces the values, containsSecret() refuses a text, maskArgs() does the same for a command line,
// maskedParts() says what mask() left out.
// Pure functions without other modules of Steward, so every module can use it.
// Rules for a new pattern: a row in bin/test-mask.mjs (masked AND stays), every repetition bounded or unable to start
// again inside its own match (the texts are up to 1 MB and may be hostile), and count the notes and work plans it hits:
// a text with a secret becomes read-only there.
// Always mask first and cut afterwards: a secret that was cut is no longer recognised.

// A reference instead of a value: $VAR, ${VAR}, $(command), <placeholder>, ***, ... and similar.
const REFERENCE = String.raw`(?!\$\w+(?:["'\s@)\x60]|$)|\$[{(]|[<*…]|\.\.\.)`;
// Names whose value is a secret, also inside a longer name: DB_PASSWORD, botToken, X-Api-Key, aws_secret_access_key.
const NAME = '(?:api[ _-]?(?:key|sleutel)|token|secret(?:[ _-]?(?:access[ _-]?)?key)?|password|passwd|passphrase|wachtwoord|psk|(?:private|pre-?shared|access|account|encryption|signing)[ _-]?key|[_-]pass)';
// The short names say less (216 pass, PWD=/home/x): not in the middle of a word, and the value needs a letter as well.
const SHORT_NAME = '(?:(?<![a-z])|ssh|db|smtp|imap|mail|user|root|admin|bind)(?:pass|pwd|pw)';
const HAS_DIGIT = String.raw`(?=[^\s"',;]{0,256}\d)`;
const HAS_BOTH = String.raw`(?=[^\s"',;]{0,256}\d)(?=[^\s"',;]{0,256}[a-z])(?![~./])`;
// Between a name and its value: the closing quote of the name (also JSON inside JSON) or Markdown marks (**Token**:), the
// sign, and the marks that close behind it (**Token:** value).
const TO_VALUE = String.raw`(?:\\*["']?|[*_\x60]{1,4})\s*(?:=>|:=|[:=])\s*(?:(?:\*{1,2}|_{1,2})(?![*_])[ \t]+)?`;
// The value itself: in quotes or backticks up to the same quote with the same number of backslashes, with the spaces in it
// (bounded, so that a quote that never closes costs little) when its first word looks like a secret; else one word up to a space, quote or semicolon, with what
// stands behind a comma unless that is the next setting: "password=a1b2c3,x9" but not ",ssl=on".
const TO_CLOSING_QUOTE = String.raw`(?:(?!(?<!\\)\k<quote>)[^\n]){6,2000}(?=\k<quote>)`;
const COMMA_TAIL = String.raw`(?:,(?![\w.-]{1,40}\s*[=:])[^\s"',;]{1,256}(?<![\\\x60])){0,20}`;
const value = (when, long = '') => String.raw`(?:(?<quote>\\*["'\x60])(?!\*\*\*)(?:${when}(?=[^\s"'\x60]{6})${long && String.raw`|(?=[\w+=-]{20})`})${TO_CLOSING_QUOTE}|(\\*["'\x60]?)(?!\*\*\*)(?:${when}[^\s"',;]{6,}(?<![\\\x60])${long})${COMMA_TAIL})`;
const LONG = String.raw`|[\w+=-]{20,}`; // twenty characters without a digit are no word either
// One shell word that is not a reference; the command can stand in JSON, where its quotes have a backslash.
const WORD = String.raw`(?:'[^'\n]+'|(?<quote>\\*["'])${REFERENCE}(?:(?!(?<!\\)\k<quote>)[^\n]){1,2000}\k<quote>|${REFERENCE}[^\s"'\x60|;&,.)][^\s"'\x60]*(?<!\\))`;
// Elements of an XML file with a secret as their text (<password>, <pre-shared-key>, <prv> of pfSense).
const ELEMENT = String.raw`<[\w:.-]{0,40}(?:pass|password|passwordagain|passwd|passphrase|wachtwoord|pwd|bindpw|psk|(?:api|private|pre-?shared|shared|secret|access|encryption)[_-]?key|secret|token|(?:bcrypt|sha512|md5|nt)-hash|prv)(?:\s[^<>\n]{0,200})?>(?:<!\[CDATA\[)?`;
// A private key as base64 of the whole PEM text: client-key-data in a kubeconfig, <prv>. A certificate starts the same.
const PEM_BASE64 = ['', 'RSA ', 'EC ', 'DSA ', 'OPENSSH ', 'ENCRYPTED '].map((k) => btoa(`-----BEGIN ${k}PRIVATE KEY`.slice(0, k.length ? 24 : 21))).join('|');

/** @type {[RegExp, string][]} */
const SECRET_CONTENT = [
  [/-----BEGIN [A-Z ]{0,40}PRIVATE KEY(?: BLOCK)?-----[\s\S]*?(?:-----END [A-Z ]{0,40}PRIVATE KEY(?: BLOCK)?-----|$)/g, '[private key omitted]'],
  [/-----BEGIN OpenVPN Static key V\d-----[\s\S]*?(?:-----END OpenVPN Static key V\d-----|$)/g, '[private key omitted]'],
  // name = value. The value must look like a secret (a digit in its first word, or long): "token: VM.PowerMgmt" is
  // explanation, not a secret.
  [new RegExp(`(${NAME}${TO_VALUE})${value(HAS_DIGIT, LONG)}`, 'gi'), '$1$2$3***'],
  [new RegExp(`(${SHORT_NAME}${TO_VALUE})${value(HAS_BOTH)}`, 'gi'), '$1$2$3***'],
  [/\b((?:password|passwd|passphrase|wachtwoord)\s+(?:is|was|wordt|set to)\s+["'`]?)(?=[^\s"'`]{0,256}\d)[^\s"'`]{6,}/gi, '$1***'],
  // The name and the value as two fields: { name: DB_PASSWORD, value: x } in YAML, JSON and XML.
  [new RegExp(String.raw`(\bname\\*["']?\s*[:=]\s*\\*["']?[\w.-]{0,60}(?:${NAME}|${SHORT_NAME})\\*["']?[,\s]{1,40}(?:\\*["'])?value\\*["']?\s*[:=]\s*)${value(HAS_DIGIT, LONG)}`, 'gi'), '$1$2$3***'],
  // Wifi: these names always hold the password itself, also one of letters only.
  [/((?:\b(?:x|wpa\d?|wifi|wlan|sae)[_-]?(?:passphrase|password|psk)\\*["']?\s*[:=]\s*|\bpsk=)(?<quote>\\*["']))(?=[^\n"']{8})(?:(?!(?<!\\)\k<quote>)[^\n]){1,256}(?=\k<quote>)/gi, '$1***'],
  [/(\b(?:x|wpa\d?|wifi|wlan|sae)[_-]?(?:passphrase|password|psk)=|\bpsk=)[^\s"'`$<*][^\s"'`]{7,}/gi, '$1***'],
  [/(passphrase=(?<quote>\\*["']))(?=[^\n"'\s$\\]{1,64} [^\n"']{6})(?:(?!(?<!\\)\k<quote>)[^\n]){1,256}(?=\k<quote>)/gi, '$1***'], // several words
  // The text of an XML element; without its end only at the end of a line (a text that was cut).
  [new RegExp(String.raw`(${ELEMENT})${REFERENCE}[^<\s][^<]{3,8000}(?=<\/|\]\]>)`, 'gi'), '$1***'],
  [new RegExp(String.raw`(${ELEMENT})(?=[^\s<]{0,256}\d)[a-z0-9][^\s<]{5,}(?=[ \t]*$)`, 'gim'), '$1***'],
  // HTTP headers: any scheme after Authorization, the bare schemes, cookies, X-Gotify-Key and the like.
  [/\b((?:x-[\w-]{1,40}|subscription)-key\\*["']?\s*:\s*\\*["']?)(?=[^\s"']{0,256}\d)[^\s"']{8,}(?<!\\)/gi, '$1***'],
  [/(authorization\\*["']?\s*[:=]\s*\\*["']?(?:(?:bearer|basic|token|api-?key|digest|negotiate|splunk|sso-key)\s+)?)(?:(?=[\w.~+/=:-]{0,256}\d)[\w.~+/=:-]{8,}|[\w.~+/=:-]{16,})/gi, '$1***'],
  [/\b(Bearer\s+)[\w.~+/-]{16,}=*/g, '$1***'],
  [/\b(bearer\s+)(?=[\w.~+/-]{0,256}\d)[\w.~+/-]{16,}=*/gi, '$1***'],
  [/\b(Basic\s+)(?=[A-Za-z0-9+/]{0,512}(?:[0-9=]|[a-z][A-Z]))[A-Za-z0-9+/]{12,}={0,2}/g, '$1***'],
  [/\b((?:set-)?cookie\\*["']?\s*:\s*\\*["']?)(?=[^\n"']{0,400}=[^\s;"'=]{16})[^\n"']{8,}/gi, '$1***'],
  // user:password@ in a URL, and a token as the user name.
  [new RegExp(String.raw`\b([a-z][a-z0-9+.-]{1,20}:\/\/[^\s:/@?#"'<>]{0,80}:)${REFERENCE}[^\s/?#"'<>]{1,200}@`, 'gi'), '$1***@'],
  [/(:\/\/)(?=[A-Za-z_-]{0,60}\d)[\w-]{24,100}(?=(?::[^\s/@]{0,40})?@)/g, '$1***'],
  // A key in the query of a URL, and the addresses that are a key themselves: whoever has them can post there.
  [/([?&][\w.-]{0,60}(?:key|token|secret|password|pass|pwd|sig|signature|auth)=)(?=[^&#\s"']{0,256}\d)[^&#\s"'`<>*$]{12,}/gi, '$1***'],
  [/([?&](?:[\w.-]{0,60}_)?code=)(?=[^&#\s"']{0,256}\d)[^&#\s"'`<>*$]{20,}/gi, '$1***'],
  [/(\bhooks\.slack(?:-gov)?\.com\/(?:services|workflows|triggers)\/)[\w/-]{16,}/gi, '$1***'],
  [/(\bdiscord(?:app)?\.com\/api\/(?:v\d{1,2}\/)?webhooks\/\d{5,25}\/)[\w-]{16,}/gi, '$1***'],
  [/(\bwebhook\.office\.com\/webhookb2\/)[\w@/-]{16,}/gi, '$1***'],
  [/(\/api\/webhook\/)(?=[\w-]{0,256}\d)[\w-]{16,}/g, '$1***'],
  // netrc, on one line or spread over several.
  [/\b(machine\s+\S{1,200}\s+login\s+\S{1,200}\s+password\s+)\S+/gi, '$1***'],
  [/\b(login\s+\S{1,200}\s+password\s+)(?=\S{0,256}\d)\S{6,}/gi, '$1***'],
  [/^([ \t]*password[ \t]+)(?=\S{0,256}\d)\S{6,}(?=[ \t]*$)/gim, '$1***'],
  // Passwords on a command line.
  [new RegExp(String.raw`\b(sshpass\s+-p\s*)${WORD}`, 'g'), '$1***'],
  [new RegExp(String.raw`\b(curl\b[^\n|;&]{0,400}?\s(?:-[a-zA-Z]{0,8}[uU]|--user|--proxy-user)[ \t=]*\\*["']?[^\s:"'$<\x60\\]{1,100}:)${REFERENCE}(?:[^\s"'\x60]+(?<!\\)|(?<=["'][^\s:"']{1,100}:)[^\n"'\x60]+(?<!\\))`, 'g'), '$1***'],
  [new RegExp(String.raw`\b((?:mysql\w{0,20}|mariadb[\w-]{0,20})(?=\s)[^\n|;&]{0,300}?\s-p)${WORD}`, 'g'), '$1***'],
  [/(\s-pass(?:in|out)?\s+pass:)[^\s"'`]+/g, '$1***'],
  [new RegExp(String.raw`((?:^|\s|["'])--?(?:[a-z0-9]{1,30}-){0,6}(?:password|passwd|passphrase|token|api-?key|secret(?:-key)?)[ \t]+)${value(HAS_DIGIT, LONG)}`, 'gi'), '$1$2$3***'],
  // Tokens that are recognisable by themselves: GitHub, Anthropic/OpenAI, Slack, npm, GitLab, Hugging Face, Google, AWS,
  // a JSON web token, a Telegram bot (in the address the word bot stands right before it).
  [/\b(?:gh[pousr]|github_pat|sk-ant|xox[a-z]|xapp)[-_][\w-]{16,}/g, '***'],
  [/\bsk-(?=[A-Za-z_-]{0,200}\d)[\w-]{20,}/g, '***'],
  [/\b(?:(?:npm|hf)_[A-Za-z0-9]{30,}|gl(?:pat|rt|dt|ft|cbt|ptt|soat|imt|agent)-[\w-]{16,}|AIza[\w-]{35}|A(?:KI|SI)A[A-Z0-9]{16}\b)/g, '***'],
  [/(?<!\d)\d{8,10}:[\w-]{35}/g, '***'],
  [/(?<![\w-])eyJ[\w-]{8,}\.[\w-]{8,}\.[\w-]*/g, '***'],
  // Webhook signing keys, Stripe, Google OAuth, Grafana, Vault, DigitalOcean, Tailscale, PyPI, Docker, age, Shopify, SendGrid.
  [/\b(?:whsec_|[rs]k_(?:live|test)_|ya29\.|GOCSPX-|gl(?:sa|c)_|hv[bsr]\.|do[opr]_v1_|tskey-|pypi-AgE|dckr_[po]at_|AGE-SECRET-KEY-1|shp(?:at|ca|pa|ss)_|SG\.)[\w.+/-]{16,}=*/g, '***'],
  // A password hash (crypt, bcrypt, argon2) and a private key that was encoded once more.
  [/\$(?:2[abxy]?|[156]|y|gy|7|argon2(?:id|i|d))\$[\w./+=,$-]{20,}/g, '***'],
  [new RegExp(`(?:${PEM_BASE64})[A-Za-z0-9+/]{16,}={0,2}`, 'g'), '***'],
];

// Markdown tables: the cell behind a cell with such a name (| Password | value |), and the column under one. A cell only
// goes when it looks like a secret: one word with a letter and a digit that is no path, address, file name or variable.
const CELL_NAME = new RegExp(String.raw`^[^/\\$|]*(?:${NAME}|${SHORT_NAME})[\s*_\x60:]*$`, 'i');
const CELL_VALUE = /^([\s*_`]*)(?!\*\*\*|[~./$<#]|https?:)(?=[^\s`]*\d)(?=[^\s`]*[a-z])[^\s`]{6,512}?([*_`]*\s*)$/i;
const FILE_NAME = /\.(?:[cm]?js|ts|json|md|sh|py|ya?ml|toml|conf|txt|html|css|pem|crt|service|timer)(?::\d+)*[\s*_`]*$/i;
const TABLE_RULE = /^[\s>|:-]*-{2}[\s>|:-]*\|?[\s>|:-]*$/;
const CELL_MAX = 600;
const ANY_NAME = /key|sleutel|token|secret|pass|wachtwoord|psk|pwd|pw/i; // a quick no for most lines
function maskTables(text, onCell = (_cell) => {}) {
  if (!ANY_NAME.test(text) || !text.includes('|')) return text;
  const lines = text.split('\n');
  let columns = null, changed = false;
  for (const [i, line] of lines.entries()) {
    if (!line.includes('|')) { columns = null; continue; }
    const under = columns;
    if (!under && !ANY_NAME.test(line)) continue;
    const cells = line.split('|');
    const named = cells.map((c) => c.length <= CELL_MAX && ANY_NAME.test(c) && CELL_NAME.test(c));
    if (TABLE_RULE.test(lines[i + 1] ?? '')) { columns = named.includes(true) ? named : null; continue; }
    const out = cells.map((c, k) => ((named[k - 1] || under?.[k]) && c.length <= CELL_MAX && !FILE_NAME.test(c) ? c.replace(CELL_VALUE, (_all, before, after) => { onCell(c); return `${before}***${after}`; }) : c)).join('|');
    if (out !== line) { lines[i] = out; changed = true; }
  }
  return changed ? lines.join('\n') : text;
}
export function mask(text) {
  let t = String(text ?? '');
  for (const [r, v] of SECRET_CONTENT) t = t.replace(r, v);
  return maskTables(t);
}
// The pieces that mask() leaves out of this text. For who decides on a text: a piece can hold more than a secret.
export function maskedParts(text) {
  const parts = [];
  let t = String(text ?? '');
  for (const [r, v] of SECRET_CONTENT) {
    const kept = [...v.matchAll(/\$(\d)/g)].map((m) => Number(m[1]));
    for (const m of t.matchAll(r)) parts.push(m[0].slice(kept.reduce((n, k) => n + (m[k]?.length ?? 0), 0)));
    t = t.replace(r, v);
  }
  maskTables(t, (cell) => parts.push(cell.trim()));
  return parts;
}
export const containsSecret = (text) => mask(text) !== String(text ?? '');

// On a command line the name of an argument says enough, so there every value after such a name goes, whatever it looks like.
const SECRET_ARG = /(?:token|secret|password|passwd|passphrase|wachtwoord|credentials?|psk|auth|(?:^|[_-])key|apikey|(?:^|[_-]|ssh)pass|[_-]pwd)$/i;
const SECRET_HEADER = /^((?:authorization|proxy-authorization|cookie|x-[\w-]{0,60}|[\w-]{0,60}(?:key|token|secret)):\s*)[\s\S]+$/i;
const LOOSE = /((?:token|password|passwd|secret|api[_-]?key|authorization)[=:\s]+(?:(?:bearer|basic|token)\s+)?["']?)[^\s"']+/gi;
const inUrl = (s) => s.replace(/([?&][\w.-]{0,60}(?:key|token|secret|password|sig|signature|auth|code)=)[^&#\s"']+/gi, '$1***');

// The arguments of a process or server with the values that are, or are named as, a secret replaced. Same length as argv.
export function maskArgs(argv) {
  const args = argv.map(String);
  const uses = (name) => args.some((a) => a.split('/').pop() === name);
  const sshpass = uses('sshpass'), curl = uses('curl');
  return args.map((a, i) => {
    const before = args[i - 1] ?? '';
    if (/^--?[\w.-]+$/.test(before) && SECRET_ARG.test(before)) return '***';
    if (sshpass && before === '-p') return '***';
    if (sshpass && /^-p./.test(a)) return '-p***';
    if (curl && /^(?:-[a-zA-Z]*[uU]|--user|--proxy-user)$/.test(before)) return a.replace(/:[\s\S]*$/, ':***');
    const pair = /^([\w.-]{1,100})=[\s\S]+$/.exec(a);
    if (pair && SECRET_ARG.test(pair[1])) return `${pair[1]}=***`;
    if (SECRET_HEADER.test(a)) return a.replace(SECRET_HEADER, '$1***');
    return mask(inUrl(a));
  });
}
// One line of evidence: as maskArgs, plus everything after a secret-looking word inside an argument (sh -c "...").
export const argsLine = (argv) => mask(maskArgs(argv).join(' ').replace(LOOSE, '$1***'));
