// Which items may share a subchat (bundling), from the load line of the item.
const MANY_OUTPUT_CHARS = 700;

// An item with a lot of output (long, or testing/measuring/investigating) goes last in a bundle.
const manyOutput = (p) => p.text.length > MANY_OUTPUT_CHARS || /\b(test\w*|meet|meten|onderzoek\w*|analy\w*|rapport\w*|transcript\w*|logs?)\b/i.test(p.text);
// A load line ("Last: klein|middel|groot (~N M) · bundel|subchat") decides: klein/bundel may be appended and keeps the
// bundle open, middel/groot/subchat gets its own subchat. Without a load line manyOutput() applies.
export const separate = (p) => !!p.last && (p.last.route ? p.last.route === 'subchat' : p.last.kind !== 'small');
export const keepsOpen = (p) => (p.last ? !separate(p) : !manyOutput(p));
