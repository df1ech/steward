// Date.now() never gives the same time twice. In the product seconds pass between the start of a work plan item and its
// answer, and only an answer with a later time than the start counts (lastAnswerSince). A test does both at once: within
// the same millisecond the answer would not be seen, and the test would fail now and then (#1058).
// Import it before lib/. mock.timers replaces the clock for as long as it is on.
const real = Date.now.bind(Date);
let last = 0;
Date.now = () => { last = Math.max(last + 1, real()); return last; };
