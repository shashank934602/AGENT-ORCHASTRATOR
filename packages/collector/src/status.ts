// Evidence-based session status. Combines (in order of trust):
//   orchestrator runtime state > hook lifecycle events > verified live process
//   (session registry / hook pid) > process-in-same-cwd inference > transcript tail.
// A recently modified transcript alone NEVER makes a session "active".
import type { Confidence, Evidence, Origin, SessionStatus } from '../../shared/src/types.ts';

export interface HookStateLite {
  lastType: string; // normalized event type of the latest hook
  lastTs: number;
  notificationType: string | null;
  pid: number | null;
  ended: boolean;
  endReason: string | null;
  originHint: string | null;
}

export interface LiveInfo {
  alive: boolean; // a verified live process owns this session
  pid: number | null;
  via: 'session-registry' | 'hook' | 'orchestrator' | null;
  registryStatus: string | null;
  registryUpdatedAt: number | null;
  processOrigin: Origin | null;
  processOriginDetail: string | null;
  /** weaker: a claude process runs in the same cwd and this is that cwd's newest transcript */
  inferredPid: number | null;
}

export interface ManagedInfo {
  running: boolean;
  busy: boolean;
  pid: number | null;
  exitCode: number | null;
  stoppedByUser?: boolean;
}

export interface StatusInput {
  now: number;
  lastActivityAt: number | null;
  lastEntryKind: string | null;
  hook: HookStateLite | null;
  live: LiveInfo;
  managed: ManagedInfo | null;
  pendingPermission: boolean;
}

export interface StatusResult {
  status: SessionStatus;
  confidence: Confidence;
  evidence: Evidence[];
}

export const IDLE_AFTER_MS = 30 * 60_000;

const WORKING_HOOKS = new Set(['user_prompt', 'tool_call', 'tool_result', 'tool_error', 'subagent_stop']);

