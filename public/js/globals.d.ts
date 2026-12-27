// Types for the browser scripts only (never loaded by a page): the vendor libraries that the pages load with a
// <script> tag onto window. Imports of /static/vendor/* and /static/shared/* (mapped by server.js) cannot be typed
// without a tsconfig "paths" entry, so those import lines carry a @ts-expect-error.

interface HighlightJs {
  highlightElement(element: HTMLElement): void;
  getLanguage(name: string): object | undefined;
}

interface Window {
  marked: typeof import('marked').marked;
  DOMPurify: typeof import('dompurify').default;
  hljs?: HighlightJs;
  SimpleWebAuthnBrowser: typeof import('@simplewebauthn/browser');
}
