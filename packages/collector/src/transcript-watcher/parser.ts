// Incremental parser for Claude Code JSONL transcripts.
//
// Privacy: `thinking` / `redacted_thinking` blocks are never read into events.
// Only user-visible text, tool activity and metadata are extracted.
//
// Token accounting: Claude Code writes one JSONL line per content block, each
// repeating the message's `usage`. We count usage once per `message.id`, adding
// only the delta when a later line for the same id reports larger numbers
// (approach adapted from Stargx/claude-code-dashboard, MIT).

import type { NormalizedEvent, TokenUsage, EventType } from '../../../shared/src/types.ts';
import { emptyUsage, estimateCost } from '../../../shared/src/pricing.ts';
import { redactValue, oneLine, redactText } from '../../../shared/src/redact.ts';

export const PARSER_VERSION = 2;

export interface ParseState {
  v: number;
  sessionId: string | null;
  cwd: string | null;
  gitBranch: string | null;
  version: string | null;
  entrypoint: string | null;
  model: string | null;
  aiTitle: string | null;
  customTitle: string | null;
  firstPrompt: string | null;
  createdAt: number | null;
  lastActivityAt: number | null;
  userMessages: number;
  assistantMessages: number;
  toolCalls: number;
  toolErrors: number;
  tokens: TokenUsage;
  costUsd: number;
  unpricedOutputTokens: number;
  lastStopReason: string | null;
  lastEntryKind: string | null;
  lastActivitySummary: string | null;
  corruptLines: number;
  /** recent message ids -> usage already counted (bounded) */
  counted: Array<[string, TokenUsage]>;
  /** tool_use_id -> [toolName, filePath|null] for pending tool calls (bounded) */
  pendingTools: Array<[string, string, string | null]>;
}

export function newParseState(): ParseState {
  return {
    v: PARSER_VERSION,
    sessionId: null,
    cwd: null,
    gitBranch: null,
    version: null,
    entrypoint: null,
    model: null,
    aiTitle: null,
    customTitle: null,
    firstPrompt: null,
    createdAt: null,
    lastActivityAt: null,
    userMessages: 0,
    assistantMessages: 0,
    toolCalls: 0,
    toolErrors: 0,
    tokens: emptyUsage(),
    costUsd: 0,
    unpricedOutputTokens: 0,
    lastStopReason: null,
    lastEntryKind: null,
    lastActivitySummary: null,
    corruptLines: 0,
    counted: [],
    pendingTools: [],
  };
}

const EDIT_TOOLS = new Set(['Edit', 'Write', 'MultiEdit', 'NotebookEdit']);
const CONTEXT_TAGS =
  /<(task-notification|ide_opened_file|ide_selection|system-reminder|local-command-stdout|local-command-stderr|command-message|command-args|ide_diagnostics)>[\s\S]*?<\/\1>/g;

interface Ctx {
  events: NormalizedEvent[];
  emitEvents: boolean;
}

function toMs(ts: unknown): number | null {
  if (typeof ts !== 'string') return null;
  const n = Date.parse(ts);
  return Number.isFinite(n) ? n : null;
}

function usageOf(u: any): TokenUsage {
  const cc = u?.cache_creation;
  let w5 = 0;
  let w1h = 0;
  if (cc && typeof cc === 'object') {
    w5 = Number(cc.ephemeral_5m_input_tokens ?? 0);
    w1h = Number(cc.ephemeral_1h_input_tokens ?? 0);
  } else {
    w5 = Number(u?.cache_creation_input_tokens ?? 0);
  }
  return {
    input: Number(u?.input_tokens ?? 0),
    output: Number(u?.output_tokens ?? 0),
    cacheRead: Number(u?.cache_read_input_tokens ?? 0),
    cacheWrite5m: w5,
    cacheWrite1h: w1h,
  };
}

function sub(a: TokenUsage, b: TokenUsage): TokenUsage {
  return {
    input: Math.max(0, a.input - b.input),
    output: Math.max(0, a.output - b.output),
    cacheRead: Math.max(0, a.cacheRead - b.cacheRead),
    cacheWrite5m: Math.max(0, a.cacheWrite5m - b.cacheWrite5m),
    cacheWrite1h: Math.max(0, a.cacheWrite1h - b.cacheWrite1h),
  };
}

function maxU(a: TokenUsage, b: TokenUsage): TokenUsage {
  return {
    input: Math.max(a.input, b.input),
    output: Math.max(a.output, b.output),
    cacheRead: Math.max(a.cacheRead, b.cacheRead),
    cacheWrite5m: Math.max(a.cacheWrite5m, b.cacheWrite5m),
    cacheWrite1h: Math.max(a.cacheWrite1h, b.cacheWrite1h),
  };
}

function addInto(t: TokenUsage, d: TokenUsage): void {
  t.input += d.input;
  t.output += d.output;
  t.cacheRead += d.cacheRead;
  t.cacheWrite5m += d.cacheWrite5m;
  t.cacheWrite1h += d.cacheWrite1h;
}

