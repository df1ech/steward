// Filesystem locations Steward uses outside its own app folder, as named constants for the modules that need them.
// The values come from lib/config.js (section [paths]); the defaults there derive from the home folder of the OS user.
import os from 'node:os';
import path from 'node:path';
import { config } from './config.js';

const P = config.paths;

export const STEWARD_HOME = P.home;
// Name of the OS user that runs Steward.
export const OS_USER = (() => { try { return os.userInfo().username; } catch { return 'root'; } })();
export const WORKDIR = P.workdir; // working folder of Claude and MCP processes
export const CLAUDE_DIR = P.claude.dir;
export const CLAUDE_JSON = P.claude.json;
export const CLAUDE_BIN = P.claude.bin;
export const CREDENTIALS = P.claude.credentials;
export const CLAUDE_PLANS_DIR = path.join(CLAUDE_DIR, 'plans') + '/';

// Claude Code names a project folder after the working folder with '/' and '.' replaced by '-' (see config.js paths.projects).
export const PROJECTS_DIR = P.projects;
export const MEMORY_DIR = P.memory;

export const PLANS_DIR = P.workplans;
export const REPORTS_DIR = P.reports;
export const MEASUREMENTS = P.measurements;
export const BACKUPS_DIR = P.backups;
export const HANDOFF_DIR = P.handoff;
export const ANALYSIS_DIR = P.analysis;
export const OWN_BIN_DIR = path.join(STEWARD_HOME, 'bin');
export const OLD_DB_COPY = path.join(STEWARD_HOME, 'steward-oud.db');
// Delivering Steward's own code when Steward does not run as root (deploy/steward-lever; fixed paths in that helper).
export const DELIVERY_DIR = path.join(P.data_dir, 'lever');
export const DELIVERY_EXCEPT = path.join(P.data_dir, 'lever.except');
export const DELIVERY_HELPER = P.helpers.lever;

// Is p the root itself or a path below it? A root of '/' contains every absolute path.
export const isInside = (p, root) => p === root || p.startsWith(root === '/' ? '/' : `${root}/`);
// Where the units of an administrator and of a running system are, in the order systemd reads them; UNIT_FOLDERS also has the
// ones of the packages.
export const OWN_UNIT_FOLDERS = ['/etc/systemd/system', '/run/systemd/system', '/usr/local/lib/systemd/system'];
export const UNIT_FOLDERS = [...OWN_UNIT_FOLDERS, '/usr/lib/systemd/system'];
