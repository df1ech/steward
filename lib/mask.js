// The one table of what a secret looks like in a text, used for everything that is shown, stored, exported or sent out:
// mask() replaces the values, containsSecret() refuses a text, maskArgs() does the same for a command line.
// Pure functions without other modules of Steward, so every module can use it.
// Rules for a new pattern: a row in bin/test-mask.mjs (masked AND stays), every repetition bounded or unable to start
// again inside its own match (the texts are up to 1 MB and may be hostile), and count the notes and work plans it hits:
// a text with a secret becomes read-only there.
// Always mask first and cut afterwards: a secret that was cut is no longer recognised.

// A reference instead of a value: $VAR, ${VAR}, $(command), <placeholder>, ***, ... and similar.
const REFERENCE = String.raw`(?!\$\w+(?:["'\s@)\x60]|$)|\$[{(]|[<*…]|\.\.\.)`;
// Names whose value is a secret, also inside a longer name: DB_PASSWORD, botToken, X-Api-Key, aws_secret_access_key.
const NAME = '(?:api[_-]?key|token|secret(?:[_-]?(?:access[_-]?)?key)?|password|passwd|passphrase|wachtwoord|psk|(?:private|pre-?shared|access|encryption|signing)[_-]?key|_pass(?==))';
const HAS_DIGIT = String.raw`(?=[^\s"',;]{0,256}\d)`;
const WORD = String.raw`(?:"${REFERENCE}[^"\n]+"|'[^'\n]+'|${REFERENCE}[^\s"'\x60|;&,.)][^\s"'\x60]*)`; // one shell word that is not a reference

/** @type {[RegExp, string][]} */
const SECRET_CONTENT = [
  [/-----BEGIN [A-Z ]{0,40}PRIVATE KEY(?: BLOCK)?-----[\s\S]*?(?:-----END [A-Z ]{0,40}PRIVATE KEY(?: BLOCK)?-----|$)/g, '[private key omitted]'],
  // name = value. The value must look like a secret (a digit in it, or long): "token: VM.PowerMgmt" is explanation, not a
  // secret. Quoted (also as JSON inside JSON): the whole value; not quoted: up to a space, quote, comma or semicolon.
  [new RegExp(String.raw`(${NAME}\\*["']?\s*(?:=>|:=|[:=])\s*\\*)(?:(["'])(?=[^\s"']{0,256}\d)[^\s"']{6,}(?<!\\)|(["']?)(?:${HAS_DIGIT}[^\s"',;]{6,}(?<!\\)|[A-Za-z0-9_+=-]{20,}))`, 'gi'), '$1$2$3***'],
  [/\b((?:password|passwd|passphrase|wachtwoord)\s+(?:is|was|wordt|set to)\s+["'`]?)(?=[^\s"'`]{0,256}\d)[^\s"'`]{6,}/gi, '$1***'],
  // HTTP headers: any scheme after Authorization, the bare schemes, cookies.
  [/(authorization\\*["']?\s*[:=]\s*\\*["']?(?:(?:bearer|basic|token)\s+)?)(?:(?=[\w.~+/=:-]{0,256}\d)[\w.~+/=:-]{8,}|[\w.~+/=:-]{16,})/gi, '$1***'],
  [/\b(Bearer\s+)[\w.~+/-]{16,}=*/g, '$1***'],
  [/\b(bearer\s+)(?=[\w.~+/-]{0,256}\d)[\w.~+/-]{16,}=*/gi, '$1***'],
  [/\b(Basic\s+)(?=[A-Za-z0-9+/]{0,512}(?:[0-9=]|[a-z][A-Z]))[A-Za-z0-9+/]{12,}={0,2}/g, '$1***'],
  [/\b((?:set-)?cookie\\*["']?\s*:\s*\\*["']?)(?=[^\n"']{0,400}=[^\s;"'=]{16})[^\n"']{8,}/gi, '$1***'],
  // user:password@ in a URL, and a token as the user name.
  [new RegExp(String.raw`\b([a-z][a-z0-9+.-]{1,20}:\/\/[^\s:/@?#"'<>]{0,80}:)${REFERENCE}[^\s/?#"'<>]{1,200}@`, 'gi'), '$1***@'],
  [/(:\/\/)(?=[A-Za-z_-]{0,60}\d)[\w-]{24,100}(?=(?::[^\s/@]{0,40})?@)/g, '$1***'],
  // netrc, on one line or spread over several.
  [/\b(machine\s+\S{1,200}\s+login\s+\S{1,200}\s+password\s+)\S+/gi, '$1***'],
  [/\b(login\s+\S{1,200}\s+password\s+)(?=\S{0,256}\d)\S{6,}/gi, '$1***'],
  [/^([ \t]*password[ \t]+)(?=\S{0,256}\d)\S{6,}(?=[ \t]*$)/gim, '$1***'],
  // Passwords on a command line.
  [new RegExp(String.raw`\b(sshpass\s+-p\s*)${WORD}`, 'g'), '$1***'],
  [new RegExp(String.raw`\b(curl\b[^\n|;&]{0,400}?\s(?:-[a-zA-Z]{0,8}[uU]|--user|--proxy-user)[ \t=]*["']?[^\s:"'$<\x60]{1,100}:)${REFERENCE}[^\s"'\x60]+`, 'g'), '$1***'],
  [new RegExp(String.raw`\b((?:mysql\w{0,20}|mariadb[\w-]{0,20})(?=\s)[^\n|;&]{0,300}?\s-p)${WORD}`, 'g'), '$1***'],
  [/(\s-pass(?:in|out)?\s+pass:)[^\s"'`]+/g, '$1***'],
  [new RegExp(String.raw`((?:^|\s)--?(?:[a-z0-9]{1,30}-){0,6}(?:password|passwd|passphrase|token|api-?key|secret(?:-key)?)[ \t]+["']?)(?:${HAS_DIGIT}[^\s"'\x60]{6,}|[A-Za-z0-9_+=-]{20,})`, 'gi'), '$1***'],
  // Tokens that are recognisable by themselves: GitHub, Anthropic/OpenAI, Slack, npm, GitLab, Hugging Face, Google, AWS,
  // a JSON web token, a Telegram bot.
  [/\b(?:gh[pousr]|github_pat|sk-ant|xox[a-z])[-_][\w-]{16,}/g, '***'],
  [/\bsk-(?=[A-Za-z_-]{0,200}\d)[\w-]{20,}/g, '***'],
  [/\b(?:(?:npm|hf)_[A-Za-z0-9]{30,}|glpat-[\w-]{16,}|AIza[\w-]{35}|A(?:KI|SI)A[A-Z0-9]{16}\b|\d{8,10}:[\w-]{35})/g, '***'],
  [/(?<![\w-])eyJ[\w-]{8,}\.[\w-]{8,}\.[\w-]*/g, '***'],
];
export function mask(text) {
  let t = String(text ?? '');
  for (const [r, v] of SECRET_CONTENT) t = t.replace(r, v);
  return t;
}
export const containsSecret = (text) => mask(text) !== String(text ?? '');

// On a command line the name of an argument says enough, so there every value after such a name goes, whatever it looks like.
const SECRET_ARG = /(?:token|secret|password|passwd|passphrase|wachtwoord|credentials?|psk|auth|(?:^|[_-])key|apikey|(?:^|[_-])pass)$/i;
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