export function computeStatus(i: StatusInput): StatusResult {
  const ev: Evidence[] = [];
  const quietFor = i.lastActivityAt ? i.now - i.lastActivityAt : Infinity;

  // 1. Sessions we launched ourselves: we own the process and its stream.
  if (i.managed?.running) {
    ev.push({ source: 'orchestrator', detail: `Managed process pid ${i.managed.pid} is running` });
    if (i.pendingPermission) return { status: 'waiting_permission', confidence: 'high', evidence: ev };
    return { status: i.managed.busy ? 'working' : 'waiting_input', confidence: 'high', evidence: ev };
  }

  // 2. Clean shutdown reported by a SessionEnd hook.
  if (i.hook?.ended && !(i.live.alive && i.hook.lastType !== 'session_end')) {
    ev.push({ source: 'hook', detail: `SessionEnd received (reason: ${i.hook.endReason ?? 'unknown'})` });
    return { status: 'completed', confidence: 'high', evidence: ev };
  }

  // 3. A verified live process owns this session.
  if (i.live.alive) {
    ev.push({
      source: i.live.via === 'hook' ? 'hook' : 'session-registry',
      detail: `Live process pid ${i.live.pid} verified via ${i.live.via}`,
    });
    if (i.pendingPermission) {
      ev.push({ source: 'hook', detail: 'Pending permission request' });
      return { status: 'waiting_permission', confidence: 'high', evidence: ev };
    }
    const h = i.hook;
    const regFresher = i.live.registryUpdatedAt && (!h || i.live.registryUpdatedAt > h.lastTs + 2000);
    if (h && !regFresher) {
      const permissionHook = h.lastType === 'permission_request' || (h.lastType === 'notification' && h.notificationType === 'permission_prompt');
      if (permissionHook && i.lastActivityAt && i.lastActivityAt > h.lastTs) {
        // The transcript moved on after the prompt: it was answered (allowed or denied).
        ev.push({ source: 'transcript', detail: 'Transcript progressed after the permission prompt' });
        return { status: 'working', confidence: 'high', evidence: ev };
      }
      if (permissionHook) {
        ev.push({ source: 'hook', detail: 'Last hook event: permission prompt' });
        return { status: 'waiting_permission', confidence: 'high', evidence: ev };
      }
      if (WORKING_HOOKS.has(h.lastType)) {
        ev.push({ source: 'hook', detail: `Last hook event: ${h.lastType}` });
        return { status: 'working', confidence: 'high', evidence: ev };
      }
      if (h.lastType === 'stop' || h.lastType === 'notification' || h.lastType === 'session_start') {
        ev.push({ source: 'hook', detail: `Last hook event: ${h.lastType}${h.notificationType ? ` (${h.notificationType})` : ''}` });
        const since = i.now - Math.max(h.lastTs, i.lastActivityAt ?? 0);
        if (since > IDLE_AFTER_MS) return { status: 'idle', confidence: 'high', evidence: ev };
        return { status: 'waiting_input', confidence: 'high', evidence: ev };
      }
    }
    if (i.live.registryStatus) {
      ev.push({ source: 'session-registry', detail: `Claude Code registry status: ${i.live.registryStatus}` });
      if (i.live.registryStatus === 'busy') return { status: 'working', confidence: 'medium', evidence: ev };
      if (i.live.registryStatus === 'idle') {
        return quietFor > IDLE_AFTER_MS
          ? { status: 'idle', confidence: 'medium', evidence: ev }
          : { status: 'waiting_input', confidence: 'medium', evidence: ev };
      }
    }
    return { status: 'running', confidence: 'medium', evidence: ev };
  }

  // 3b. A dashboard-launched process that has exited (and nothing else owns the session now).
  if (i.managed && !i.managed.running) {
    if (i.managed.stoppedByUser) {
      ev.push({ source: 'orchestrator', detail: 'Stopped from the dashboard' });
      return { status: 'completed', confidence: 'high', evidence: ev };
    }
    ev.push({ source: 'orchestrator', detail: `Managed process exited with code ${i.managed.exitCode}` });
    return { status: i.managed.exitCode === 0 ? 'completed' : 'failed', confidence: 'high', evidence: ev };
  }

  // 4. Weak inference: claude process in same cwd, this is the newest transcript there.
  if (i.live.inferredPid) {
    ev.push({
      source: 'inference',
      detail: `A claude process (pid ${i.live.inferredPid}) runs in this project folder and this is its most recent transcript; mapping not confirmed`,
    });
    return { status: 'running', confidence: 'low', evidence: ev };
  }

  // 5. No live process.
  if (i.hook?.pid) {
    ev.push({ source: 'hook', detail: `Process pid ${i.hook.pid} reported by hooks is gone; no SessionEnd received` });
    if (i.lastEntryKind === 'api_error' || i.lastEntryKind === 'system_error') {
      return { status: 'failed', confidence: 'medium', evidence: ev };
    }
    if (i.hook.lastType !== 'stop' && WORKING_HOOKS.has(i.hook.lastType)) {
      ev.push({ source: 'hook', detail: 'Process disappeared mid-turn (likely crashed or force-quit)' });
      return { status: 'failed', confidence: 'medium', evidence: ev };
    }
    return { status: 'disconnected', confidence: 'medium', evidence: ev };
  }

  ev.push({ source: 'process', detail: 'No live Claude process found for this session' });
  if (i.lastEntryKind === 'api_error' || i.lastEntryKind === 'system_error') {
    ev.push({ source: 'transcript', detail: 'Transcript ends with an error' });
    return { status: 'failed', confidence: 'medium', evidence: ev };
  }
  if (quietFor < 2 * 60_000) {
    ev.push({ source: 'transcript', detail: 'Transcript changed in the last 2 minutes but no owning process was found' });
    return { status: 'unknown', confidence: 'low', evidence: ev };
  }
  if (i.lastEntryKind === 'assistant:end_turn' || i.lastEntryKind === 'assistant:stop_sequence') {
    ev.push({ source: 'transcript', detail: 'Transcript ends with a finished assistant turn' });
    return { status: 'completed', confidence: 'low', evidence: ev };
  }
  if (i.lastEntryKind) {
    ev.push({ source: 'transcript', detail: `Transcript ends mid-turn (${i.lastEntryKind}); process ended without a clean finish` });
    return { status: 'disconnected', confidence: 'low', evidence: ev };
  }
  return { status: 'unknown', confidence: 'low', evidence: ev };
}

export function originFromEntrypoint(entrypoint: string | null): { origin: Origin; detail: string | null } {
  switch (entrypoint) {
    case 'claude-desktop':
      return { origin: 'desktop', detail: 'Claude Desktop (Code)' };
    case 'claude-vscode':
      return { origin: 'ide', detail: 'VS Code-family extension (VS Code or Cursor)' };
    case 'cli':
      return { origin: 'terminal', detail: 'Claude Code CLI' };
    case null:
    case undefined:
      return { origin: 'unknown', detail: null };
    default:
      if (entrypoint.startsWith('sdk')) return { origin: 'sdk', detail: `Agent SDK (${entrypoint})` };
      return { origin: 'unknown', detail: entrypoint };
  }
}

/** Hook-captured env hints (bundle id / TERM_PROGRAM) refine 'ide' into vscode or cursor. */
export function originFromHint(hint: string | null): { origin: Origin; detail: string } | null {
  if (!hint) return null;
  if (/todesktop|cursor/i.test(hint)) return { origin: 'cursor', detail: `Cursor (${hint})` };
  if (/com\.microsoft\.VSCode/i.test(hint)) return { origin: 'vscode', detail: `VS Code (${hint})` };
  if (/com\.anthropic\.claude/i.test(hint)) return { origin: 'desktop', detail: `Claude Desktop (${hint})` };
  return null;
}
