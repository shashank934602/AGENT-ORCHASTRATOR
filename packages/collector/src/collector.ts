// The collector: merges transcripts, hook events, live processes and managed
// runtimes into one normalized SessionRecord per session id, persists to
// SQLite and emits change events for the WebSocket layer.
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import type { DatabaseSync, StatementSync } from 'node:sqlite';
import type { Database } from '../../database/src/db.ts';
import { tx } from '../../database/src/db.ts';
import type { NormalizedEvent, SessionRecord, Origin, PermissionRequestRecord } from '../../shared/src/types.ts';
import { emptyUsage } from '../../shared/src/pricing.ts';
import { projectsDir, projectNameFor, isScratchPath } from '../../shared/src/paths.ts';
import { listTranscripts, isAllowedTranscriptPath, type TranscriptFile } from './discovery/scan.ts';
import { newParseState, parseLine, PARSER_VERSION, type ParseState } from './transcript-watcher/parser.ts';
import { readNewLines, type Cursor } from './transcript-watcher/tail.ts';
import { takeSnapshot, type LiveSnapshot } from './process-monitor/processes.ts';
import { computeStatus, originFromEntrypoint, originFromHint, type HookStateLite, type ManagedInfo } from './status.ts';
import { normalizeHook, type ForwardedHook } from './hooks/normalize.ts';

const run = promisify(execFile);

interface FileState {
  path: string;
  sessionId: string;
  projectKey: string;
  isSubagent: boolean;
  state: ParseState;
  cursor: Cursor | null;
  size: number;
  mtimeMs: number;
}

interface HookState extends HookStateLite {
  pidStart: string | null;
  permissionMode: string | null;
  model: string | null;
  cwd: string | null;
  transcriptPath: string | null;
}

export interface CollectorOptions {
  emitEvents?: boolean; // store transcript-derived events (false for a fast metadata-only scan)
  root?: string;
  livePollMs?: number;
}

export class Collector extends EventEmitter {
  readonly db: Database;
  readonly opts: Required<CollectorOptions>;
  private files = new Map<string, FileState>();
  private sessions = new Map<string, SessionRecord>();
  private hooks = new Map<string, HookState>();
  private learnedOrigin = new Map<string, { origin: Origin; detail: string }>();
  private live: LiveSnapshot | null = null;
  private dirty = new Set<string>();
  private watcher: fs.FSWatcher | null = null;
  private timers: NodeJS.Timeout[] = [];
  private pendingFiles = new Map<string, NodeJS.Timeout>();
  private stmts!: Record<string, StatementSync>;
  managedProvider: (sessionId: string) => ManagedInfo | null = () => null;
  managedIds: () => string[] = () => [];
  pendingPermissionFor: (sessionId: string) => boolean = () => false;
  stats = { corruptLines: 0, filesIngested: 0, eventsInserted: 0, hookEvents: 0, startedAt: Date.now() };

  constructor(db: Database, opts: CollectorOptions = {}) {
    super();
    this.db = db;
    this.opts = { emitEvents: opts.emitEvents ?? true, root: opts.root ?? projectsDir(), livePollMs: opts.livePollMs ?? 3000 };
    this.prepare();
  }

  private prepare(): void {
    const r: DatabaseSync = this.db.raw;
    this.stmts = {
      insertEvent: r.prepare(
        `INSERT OR IGNORE INTO events(dedup_key, session_id, ts, source, type, tool_name, tool_use_id, summary, detail)
         VALUES (?,?,?,?,?,?,?,?,?)`,
      ),
      upsertCursor: r.prepare(
        `INSERT INTO transcript_cursors(path, session_id, ino, head_hash, offset, state, updated_at) VALUES (?,?,?,?,?,?,?)
         ON CONFLICT(path) DO UPDATE SET session_id=excluded.session_id, ino=excluded.ino, head_hash=excluded.head_hash,
           offset=excluded.offset, state=excluded.state, updated_at=excluded.updated_at`,
      ),
      upsertSession: r.prepare(
        `INSERT INTO sessions(id, project_path, status, origin, last_activity_at, data, updated_at) VALUES (?,?,?,?,?,?,?)
         ON CONFLICT(id) DO UPDATE SET project_path=excluded.project_path, status=excluded.status, origin=excluded.origin,
           last_activity_at=excluded.last_activity_at, data=excluded.data, updated_at=excluded.updated_at`,
      ),
      upsertHook: r.prepare(
        `INSERT INTO hook_state(session_id, last_type, last_ts, notification_type, pid, pid_start, ended, end_reason, origin_hint,
           permission_mode, model, cwd, transcript_path) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)
         ON CONFLICT(session_id) DO UPDATE SET last_type=excluded.last_type, last_ts=excluded.last_ts,
           notification_type=excluded.notification_type, pid=excluded.pid, pid_start=excluded.pid_start, ended=excluded.ended,
           end_reason=excluded.end_reason, origin_hint=excluded.origin_hint, permission_mode=excluded.permission_mode,
           model=excluded.model, cwd=excluded.cwd, transcript_path=excluded.transcript_path`,
      ),
    };
  }

