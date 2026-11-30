// Shared domain types for the collector, orchestrator and dashboard.
// Erasable TypeScript only (no enums) so Node can run it with type stripping.

export type SessionStatus =
  | 'running' // a live process exists; activity unknown
  | 'working' // mid-turn: prompt submitted or tools executing
  | 'waiting_permission'
  | 'waiting_input' // turn finished, live process waiting for the user
  | 'idle' // live but quiet for a long time
  | 'completed'
  | 'failed'
  | 'disconnected' // process gone without a clean SessionEnd
  | 'unknown';

export const ACTIVE_STATUSES: readonly SessionStatus[] = [
  'running',
  'working',
  'waiting_permission',
  'waiting_input',
  'idle',
];

export type Confidence = 'high' | 'medium' | 'low';

/** Where a session was started. `entrypoint` from the transcript is the primary source. */
/** 'ide' = VS Code-family extension where VS Code vs Cursor cannot be told apart. */
export type Origin = 'vscode' | 'cursor' | 'ide' | 'terminal' | 'desktop' | 'sdk' | 'orchestrator' | 'unknown';

export interface Evidence {
  source:
    | 'hook'
    | 'session-registry'
    | 'process'
    | 'transcript'
    | 'orchestrator'
    | 'inference';
  detail: string;
}

export interface TokenUsage {
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite5m: number;
  cacheWrite1h: number;
}

export interface SessionRecord {
  id: string; // Claude Code session UUID (stable identity)
  projectPath: string; // cwd of the session (best known)
  projectName: string;
  projectKey: string; // encoded directory name under ~/.claude/projects
  transcriptPath: string;
  title: string | null;
  origin: Origin;
  originDetail: string | null;
  entrypoint: string | null;
  model: string | null;
  gitBranch: string | null;
  claudeVersion: string | null;
  createdAt: number | null; // epoch ms
  lastActivityAt: number | null;
  userMessages: number;
  assistantMessages: number;
  toolCalls: number;
  toolErrors: number;
  subagentCount: number;
  tokens: TokenUsage;
  estimatedCostUsd: number | null;
  lastStopReason: string | null;
  lastEntryKind: string | null; // e.g. 'assistant:end_turn', 'user:tool_result', 'api_error'
  lastActivitySummary: string | null;
  status: SessionStatus;
  statusConfidence: Confidence;
  statusEvidence: Evidence[];
  pid: number | null;
  managed: boolean;
  isScratch: boolean; // Claude Desktop scratch workspace
}

/** Normalized event types shared by hook and transcript sources. */
export type EventType =
  | 'session_start'
  | 'session_end'
  | 'user_prompt'
  | 'assistant_message'
  | 'tool_call'
  | 'tool_result'
  | 'tool_error'
  | 'permission_request'
  | 'notification'
  | 'stop'
  | 'subagent_stop'
  | 'error'
  | 'file_change'
  | 'control'; // orchestrator actions (audit-visible)

export interface NormalizedEvent {
  id?: number;
  dedupKey: string;
  sessionId: string;
  ts: number; // epoch ms
  source: 'hook' | 'transcript' | 'orchestrator';
  type: EventType;
  toolName: string | null;
  toolUseId: string | null;
  summary: string; // short, redacted, user-visible
  detail: unknown; // redacted + truncated JSON payload
}

export interface ProjectGroup {
  projectPath: string;
  projectName: string;
  sessions: SessionRecord[];
  activeCount: number;
  lastActivityAt: number | null;
}

export interface Capabilities {
  canResumeInTerminal: boolean;
  canOpenFolder: boolean;
  canSendMessage: boolean; // only managed sessions
  canStop: boolean; // only managed sessions
  canRestart: boolean; // only managed sessions
  canApprovePermissions: boolean; // only when remote approval enabled and pending request
  limitations: string[];
}

export type WsMessage =
  | { kind: 'hello'; serverTime: number }
  | { kind: 'session_upsert'; session: SessionRecord }
  | { kind: 'session_removed'; sessionId: string }
  | { kind: 'event'; event: NormalizedEvent }
  | { kind: 'permission'; request: PermissionRequestRecord }
  | { kind: 'managed_output'; sessionId: string; line: string; ts: number };

export interface PermissionRequestRecord {
  id: string;
  sessionId: string;
  toolName: string;
  summary: string;
  status: 'pending' | 'approved' | 'denied' | 'expired';
  createdAt: number;
  decidedAt: number | null;
}