export function summarizeToolInput(name: string, input: any): string {
  if (!input || typeof input !== 'object') return name;
  const pick =
    input.command ??
    input.file_path ??
    input.notebook_path ??
    input.path ??
    input.pattern ??
    input.url ??
    input.query ??
    input.description ??
    input.prompt ??
    input.skill ??
    null;
  if (typeof pick === 'string') return `${name}: ${oneLine(redactText(pick), 140)}`;
  return name;
}

function textOfContent(c: any): string {
  if (typeof c === 'string') return c;
  if (Array.isArray(c)) {
    return c
      .filter((b) => b && b.type === 'text' && typeof b.text === 'string')
      .map((b) => b.text)
      .join('\n');
  }
  return '';
}

function cleanPrompt(raw: string): string {
  const cmd = raw.match(/<command-name>([^<]+)<\/command-name>/);
  const stripped = raw.replace(CONTEXT_TAGS, '').replace(/<command-name>[^<]*<\/command-name>/g, '').trim();
  if (cmd) return `${cmd[1].trim()} ${stripped}`.trim();
  return stripped;
}

function push(
  ctx: Ctx,
  state: ParseState,
  key: string,
  ts: number,
  type: EventType,
  summary: string,
  extra: { toolName?: string | null; toolUseId?: string | null; detail?: unknown } = {},
): void {
  if (!ctx.emitEvents || !state.sessionId) return;
  ctx.events.push({
    dedupKey: key,
    sessionId: state.sessionId,
    ts,
    source: 'transcript',
    type,
    toolName: extra.toolName ?? null,
    toolUseId: extra.toolUseId ?? null,
    summary,
    detail: extra.detail === undefined ? null : redactValue(extra.detail, 1500),
  });
}

/**
 * Feed one raw JSONL line. Returns false if the line was corrupt.
 * Events are appended to `ctx.events` when `emitEvents` is true.
 */
// Bulky internal record types we never need. Skipping them before JSON.parse
// matters: on a real machine they are most of the bytes in ~/.claude/projects.
const SKIP_TYPES = new Set([
  'api-request-blob',
  'api-request',
  'api-request-shape',
  'data-flow-records',
  'file-history-snapshot',
  'atis-latch',
  'queue-operation',
  'tools-used',
  'session-owner',
  'attachment',
]);
const FIRST_TYPE = /"type":"([a-z-]+)"/;

export function shouldSkipLine(line: string): boolean {
  const m = FIRST_TYPE.exec(line.length > 600 ? line.slice(0, 600) : line);
  return !!m && SKIP_TYPES.has(m[1]);
}

export function parseLine(state: ParseState, line: string, ctx: Ctx): boolean {
  if (shouldSkipLine(line)) return true;
  const trimmed = line.trim();
  if (!trimmed) return true;
  let o: any;
  try {
    o = JSON.parse(trimmed);
  } catch {
    state.corruptLines++;
    return false;
  }
  if (!o || typeof o !== 'object') {
    state.corruptLines++;
    return false;
  }

  if (!state.sessionId && typeof o.sessionId === 'string') state.sessionId = o.sessionId;
  // First cwd = project root (Claude Code files the transcript under it).
  if (!state.cwd && typeof o.cwd === 'string' && o.cwd) state.cwd = o.cwd;
  if (typeof o.gitBranch === 'string' && o.gitBranch) state.gitBranch = o.gitBranch;
  if (typeof o.version === 'string') state.version = o.version;
  if (typeof o.entrypoint === 'string') state.entrypoint = o.entrypoint;

  const type = o.type;
  if (type === 'ai-title' && typeof o.aiTitle === 'string') state.aiTitle = o.aiTitle;
  if (type === 'custom-title' && typeof o.customTitle === 'string') state.customTitle = o.customTitle;
  if (type === 'summary' && typeof o.summary === 'string' && !state.aiTitle) state.aiTitle = o.summary;

  const ts = toMs(o.timestamp);
  // Only conversational entries move "activity" timestamps.
  const conversational = type === 'user' || type === 'assistant' || type === 'system';
  if (ts && conversational) {
    if (state.createdAt === null || ts < state.createdAt) state.createdAt = ts;
    if (state.lastActivityAt === null || ts > state.lastActivityAt) state.lastActivityAt = ts;
  }
  const uuid: string | null = typeof o.uuid === 'string' ? o.uuid : null;
  const at = ts ?? state.lastActivityAt ?? 0;

  if (type === 'assistant' && o.message && typeof o.message === 'object') {
    handleAssistant(state, o, uuid, at, ctx);
  } else if (type === 'user' && o.message && typeof o.message === 'object') {
    handleUser(state, o, uuid, at, ctx);
  } else if (type === 'system' && uuid) {
    if (o.level === 'error' || o.subtype === 'api_error') {
      const msg = typeof o.content === 'string' ? o.content : 'System error';
      push(ctx, state, `t:${uuid}`, at, 'error', oneLine(redactText(msg)));
      state.lastEntryKind = 'system_error';
    }
  }
  return true;
}