  // ---------------------------------------------------------------- lifecycle

  async start(opts: { watch?: boolean } = {}): Promise<void> {
    this.loadPersisted();
    this.scanAll();
    await this.refreshLive();
    this.flush(true);
    if (opts.watch) this.startWatching();
  }

  stop(): void {
    this.watcher?.close();
    for (const t of this.timers) clearInterval(t);
    for (const t of this.pendingFiles.values()) clearTimeout(t);
    this.timers = [];
  }

  private loadPersisted(): void {
    const r = this.db.raw;
    for (const row of r.prepare('SELECT path, session_id, ino, head_hash, offset, state FROM transcript_cursors').all() as any[]) {
      try {
        const state = JSON.parse(row.state) as ParseState;
        if (state.v !== PARSER_VERSION) continue; // parser changed: re-read this transcript from the start
        const isSubagent = row.path.includes(`${path.sep}subagents${path.sep}`);
        this.files.set(row.path, {
          path: row.path,
          sessionId: row.session_id,
          projectKey: '',
          isSubagent,
          state,
          cursor: { ino: row.ino, headHash: row.head_hash, offset: row.offset },
          size: row.offset,
          mtimeMs: 0,
        });
      } catch {}
    }
    for (const row of r.prepare('SELECT id, data FROM sessions').all() as any[]) {
      try {
        const rec = JSON.parse(row.data) as SessionRecord;
        this.sessions.set(rec.id, rec);
        if (rec.origin === 'cursor' || rec.origin === 'vscode' || rec.origin === 'orchestrator' || (rec.origin === 'terminal' && rec.originDetail)) {
          this.learnedOrigin.set(rec.id, { origin: rec.origin, detail: rec.originDetail ?? '' });
        }
      } catch {}
    }
    for (const row of r.prepare('SELECT * FROM hook_state').all() as any[]) {
      this.hooks.set(row.session_id, {
        lastType: row.last_type,
        lastTs: row.last_ts,
        notificationType: row.notification_type,
        pid: row.pid,
        pidStart: row.pid_start,
        ended: !!row.ended,
        endReason: row.end_reason,
        originHint: row.origin_hint,
        permissionMode: row.permission_mode,
        model: row.model,
        cwd: row.cwd,
        transcriptPath: row.transcript_path,
      });
    }
  }

  // ---------------------------------------------------------------- transcripts

  scanAll(): void {
    const seen = new Set<string>();
    for (const tf of listTranscripts(this.opts.root)) {
      seen.add(tf.path);
      const fs0 = this.files.get(tf.path);
      if (fs0 && fs0.cursor && fs0.cursor.offset === tf.size && fs0.mtimeMs === tf.mtimeMs) continue;
      this.ingestFile(tf);
    }
    // Transcripts deleted from disk: keep history in the DB but stop tracking.
    for (const p of [...this.files.keys()]) if (!seen.has(p)) this.files.delete(p);
  }

  ingestPath(p: string): void {
    if (!p.endsWith('.jsonl') || !isAllowedTranscriptPath(p, this.opts.root)) return;
    const rel = path.relative(fs.realpathSync(this.opts.root), fs.realpathSync(p)).split(path.sep);
    let st: fs.Stats;
    try {
      st = fs.statSync(p);
    } catch {
      return;
    }
    let tf: TranscriptFile | null = null;
    if (rel.length === 2) {
      tf = { path: fs.realpathSync(p), sessionId: rel[1].slice(0, -6), projectKey: rel[0], isSubagent: false, size: st.size, mtimeMs: st.mtimeMs };
    } else if (rel.length === 4 && rel[2] === 'subagents') {
      tf = { path: fs.realpathSync(p), sessionId: rel[1], projectKey: rel[0], isSubagent: true, size: st.size, mtimeMs: st.mtimeMs };
    }
    if (tf && /^[0-9a-f-]{36}$/i.test(tf.sessionId)) this.ingestFile(tf);
  }

