// A DOM element with properties and children in one call; shared by the issue dialogs and the answer check.
export const node = (tag, props = {}, ...kids) => { const e = Object.assign(document.createElement(tag), props); e.append(...kids); return e; };
