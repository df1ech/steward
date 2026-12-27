// Message rows for the chat browser tests: a tool action and its result (paired by tool_use_id), and a 1x1 PNG for
// attachments and the lightbox.
export const PNG_1PX = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');
export function rowMakers(now) {
  return {
    act: (id, tid, tool, input, text, dt) => ({ id, role: 'action', text, time: now - dt, details: { tool, input, machine: 'local', tool_use_id: tid } }),
    res: (id, tid, text, dt, error = false) => ({ id, role: 'result', text, time: now - dt, details: { tool_use_id: tid, error } }),
  };
}