  private ingestFile(tf: TranscriptFile): void {
    let f = this.files.get(tf.path);
    if (!f) {
      f = { path: tf.path, sessionId: tf.sessionId, projectKey: tf.projectKey, isSubagent: tf.isSubagent, state: newParseState(), cursor: null, size: 0, mtimeMs: 0 };
      this.files.set(tf.path, f);
    }
    f.projectKey = tf.projectKey;
    let more = true;
    let guard = 0;
    while (more && guard++ < 1000) {
      let res;
      try {
        res = readNewLines(tf.path, f.cursor);
      } catch {
        return; // vanished between listing and reading
      }
      if (res.reset) f.state = newParseState();
      const events: NormalizedEvent[] = [];
      const ctx = { events, emitEvents: this.opts.emitEvents && !f.isSubagent };
      const before = f.state.corruptLines;
      for (const line of res.lines) parseLine(f.state, line, ctx);
      this.stats.corruptLines += f.state.corruptLines - before;
      f.cursor = res.cursor;
      more = res.more;
      tx(this.db.raw, () => {
        for (const e of events) this.insertEvent(e, false);
        this.stmts.upsertCursor.run(f!.path, f!.sessionId, res.cursor.ino, res.cursor.headHash, res.cursor.offset, JSON.stringify(f!.state), Date.now());
      });
      if (this.opts.emitEvents) for (const e of events) this.emit('event', e);
      if (!res.lines.length && !res.reset) break;
    }
    f.size = tf.size;
    f.mtimeMs = tf.mtimeMs;
    this.stats.filesIngested++;
    this.dirty.add(f.sessionId);
  }

  private insertEvent(e: NormalizedEvent, emit = true): boolean {
    const r = this.stmts.insertEvent.run(
      e.dedupKey,
      e.sessionId,
      e.ts,
      e.source,
      e.type,
      e.toolName,
      e.toolUseId,
      e.summary,
      e.detail === null || e.detail === undefined ? null : JSON.stringify(e.detail),
    );
    const inserted = Number(r.changes) > 0;
    if (inserted) {
      this.stats.eventsInserted++;
      if (emit) this.emit('event', e);
    }
    return inserted;
  }

  /** Orchestrator / audit events go through the same table. */
  recordEvent(e: NormalizedEvent): void {
    this.insertEvent(e, true);
  }

  // ---------------------------------------------------------------- hooks

  async ingestHook(f: ForwardedHook): Promise<{ ok: boolean; sessionId?: string }> {
    const n = normalizeHook(f);
    if (!n) return { ok: false };
    this.stats.hookEvents++;
    const prev = this.hooks.get(n.sessionId);
    let pid = prev?.pid ?? null;
    let pidStart = prev?.pidStart ?? null;
    if ((!pid || n.hookName === 'SessionStart') && f.ppid) {
      const found = await resolveClaudeAncestor(f.ppid);
      if (found) {
        const isNew = found.pid !== prev?.pid;
        pid = found.pid;
        pidStart = found.startUtc;
        if (isNew) await this.refreshLive();
      }
    }
    const h: HookState = {
      lastType: n.stateType,
      lastTs: n.ts,
      notificationType: n.notificationType,
      pid,
      pidStart,
      ended: n.ended || (!!prev?.ended && n.hookName !== 'SessionStart' ? prev.ended : false),
      endReason: n.ended ? n.endReason : n.hookName === 'SessionStart' ? null : (prev?.endReason ?? null),
      originHint: n.originHint ?? prev?.originHint ?? null,
      permissionMode: n.permissionMode ?? prev?.permissionMode ?? null,
      model: n.model ?? prev?.model ?? null,
      cwd: prev?.cwd ?? n.cwd,
      transcriptPath: n.transcriptPath ?? prev?.transcriptPath ?? null,
    };
    // Ignore out-of-order delivery (spool replay) for status purposes.
    if (prev && prev.lastTs > n.ts) {
      h.lastType = prev.lastType;
      h.lastTs = prev.lastTs;
      h.notificationType = prev.notificationType;
    }
    this.hooks.set(n.sessionId, h);
    this.stmts.upsertHook.run(
      n.sessionId, h.lastType, h.lastTs, h.notificationType, h.pid, h.pidStart, h.ended ? 1 : 0, h.endReason,
      h.originHint, h.permissionMode, h.model, h.cwd, h.transcriptPath,
    );
    if (n.event) this.insertEvent(n.event);
    // The hook tells us exactly which transcript changed: read it now instead of waiting for FSEvents.
    if (n.transcriptPath) this.ingestPath(n.transcriptPath);
    this.dirty.add(n.sessionId);
    this.flush();
    return { ok: true, sessionId: n.sessionId };
  }

