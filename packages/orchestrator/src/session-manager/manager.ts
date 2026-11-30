// Owns managed sessions (launched by this app), the permission broker and the audit log.
import { EventEmitter } from 'node:events';
import crypto from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import type { PermissionRequestRecord } from '../../../shared/src/types.ts';
import { oneLine, redactText } from '../../../shared/src/redact.ts';
import { StreamJsonRuntime, type LaunchSpec, type OutputLine } from '../runtime-adapters/stream-json.ts';

export interface ManagedState {
  sessionId: string;
  runId: string;
  pid: number | null;
  running: boolean;
  busy: boolean;
  cwd: string;
  permissionMode: string;
  startedAt: number;
  exitCode: number | null;
  output: OutputLine[];
}

export class SessionManager extends EventEmitter {
  private raw: DatabaseSync;
  private runs = new Map<string, { runId: string; rt: StreamJsonRuntime; output: OutputLine[] }>();

  constructor(raw: DatabaseSync) {
    super();
    this.raw = raw;
    // Runs from a previous collector process lost their stdio pipes: we can no longer control them.
    this.raw
      .prepare(`UPDATE managed_runs SET status='orphaned', ended_at=? WHERE status IN ('starting','running')`)
      .run(Date.now());
  }

  audit(action: string, sessionId: string | null, details: unknown, result: string): void {
    this.raw
      .prepare('INSERT INTO audit_log(ts, action, session_id, details, result) VALUES (?,?,?,?,?)')
      .run(Date.now(), action, sessionId, JSON.stringify(details ?? null), result);
    this.emit('audit', { action, sessionId, result });
  }

  has(sessionId: string): boolean {
    return this.runs.get(sessionId)?.rt.running ?? false;
  }

  ids(): string[] {
    return [...this.runs.keys()];
  }

  info(sessionId: string): { running: boolean; busy: boolean; pid: number | null; exitCode: number | null; stoppedByUser: boolean } | null {
    const r = this.runs.get(sessionId);
    if (!r) return null;
    return { running: r.rt.running, busy: r.rt.running && r.rt.busy, pid: r.rt.running ? r.rt.pid : null, exitCode: r.rt.exitCode, stoppedByUser: r.rt.stopping };
  }

  state(sessionId: string): ManagedState | null {
    const r = this.runs.get(sessionId);
    if (!r) return null;
    return {
      sessionId,
      runId: r.runId,
      pid: r.rt.pid,
      running: r.rt.running,
      busy: r.rt.busy,
      cwd: r.rt.spec.cwd,
      permissionMode: r.rt.spec.permissionMode,
      startedAt: r.rt.startedAt,
      exitCode: r.rt.exitCode,
      output: r.output.slice(-200),
    };
  }

  launch(spec: LaunchSpec, firstPrompt?: string | null): ManagedState {
    if (this.has(spec.sessionId)) throw new Error('Session is already running under this dashboard');
    const runId = crypto.randomUUID();
    const rt = new StreamJsonRuntime(spec);
    const entry = { runId, rt, output: [] as OutputLine[] };
    this.runs.set(spec.sessionId, entry);
    rt.on('output', (o: OutputLine) => {
      const line = { ...o, text: redactText(o.text) };
      entry.output.push(line);
      if (entry.output.length > 500) entry.output.shift();
      this.emit('output', spec.sessionId, line);
    });
    rt.on('state', () => this.emit('state', spec.sessionId));
    rt.on('exit', (code: number | null) => {
      this.raw
        .prepare(`UPDATE managed_runs SET status=?, ended_at=?, exit_code=? WHERE id=?`)
        .run(rt.stopping ? 'stopped' : code === 0 ? 'exited' : 'failed', Date.now(), code, runId);
      this.emit('state', spec.sessionId);
    });
    this.raw
      .prepare(
        `INSERT INTO managed_runs(id, session_id, adapter, pid, cwd, permission_mode, status, started_at) VALUES (?,?,?,?,?,?,?,?)`,
      )
      .run(runId, spec.sessionId, 'stream-json', null, spec.cwd, spec.permissionMode, 'starting', Date.now());
    rt.start();
    this.raw.prepare(`UPDATE managed_runs SET pid=?, status='running' WHERE id=?`).run(rt.pid, runId);
    if (firstPrompt && firstPrompt.trim()) rt.send(firstPrompt);
    this.emit('state', spec.sessionId);
    return this.state(spec.sessionId)!;
  }

