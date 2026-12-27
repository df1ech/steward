// Browser libraries served from node_modules under /static/vendor/<name> (no CDN); shared by server.js and the
// browser-test fixture, so a test page loads the same files as the real one.
export const VENDOR = {
  'simplewebauthn.js': '@simplewebauthn/browser/dist/bundle/index.umd.min.js',
  'marked.js': 'marked/lib/marked.umd.js',
  'purify.js': 'dompurify/dist/purify.min.js',
  'highlight.js': '@highlightjs/cdn-assets/highlight.min.js',
  'xterm.mjs': '@xterm/xterm/lib/xterm.mjs',
  'xterm.css': '@xterm/xterm/css/xterm.css',
  'addon-fit.mjs': '@xterm/addon-fit/lib/addon-fit.mjs',
  'addon-clipboard.mjs': '@xterm/addon-clipboard/lib/addon-clipboard.mjs',
};