  /** Replay events spooled by hook.mjs while the collector was down. */
  async drainSpool(file: string): Promise<number> {
    let text: string;
    const tmp = `${file}.draining`;
    try {
      fs.renameSync(file, tmp);
      text = fs.readFileSync(tmp, 'utf8');
    } catch {
      return 0;
    }
    let n = 0;
    for (const line of text.split('\n')) {
      if (!line.trim()) continue;
      try {
        await this.ingestHook(JSON.parse(line));
        n++;
      } catch {}
    }
    fs.rmSync(tmp, { force: true });
    return n;
  }

  // ---------------------------------------------------------------- live processes

  async refreshLive(): Promise<void> {
    try {
      this.live = await takeSnapshot();
    } catch {
      this.live = null;
    }
    for (const id of this.sessions.keys()) this.dirty.add(id);
    for (const f of this.files.values()) this.dirty.add(f.sessionId);
  }

  getLive(): LiveSnapshot | null {
    return this.live;
  }

  // ---------------------------------------------------------------- aggregation

  /** Rebuild dirty sessions, persist and emit the ones that changed. */
  flush(all = false): void {
    const ids = all ? new Set([...this.dirty, ...this.sessions.keys(), ...[...this.files.values()].map((f) => f.sessionId)]) : this.dirty;
    if (!ids.size) return;
    const inferred = this.inferProcessOwners();
    const changed: SessionRecord[] = [];
    for (const id of ids) {
      const rec = this.build(id, inferred.get(id) ?? null);
      if (!rec) continue;
      const prev = this.sessions.get(id);
      const prevJson = prev ? JSON.stringify(prev) : '';
      const json = JSON.stringify(rec);
      if (json !== prevJson) {
        this.sessions.set(id, rec);
        changed.push(rec);
      }
    }
    this.dirty.clear();
    if (!changed.length) return;
    tx(this.db.raw, () => {
      for (const r of changed) this.stmts.upsertSession.run(r.id, r.projectPath, r.status, r.origin, r.lastActivityAt, JSON.stringify(r), Date.now());
    });
    for (const r of changed) this.emit('session', r);
  }

  /** Unmapped claude processes -> newest transcript in the same cwd (weak evidence). */
  private inferProcessOwners(): Map<string, number> {
    const out = new Map<string, number>();
    if (!this.live) return out;
    const owned = new Set<number>();
    for (const v of this.live.bySession.values()) owned.add(v.pid);
    for (const h of this.hooks.values()) if (h.pid) owned.add(h.pid);
    for (const p of this.live.processes) {
      if (owned.has(p.pid) || !p.cwd) continue;
      let best: { id: string; at: number } | null = null;
      for (const f of this.files.values()) {
        if (f.isSubagent || f.state.cwd !== p.cwd) continue;
        if (this.live.bySession.has(f.sessionId)) continue;
        const at = f.state.lastActivityAt ?? 0;
        if (!best || at > best.at) best = { id: f.sessionId, at };
      }
      const started = Date.parse(p.startUtc + ' UTC');
      if (best && (!Number.isFinite(started) || best.at >= started - 60_000)) out.set(best.id, p.pid);
    }
    return out;
  }

