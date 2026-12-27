// What the service manager tells the server about itself is not for the CLI and the commands it runs (#302): where the
// credentials are, the runtime folder, the journal stream. Steward's own helpers under the CLI (the permission tool, the
// path hook, the web tools) do need the config folder and get it from the files Steward writes for them (configEnv).
const SERVICE_ENV = new Set(['CREDENTIALS_DIRECTORY', 'RUNTIME_DIRECTORY', 'STATE_DIRECTORY', 'CACHE_DIRECTORY', 'LOGS_DIRECTORY',
  'CONFIGURATION_DIRECTORY', 'INVOCATION_ID', 'JOURNAL_STREAM', 'SYSTEMD_EXEC_PID', 'NOTIFY_SOCKET', 'MAINPID', 'MANAGERPID',
  'LISTEN_FDS', 'LISTEN_PID', 'LISTEN_FDNAMES', 'WATCHDOG_PID', 'WATCHDOG_USEC', 'MEMORY_PRESSURE_WATCH', 'MEMORY_PRESSURE_WRITE',
  'STEWARD_CONFIG_DIR']);
export const withoutServiceEnv = (env) => Object.fromEntries(Object.entries(env).filter(([k]) => !SERVICE_ENV.has(k)));
export const configEnv = (env = process.env) => (env.STEWARD_CONFIG_DIR ? { STEWARD_CONFIG_DIR: env.STEWARD_CONFIG_DIR } : {});
