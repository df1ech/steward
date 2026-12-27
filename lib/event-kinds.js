// Every kind an events row can have. The history on /status groups and filters by kind, so the same action must
// always log under the same kind, whether it comes from the web API or the CLI (bin/steward.js).
export const EVENT_KINDS = Object.freeze([
  'api-key', 'backup', 'certificate', 'change', 'chat', 'code-review', 'emergency-brake', 'error', 'forgejo', 'local', 'login', 'login-denied', 'login-failed',
  'maintenance', 'memory', 'model', 'notifications', 'passkey', 'permission', 'planning', 'recover', 'restart', 'role-denied',
  'security', 'settings', 'terminal', 'trial', 'users', 'workplan',
]);