  private build(id: string, inferredPid: number | null): SessionRecord | null {
    let main: FileState | null = null;
    const subs: FileState[] = [];
    for (const f of this.files.values()) {
      if (f.sessionId !== id) continue;
      if (f.isSubagent) subs.push(f);
      else main = f;
    }
    const prev = this.sessions.get(id);
    const hook = this.hooks.get(id) ?? null;
    const managed = this.managedProvider(id);
    if (!main && !prev && !hook && !managed) return null;
    const s = main?.state ?? newParseState();

    const tokens = { ...(prev && !main ? prev.tokens : s.tokens) };
    let cost = main ? s.costUsd : (prev?.estimatedCostUsd ?? 0);
    let priced = main ? s.costUsd > 0 || s.tokens.output === 0 : prev?.estimatedCostUsd != null;
    for (const sf of subs) {
      tokens.input += sf.state.tokens.input;
      tokens.output += sf.state.tokens.output;
      tokens.cacheRead += sf.state.tokens.cacheRead;
      tokens.cacheWrite5m += sf.state.tokens.cacheWrite5m;
      tokens.cacheWrite1h += sf.state.tokens.cacheWrite1h;
      cost = (cost ?? 0) + sf.state.costUsd;
      if (sf.state.costUsd > 0) priced = true;
    }

    // Live process evidence
    const reg = this.live?.bySession.get(id) ?? null;
    let alive = false;
    let livePid: number | null = null;
    let via: 'session-registry' | 'hook' | 'orchestrator' | null = null;
    let proc = reg?.process ?? null;
    if (reg) {
      alive = true;
      livePid = reg.pid;
      via = 'session-registry';
    } else if (hook?.pid && this.live) {
      const p = this.live.processes.find((x) => x.pid === hook.pid && (!hook.pidStart || x.startUtc === hook.pidStart));
      if (p) {
        alive = true;
        livePid = p.pid;
        via = 'hook';
        proc = p;
      } else if (this.live.takenAt < hook.lastTs && !hook.ended) {
        alive = true; // reported after the last process poll; verified on the next one
        livePid = hook.pid;
        via = 'hook';
      }
    }
    if (!proc && inferredPid && this.live) proc = this.live.processes.find((x) => x.pid === inferredPid) ?? null;

    const projectPath = s.cwd ?? hook?.cwd ?? prev?.projectPath ?? reg?.registry.cwd ?? '';
    const entrypoint = s.entrypoint ?? reg?.registry.entrypoint ?? prev?.entrypoint ?? null;

    // Origin: managed > live process > hook env hint > learned > entrypoint
    let { origin, detail } = originFromEntrypoint(entrypoint) as { origin: Origin; detail: string | null };
    const learned = this.learnedOrigin.get(id);
    if (learned && (origin === 'ide' || origin === 'terminal' || origin === 'unknown')) ({ origin, detail } = learned);
    const hinted = originFromHint(hook?.originHint ?? null);
    if (hinted && origin === 'ide') ({ origin, detail } = hinted);
    if (proc && (alive || inferredPid)) {
      if ((origin === 'ide' || origin === 'unknown') && (proc.origin === 'cursor' || proc.origin === 'vscode')) {
        origin = proc.origin;
        detail = proc.originDetail;
      } else if (origin === 'terminal' && proc.origin === 'terminal') {
        detail = `Terminal (${proc.originDetail})`;
      }
      if (entrypoint && (origin === 'cursor' || origin === 'vscode' || (origin === 'terminal' && detail))) this.learnedOrigin.set(id, { origin, detail: detail ?? '' });
    }
    if (managed || learned?.origin === 'orchestrator') {
      origin = 'orchestrator';
      detail = 'Launched by this dashboard';
      this.learnedOrigin.set(id, { origin, detail });
    }

    const st = computeStatus({
      now: Date.now(),
      lastActivityAt: s.lastActivityAt ?? prev?.lastActivityAt ?? null,
      lastEntryKind: s.lastEntryKind ?? prev?.lastEntryKind ?? null,
      hook,
      live: {
        alive,
        pid: livePid,
        via,
        registryStatus: reg?.registry.status ?? null,
        registryUpdatedAt: reg?.registry.statusUpdatedAt ?? null,
        processOrigin: proc?.origin ?? null,
        processOriginDetail: proc?.originDetail ?? null,
        inferredPid: alive ? null : inferredPid,
      },
      managed,
      pendingPermission: this.pendingPermissionFor(id),
    });

    const lastActivityAt = Math.max(s.lastActivityAt ?? 0, hook?.lastTs ?? 0, prev && !main ? (prev.lastActivityAt ?? 0) : 0) || null;
    const title = s.customTitle ?? s.aiTitle ?? reg?.registry.name ?? s.firstPrompt ?? prev?.title ?? null;
    return {
      id,
      projectPath,
      projectName: projectPath ? projectNameFor(projectPath) : (main?.projectKey ?? 'Unknown'),
      projectKey: main?.projectKey ?? prev?.projectKey ?? '',
      transcriptPath: main?.path ?? prev?.transcriptPath ?? hook?.transcriptPath ?? '',
      title,
      origin,
      originDetail: detail,
      entrypoint,
      model: s.model ?? hook?.model ?? prev?.model ?? null,
      gitBranch: s.gitBranch ?? prev?.gitBranch ?? null,
      claudeVersion: s.version ?? prev?.claudeVersion ?? null,
      createdAt: s.createdAt ?? prev?.createdAt ?? null,
      lastActivityAt,
      userMessages: main ? s.userMessages : (prev?.userMessages ?? 0),
      assistantMessages: main ? s.assistantMessages : (prev?.assistantMessages ?? 0),
      toolCalls: (main ? s.toolCalls : (prev?.toolCalls ?? 0)) + subs.reduce((a, f) => a + f.state.toolCalls, 0),
      toolErrors: (main ? s.toolErrors : (prev?.toolErrors ?? 0)) + subs.reduce((a, f) => a + f.state.toolErrors, 0),
      subagentCount: subs.length || (prev && !main ? prev.subagentCount : 0),
      tokens: tokens ?? emptyUsage(),
      estimatedCostUsd: priced ? Math.round((cost ?? 0) * 10000) / 10000 : null,
      lastStopReason: s.lastStopReason ?? prev?.lastStopReason ?? null,
      lastEntryKind: s.lastEntryKind ?? prev?.lastEntryKind ?? null,
      lastActivitySummary: s.lastActivitySummary ?? prev?.lastActivitySummary ?? null,
      status: st.status,
      statusConfidence: st.confidence,
      statusEvidence: st.evidence,
      pid: livePid ?? managed?.pid ?? (st.status === 'running' ? inferredPid : null),
      managed: !!managed?.running,
      isScratch: isScratchPath(projectPath),
    };
  }

