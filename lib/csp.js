// Content-Security-Policy of the pages: one function for server.js and the browser-test fixture, so a test sees the
// same policy as a real browser (route.fulfill sends no headers of its own).
// xterm.js creates <style> elements itself: therefore only the terminal page gets inline styles (scripts stay strict).
// frame-ancestors 'self': only Steward itself may embed its pages (split screen /split); other sites may not.
// The pathname is without the query: /terminal?x=1 is the same page and needs the same exception.
export function cspFor(pathname) {
  const style = pathname === '/terminal' ? "style-src 'self' 'unsafe-inline'" : "style-src 'self'";
  return `default-src 'self'; img-src 'self' data: blob:; ${style}; script-src 'self'; connect-src 'self'; frame-ancestors 'self'; base-uri 'none'; form-action 'self'`;
}
