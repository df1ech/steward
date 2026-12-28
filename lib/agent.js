// Chat engine entry point: wires the modules in lib/agent/ together and re-exports what the rest of the app uses.
import './agent/schema.js';
import * as fork from './fork.js';
import * as changes from './changes.js';
import { emit } from './agent/events.js';
import { keep, keepV } from './agent/messages.js';
import { setForkStatus } from './agent/state.js';

fork.init({ keep, emit, status: setForkStatus });
changes.init({ keepV });
export const recoverForks = () => fork.recover();

export { currentSeqNo, emit, subscribe } from './agent/events.js';
export { lastAnswer, lastAnswerSince, reportInConversation } from './agent/messages.js';
export { closeFull, endProcess, finish, interrupted, isBusy, lastActivity, markFull, offQueue, onAccess, onBeforeRemove, onFullChoice, onStatus, onTurnReady, openFull, reportInterrupted, statusOf, stop, taskRunning, toolRunning } from './agent/state.js';
export { isOpen, ownedByAdmin, ownerRole, setFixedRules } from './agent/rules.js';
export { EFFORTS, MODELS, isLocal } from './agent/models.js';
export { contextMeasurement, contextOf, fullThreshold, limitState, restartPeak, usage } from './agent/usage.js';
export { checkModel, fresh, hasSubchats, inheritOwner, keyOfChat, ownedBy, remove, rename, retrieve, setArchive, setFixed, setModel, setOwner } from './agent/chats.js';
export { modelOf, newSub, noteOutcome, setSubPoint, setWorkplanLast } from './agent/subchats.js';
export { MCP_SYSTEMS, ampleRemainderOn, reconnectMcp, setMcp } from './agent/mcp.js';
export { setSwitches, switchesOf } from './agent/switches.js';
export { registerItemOf } from './agent/skill-gate.js';
export { clearRules, decision, denyPending, registerPlanOfGrant, setAllRules, setLevel, startPermission } from './agent/approvals.js';
export { commands } from './agent/stream.js';
export { send } from './agent/turn.js';
export { steerQueued, steerText, stopTask } from './agent/steer.js';
export { notifyHA } from './agent/notify.js';
export { onWorkplanStart } from './agent/turn-finish.js';
export { branch, doExport, rewind } from './agent/history.js';
export { handoff, sideQuestion } from './agent/oneshot.js';
export { busyConversations, list, listFor, listPage, openPermissions, permissionChat, protectedConversations, reportData } from './agent/overview.js';
export { reportLostTasks } from './agent/tasks.js';