  send(sessionId: string, text: string): void {
    const r = this.runs.get(sessionId);
    if (!r || !r.rt.running) throw new Error('Not a running managed session');
    r.rt.send(text);
    const line: OutputLine = { ts: Date.now(), kind: 'user', text: `You: ${oneLine(redactText(text), 300)}` };
    r.output.push(line);
    this.emit('output', sessionId, line);
  }

  async stop(sessionId: string): Promise<number | null> {
    const r = this.runs.get(sessionId);
    if (!r || !r.rt.running) throw new Error('Not a running managed session');
    return r.rt.stop();
  }

  async stopAll(): Promise<void> {
    await Promise.all([...this.runs.values()].filter((r) => r.rt.running).map((r) => r.rt.stop()));
  }

  // ------------------------------------------------------------ permission broker

  private pending = new Map<string, { rec: PermissionRequestRecord; resolve: (d: { decision: 'allow' | 'deny' | null; message?: string }) => void; timer: NodeJS.Timeout }>();

  hasPending(sessionId: string): boolean {
    for (const p of this.pending.values()) if (p.rec.sessionId === sessionId) return true;
    return false;
  }

  listPending(): PermissionRequestRecord[] {
    return [...this.pending.values()].map((p) => p.rec);
  }

  /** Called by the hook endpoint; resolves when decided in the dashboard or on timeout (null). */
  requestPermission(sessionId: string, toolName: string, summary: string, timeoutMs: number): { id: string; result: Promise<{ decision: 'allow' | 'deny' | null; message?: string }> } {
    const rec: PermissionRequestRecord = {
      id: crypto.randomUUID(),
      sessionId,
      toolName,
      summary,
      status: 'pending',
      createdAt: Date.now(),
      decidedAt: null,
    };
    this.raw
      .prepare('INSERT INTO permission_requests(id, session_id, tool_name, summary, status, created_at) VALUES (?,?,?,?,?,?)')
      .run(rec.id, sessionId, toolName, summary, 'pending', rec.createdAt);
    const result = new Promise<{ decision: 'allow' | 'deny' | null; message?: string }>((resolve) => {
      const timer = setTimeout(() => this.finish(rec.id, null), timeoutMs);
      this.pending.set(rec.id, { rec, resolve, timer });
    });
    this.emit('permission', rec);
    return { id: rec.id, result };
  }

  decide(id: string, decision: 'allow' | 'deny'): PermissionRequestRecord {
    const p = this.pending.get(id);
    if (!p) throw new Error('Permission request is no longer pending');
    return this.finish(id, decision)!;
  }

  /** Hook process went away (Claude answered locally or was interrupted). */
  cancel(id: string): void {
    this.finish(id, null);
  }

  private finish(id: string, decision: 'allow' | 'deny' | null): PermissionRequestRecord | null {
    const p = this.pending.get(id);
    if (!p) return null;
    clearTimeout(p.timer);
    this.pending.delete(id);
    p.rec.status = decision === 'allow' ? 'approved' : decision === 'deny' ? 'denied' : 'expired';
    p.rec.decidedAt = Date.now();
    this.raw.prepare('UPDATE permission_requests SET status=?, decided_at=? WHERE id=?').run(p.rec.status, p.rec.decidedAt, id);
    p.resolve({ decision });
    this.emit('permission', p.rec);
    return p.rec;
  }
}