function handleAssistant(state: ParseState, o: any, uuid: string | null, ts: number, ctx: Ctx): void {
  const m = o.message;
  const model: string | null = typeof m.model === 'string' ? m.model : null;
  if (model && model !== '<synthetic>') state.model = model;

  if (o.isApiErrorMessage) {
    const t = textOfContent(m.content) || 'API error';
    state.lastEntryKind = 'api_error';
    state.lastActivitySummary = oneLine(redactText(t));
    if (uuid) push(ctx, state, `t:${uuid}`, ts, 'error', oneLine(redactText(t)));
    return;
  }

  const id: string | null = typeof m.id === 'string' ? m.id : null;
  if (m.usage && id) {
    const u = usageOf(m.usage);
    const idx = state.counted.findIndex(([k]) => k === id);
    let delta: TokenUsage;
    if (idx === -1) {
      delta = u;
      state.counted.push([id, u]);
      if (state.counted.length > 64) state.counted.shift();
      state.assistantMessages++;
    } else {
      const prev = state.counted[idx][1];
      delta = sub(u, prev);
      state.counted[idx][1] = maxU(prev, u);
    }
    addInto(state.tokens, delta);
    const c = estimateCost(model, delta);
    if (c === null) state.unpricedOutputTokens += delta.output;
    else state.costUsd += c;
  }

  if (typeof m.stop_reason === 'string') state.lastStopReason = m.stop_reason;
  state.lastEntryKind = `assistant:${m.stop_reason ?? 'partial'}`;

  const blocks: any[] = Array.isArray(m.content) ? m.content : [];
  blocks.forEach((b, i) => {
    if (!b || typeof b !== 'object') return;
    if (b.type === 'text' && typeof b.text === 'string' && b.text.trim()) {
      const s = oneLine(redactText(b.text), 200);
      state.lastActivitySummary = s;
      if (uuid) push(ctx, state, `t:${uuid}:${i}`, ts, 'assistant_message', s, { detail: { text: b.text } });
    } else if (b.type === 'tool_use') {
      state.toolCalls++;
      const name = String(b.name ?? 'tool');
      const s = summarizeToolInput(name, b.input);
      state.lastActivitySummary = s;
      state.lastEntryKind = 'assistant:tool_use';
      const filePath = EDIT_TOOLS.has(name) ? (b.input?.file_path ?? b.input?.notebook_path ?? null) : null;
      if (typeof b.id === 'string') {
        state.pendingTools.push([b.id, name, typeof filePath === 'string' ? filePath : null]);
        if (state.pendingTools.length > 128) state.pendingTools.shift();
      }
      if (uuid)
        push(ctx, state, `t:${uuid}:${i}`, ts, 'tool_call', s, {
          toolName: name,
          toolUseId: typeof b.id === 'string' ? b.id : null,
          detail: { input: b.input },
        });
    }
    // thinking / redacted_thinking blocks are intentionally ignored.
  });
}

function handleUser(state: ParseState, o: any, uuid: string | null, ts: number, ctx: Ctx): void {
  const c = o.message.content;
  const blocks: any[] = Array.isArray(c) ? c : [];
  const toolResults = blocks.filter((b) => b && b.type === 'tool_result');

  if (toolResults.length) {
    state.lastEntryKind = 'user:tool_result';
    toolResults.forEach((b, i) => {
      const id = typeof b.tool_use_id === 'string' ? b.tool_use_id : null;
      const pIdx = id ? state.pendingTools.findIndex(([k]) => k === id) : -1;
      const [, toolName, filePath] = pIdx >= 0 ? state.pendingTools[pIdx] : [null, null, null];
      if (pIdx >= 0) state.pendingTools.splice(pIdx, 1);
      const text = textOfContent(b.content);
      const isErr = b.is_error === true;
      if (isErr) state.toolErrors++;
      const s = `${toolName ?? 'tool'} ${isErr ? 'failed' : 'ok'}${text ? ': ' + oneLine(redactText(text), 140) : ''}`;
      if (uuid) {
        push(ctx, state, `t:${uuid}:r${i}`, ts, isErr ? 'tool_error' : 'tool_result', s, {
          toolName,
          toolUseId: id,
          detail: { output: text.slice(0, 1500), is_error: isErr },
        });
        if (!isErr && filePath) {
          push(ctx, state, `t:${uuid}:f${i}`, ts, 'file_change', `${toolName} ${filePath}`, {
            toolName,
            toolUseId: id,
            detail: { file: filePath },
          });
        }
      }
    });
    return;
  }

  if (o.isMeta || o.isCompactSummary || o.isVisibleInTranscriptOnly) return;
  const raw = typeof c === 'string' ? c : textOfContent(c);
  if (!raw) return;
  const cleaned = cleanPrompt(raw);
  if (!cleaned) return;
  state.userMessages++;
  state.lastEntryKind = 'user:prompt';
  const s = oneLine(redactText(cleaned), 200);
  state.lastActivitySummary = `Prompt: ${s}`;
  if (!state.firstPrompt && !/^\/\S+\s*$/.test(cleaned)) state.firstPrompt = oneLine(redactText(cleaned), 80);
  if (uuid) push(ctx, state, `t:${uuid}`, ts, 'user_prompt', s, { detail: { text: cleaned.slice(0, 4000) } });
}
