#!/usr/bin/env node
// Viewport maths (#270): visible height with a fake visualViewport, keyboard detection, and --height / html.keyboard-up applied.
import './fixtures/env.mjs';
import assert from 'node:assert/strict';

/** @type {Set<string>} */ const classes = new Set(); /** @type {Record<string, string>} */ const props = {};
/** @type {Record<string, any>} */ const listeners = {};
const g = /** @type {any} */ (globalThis);
g.document = { documentElement: { style: { setProperty: (k, v) => { props[k] = v; } }, classList: { toggle: (c, on) => (on ? classes.add(c) : classes.delete(c)) } }, activeElement: null, addEventListener() {} };
g.innerHeight = 900; g.innerWidth = 412; g.scrollX = 0; g.scrollY = 0;
g.addEventListener = () => {};
g.requestAnimationFrame = (fn) => { fn(); return 0; };
const vv = /** @type {any} */ ({ height: 900, scale: 1, offsetTop: 0, addEventListener: (n, f) => { listeners[n] = f; } });
g.visualViewport = vv; g.window = g;
const { visibleHeight, isKeyboardUp, trackViewport } = await import('../public/js/viewport.js');

assert.equal(visibleHeight(null, 900), 900, 'no visualViewport: innerHeight');
assert.equal(visibleHeight({ height: 560 }, 900), 560, 'keyboard: the visual height');
assert.equal(visibleHeight({ height: 450, scale: 2 }, 900), 900, 'pinch zoom leaves the height alone (#458)');
assert.equal(visibleHeight({ height: 950 }, 900), 900, 'never above innerHeight');
assert.equal(visibleHeight({ height: 0 }, 900), 900, 'bogus 0 ignored');
assert.equal(isKeyboardUp(560, 900), true);
assert.equal(isKeyboardUp(850, 900), false, 'a small change (URL bar) is not a keyboard');
assert.equal(isKeyboardUp(560, 900, 2), false, 'pinch zoom is not a keyboard');

trackViewport();
assert.equal(props['--height'], '900px'); assert.ok(!classes.has('keyboard-up'));
Object.assign(vv, { height: 540, offsetTop: 0 }); listeners.resize();
assert.equal(props['--height'], '540px', 'follows the visible area with the keyboard open'); assert.ok(classes.has('keyboard-up'));
Object.assign(vv, { height: 480, offsetTop: 30 }); listeners.resize();
assert.equal(props['--height'], '480px'); assert.equal(props['--vv-top'], '30px');
Object.assign(vv, { height: 900, offsetTop: 0 }); listeners.resize();
assert.equal(props['--height'], '900px'); assert.ok(!classes.has('keyboard-up'));
// #611: rotating with the keyboard open keeps the focus; a desktop window that shrinks is no keyboard.
let blurred = /** @type {number} */ (0);
g.document.activeElement = { tagName: 'TEXTAREA', blur: () => { blurred++; } };
Object.assign(vv, { height: 900 }); listeners.resize(); Object.assign(vv, { height: 540 }); listeners.resize();
g.innerWidth = 915; g.innerHeight = 412; Object.assign(vv, { height: 200 }); listeners.resize();
assert.ok(classes.has('keyboard-up'), 'rotated while typing: keyboard still up');
assert.equal(blurred, 0, 'and the focus is kept');
Object.assign(vv, { height: 412 }); listeners.resize();
assert.ok(!classes.has('keyboard-up'));
assert.equal(blurred, 1, 'then the keyboard closes: focus dropped');
g.matchMedia = () => ({ matches: false }); g.innerHeight = 1000; g.innerWidth = 1200;
for (const height of [1000, 800, 1000]) { Object.assign(vv, { height }); listeners.resize(); }
assert.ok(!classes.has('keyboard-up'), 'mouse only: resizing the window is no keyboard');
assert.equal(blurred, 1, 'and keeps the cursor');
console.log('viewport: ok');