  // ---------------------------------------------------------------- watching

  private startWatching(): void {
    try {
      this.watcher = fs.watch(this.opts.root, { recursive: true }, (_evt, name) => {
        if (!name || !String(name).endsWith('.jsonl')) return;
        const full = path.join(this.opts.root, String(name));
        const t = this.pendingFiles.get(full);
        if (t) clearTimeout(t);
        this.pendingFiles.set(
          full,
          setTimeout(() => {
            this.pendingFiles.delete(full);
            this.ingestPath(full);
            this.flush();
          }, 120),
        );
      });
    } catch (e) {
      this.emit('warn', `fs.watch unavailable, relying on polling: ${(e as Error).message}`);
    }
    // Safety nets: periodic rescan (missed FS events, new dirs) and live process polling.
    this.timers.push(
      setInterval(() => {
        this.scanAll();
        this.flush();
      }, 10_000),
      setInterval(() => {
        void this.refreshLive().then(() => this.flush());
      }, this.opts.livePollMs),
    );
  }

  // ---------------------------------------------------------------- queries used by the API

  listSessions(): SessionRecord[] {
    return [...this.sessions.values()].sort((a, b) => (b.lastActivityAt ?? 0) - (a.lastActivityAt ?? 0));
  }

  getSession(id: string): SessionRecord | null {
    return this.sessions.get(id) ?? null;
  }

  markDirty(id: string): void {
    this.dirty.add(id);
    this.flush();
  }

  subagentFiles(id: string): Array<{ path: string; agentId: string; toolCalls: number; lastActivityAt: number | null; tokensOut: number; summary: string | null }> {
    const out = [];
    for (const f of this.files.values()) {
      if (f.sessionId !== id || !f.isSubagent) continue;
      out.push({
        path: f.path,
        agentId: path.basename(f.path, '.jsonl'),
        toolCalls: f.state.toolCalls,
        lastActivityAt: f.state.lastActivityAt,
        tokensOut: f.state.tokens.output,
        summary: f.state.firstPrompt ?? f.state.lastActivitySummary,
      });
    }
    return out.sort((a, b) => (b.lastActivityAt ?? 0) - (a.lastActivityAt ?? 0));
  }
}

/** Walk up from a hook's parent pid to the owning `claude` process (max 4 levels). */
async function resolveClaudeAncestor(ppid: number): Promise<{ pid: number; startUtc: string } | null> {
  let pid = ppid;
  for (let i = 0; i < 4 && pid > 1; i++) {
    try {
      const { stdout } = await run('ps', ['-o', 'ppid=,lstart=,comm=', '-p', String(pid)], { env: { ...process.env, TZ: 'UTC', LC_ALL: 'C' } });
      const m = stdout.match(/^\s*(\d+)\s+(\w{3}\s+\w{3}\s+\d+\s+[\d:]+\s+\d{4})\s+(.*)$/m);
      if (!m) return null;
      const comm = m[3].trim();
      if (path.basename(comm) === 'claude' || /claude-code\/cli/.test(comm)) {
        return { pid, startUtc: m[2].replace(/\s+/g, ' ').trim() };
      }
      pid = Number(m[1]);
    } catch {
      return null;
    }
  }
  return null;
}

export type { PermissionRequestRecord };
