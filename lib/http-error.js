// The one error pattern for HTTP handlers: throw httpError(message, statusCode); the handler answers with sendError().
export const httpError = (message, statusCode = 400) => Object.assign(new Error(message), { statusCode });
export const sendError = (reply, e) => reply.code(e.statusCode || 400).send({ error: e.message });
