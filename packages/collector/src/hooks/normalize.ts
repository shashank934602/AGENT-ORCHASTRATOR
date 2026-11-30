// Normalizes Claude Code hook payloads (as forwarded by hook.mjs) into the
// shared event model. Hook input fields per code.claude.com/docs/en/hooks.
import crypto from 'node:crypto';
import type { EventType, NormalizedEvent } from '../../../shared/src/types.ts';
import { oneLine, redactText, redactValue } from '../../../shared/src/redact.ts';
import { summarizeToolInput } from '../transcript-watcher/parser.ts';

export interface ForwardedHook {
  event_id: string;
  received_at: number;
  ppid: number | null;
  env_hint?: { bundle?: string | null; term?: string | null; cursor?: boolean } | null;
  input: Record<string, any>;
}

export interface NormalizedHook {
  sessionId: string;
  hookName: string;
  stateType: string; // value stored as hook_state.last_type
  event: NormalizedEvent | null; // only lifecycle events are stored; content comes from transcripts
  notificationType: string | null;
  ended: boolean;
  endReason: string | null;
  cwd: string | null;
  transcriptPath: string | null;
  permissionMode: string | null;
  model: string | null;
  originHint: string | null;
  ts: number;
}

const MAP: Record<string, EventType> = {
  SessionStart: 'session_start',
  SessionEnd: 'session_end',
  UserPromptSubmit: 'user_prompt',
  PreToolUse: 'tool_call',
  PostToolUse: 'tool_result',
  PostToolUseFailure: 'tool_error',
  Notification: 'notification',
  PermissionRequest: 'permission_request',
  Stop: 'stop',
  SubagentStop: 'subagent_stop',
  StopFailure: 'error',
};

// Content already captured from transcripts -> state only, no duplicate event row.
const STATE_ONLY = new Set(['UserPromptSubmit', 'PreToolUse', 'PostToolUse']);

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function normalizeHook(f: ForwardedHook): NormalizedHook | null {
  const inp = f.input ?? {};
  const sessionId = inp.session_id;
  const name = inp.hook_event_name;
  if (typeof sessionId !== 'string' || !UUID.test(sessionId) || typeof name !== 'string') return null;
  const type = MAP[name];
  if (!type) return null;
  const ts = Number.isFinite(f.received_at) ? f.received_at : Date.now();

  let summary = name;
  let toolName: string | null = typeof inp.tool_name === 'string' ? inp.tool_name : null;
  let detail: unknown = null;
  switch (name) {
    case 'SessionStart':
      summary = `Session started (${inp.source ?? 'startup'})`;
      break;
    case 'SessionEnd':
      summary = `Session ended (${inp.reason ?? 'unknown'})`;
      break;
    case 'Notification':
      summary = `Notification: ${oneLine(redactText(String(inp.message ?? '')), 160)}`;
      break;
    case 'PermissionRequest':
      summary = `Permission requested: ${summarizeToolInput(toolName ?? 'tool', inp.tool_input)}`;
      detail = { tool_input: inp.tool_input };
      break;
    case 'PostToolUseFailure':
      summary = `${toolName ?? 'tool'} failed: ${oneLine(redactText(String(inp.error ?? '')), 160)}`;
      break;
    case 'Stop':
      summary = 'Turn finished';
      break;
    case 'SubagentStop':
      summary = `Subagent finished${inp.agent_type ? ` (${inp.agent_type})` : ''}`;
      break;
    case 'StopFailure':
      summary = `Turn failed: ${oneLine(redactText(String(inp.error ?? inp.message ?? '')), 160)}`;
      break;
  }

  // Dedup: event_id covers spool replays; content hash + 2s bucket covers a hook
  // registered twice by different tools firing for the same moment.
  const contentHash = crypto
    .createHash('sha1')
    .update(JSON.stringify([sessionId, name, inp.tool_use_id ?? null, inp.message ?? null, inp.source ?? null, inp.reason ?? null]))
    .digest('hex')
    .slice(0, 16);
  const dedupKey = `h:${contentHash}:${Math.floor(ts / 2000)}`;

  const event: NormalizedEvent | null = STATE_ONLY.has(name)
    ? null
    : {
        dedupKey,
        sessionId,
        ts,
        source: 'hook',
        type,
        toolName,
        toolUseId: typeof inp.tool_use_id === 'string' ? inp.tool_use_id : null,
        summary,
        detail: detail === null ? null : redactValue(detail, 1500),
      };

  const hint = f.env_hint;
  const originHint = hint?.bundle ?? (hint?.cursor ? 'cursor' : null) ?? hint?.term ?? null;

  return {
    sessionId,
    hookName: name,
    stateType: type,
    event,
    notificationType: typeof inp.notification_type === 'string' ? inp.notification_type : null,
    ended: name === 'SessionEnd',
    endReason: typeof inp.reason === 'string' ? inp.reason : null,
    cwd: typeof inp.cwd === 'string' ? inp.cwd : null,
    transcriptPath: typeof inp.transcript_path === 'string' ? inp.transcript_path : null,
    permissionMode: typeof inp.permission_mode === 'string' ? inp.permission_mode : null,
    model: typeof inp.model === 'string' ? inp.model : null,
    originHint: originHint ? String(originHint).slice(0, 80) : null,
    ts,
  };
}
