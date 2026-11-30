// Test fixtures: fake ~/.claude/projects trees written to a temp dir.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';

export function tmpHome(): { root: string; claude: string; projects: string; data: string; cleanup: () => void } {
  const root = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), 'cso-test-'));
  const claude = path.join(root, '.claude');
  const projects = path.join(claude, 'projects');
  const data = path.join(root, '.claude-orchestrator');
  fs.mkdirSync(projects, { recursive: true });
  fs.mkdirSync(path.join(claude, 'sessions'), { recursive: true });
  process.env.CSO_CLAUDE_HOME = claude;
  process.env.CSO_DATA_DIR = data;
  return { root, claude, projects, data, cleanup: () => fs.rmSync(root, { recursive: true, force: true }) };
}

export const uuid = () => crypto.randomUUID();

let clock = Date.parse('2026-11-01T10:00:00Z');
export function ts(): string {
  clock += 1000;
  return new Date(clock).toISOString();
}

export interface Line {
  [k: string]: unknown;
}

export function user(sessionId: string, cwd: string, text: string, extra: Line = {}): Line {
  return { type: 'user', uuid: uuid(), sessionId, cwd, entrypoint: 'cli', version: '2.1.332', gitBranch: 'main', timestamp: ts(), message: { role: 'user', content: text }, ...extra };
}

export function assistantText(sessionId: string, cwd: string, text: string, opts: { id?: string; stop?: string; model?: string; out?: number; entrypoint?: string } = {}): Line {
  return {
    type: 'assistant',
    uuid: uuid(),
    sessionId,
    cwd,
    entrypoint: opts.entrypoint ?? 'cli',
    timestamp: ts(),
    message: {
      id: opts.id ?? `msg_${uuid()}`,
      model: opts.model ?? 'claude-opus-5-5',
      role: 'assistant',
      stop_reason: opts.stop ?? 'end_turn',
      content: [{ type: 'thinking', thinking: 'SECRET-REASONING' }, { type: 'text', text }],
      usage: { input_tokens: 10, output_tokens: opts.out ?? 100, cache_read_input_tokens: 1000, cache_creation: { ephemeral_5m_input_tokens: 0, ephemeral_1h_input_tokens: 50 } },
    },
  };
}

export function toolUse(sessionId: string, cwd: string, name: string, input: Line, id = `toolu_${uuid()}`): Line {
  return {
    type: 'assistant',
    uuid: uuid(),
    sessionId,
    cwd,
    timestamp: ts(),
    message: { id: `msg_${uuid()}`, model: 'claude-opus-5-5', role: 'assistant', stop_reason: 'tool_use', content: [{ type: 'tool_use', id, name, input }], usage: { input_tokens: 1, output_tokens: 5 } },
  };
}

export function toolResult(sessionId: string, cwd: string, toolUseId: string, content: string, isError = false): Line {
  return { type: 'user', uuid: uuid(), sessionId, cwd, timestamp: ts(), message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: toolUseId, content, is_error: isError }] } };
}

export function encode(cwd: string): string {
  return cwd.replace(/[^a-zA-Z0-9]/g, '-');
}

export function writeTranscript(projects: string, cwd: string, sessionId: string, lines: Array<Line | string>, opts: { subagentOf?: string } = {}): string {
  const dir = opts.subagentOf ? path.join(projects, encode(cwd), opts.subagentOf, 'subagents') : path.join(projects, encode(cwd));
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, opts.subagentOf ? `agent-${sessionId.slice(0, 8)}.jsonl` : `${sessionId}.jsonl`);
  fs.writeFileSync(file, lines.map((l) => (typeof l === 'string' ? l : JSON.stringify(l))).join('\n') + '\n');
  return file;
}

export function append(file: string, lines: Array<Line | string>, newline = true): void {
  fs.appendFileSync(file, lines.map((l) => (typeof l === 'string' ? l : JSON.stringify(l))).join('\n') + (newline ? '\n' : ''));
}

export function waitFor(pred: () => boolean, ms = 5000): Promise<void> {
  const t0 = Date.now();
  return new Promise((resolve, reject) => {
    const tick = () => {
      if (pred()) return resolve();
      if (Date.now() - t0 > ms) return reject(new Error('timed out waiting'));
      setTimeout(tick, 25);
    };
    tick();
  });
}
