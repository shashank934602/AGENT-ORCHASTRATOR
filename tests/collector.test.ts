// Integration tests for discovery, transcript watching, hooks and status.
// Scenario numbers refer to plan.md §10.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { tmpHome, uuid, user, assistantText, toolUse, toolResult, writeTranscript, append, waitFor } from './helpers.ts';
import { openDatabase } from '../packages/database/src/db.ts';
import { Collector } from '../packages/collector/src/collector.ts';
import type { ForwardedHook } from '../packages/collector/src/hooks/normalize.ts';

function setup() {
  const h = tmpHome();
  const db = openDatabase(path.join(h.data, 'test.db'));
  const c = new Collector(db, { root: h.projects });
  return { h, db, c };
}

function hook(sessionId: string, name: string, extra: Record<string, unknown> = {}, at = Date.now()): ForwardedHook {
  return { event_id: uuid(), received_at: at, ppid: null, env_hint: null, input: { session_id: sessionId, hook_event_name: name, cwd: '/tmp/x', ...extra } };
}

const countEvents = (db: ReturnType<typeof openDatabase>, sid?: string) =>
  (db.raw.prepare(`SELECT COUNT(*) n FROM events ${sid ? 'WHERE session_id=?' : ''}`).get(...(sid ? [sid] : [])) as { n: number }).n;

test('S1: one project with three concurrent sessions is shown as three records', async () => {
  const { h, db, c } = setup();
  const cwd = '/Users/me/Desktop/FatCat';
  const ids = [uuid(), uuid(), uuid()];
  for (const id of ids) writeTranscript(h.projects, cwd, id, [user(id, cwd, `task for ${id}`), assistantText(id, cwd, 'ok')]);
  await c.start();
  const list = c.listSessions();
  assert.equal(list.length, 3);
  assert.deepEqual(new Set(list.map((s) => s.id)), new Set(ids));
  assert.ok(list.every((s) => s.projectPath === cwd && s.projectName === 'FatCat'));
  c.stop(); db.close(); h.cleanup();
});

test('S2: three projects stay independent and group by folder', async () => {
  const { h, db, c } = setup();
  for (const cwd of ['/p/FatCat', '/p/chimcare', '/p/research']) {
    const id = uuid();
    writeTranscript(h.projects, cwd, id, [user(id, cwd, 'hi'), assistantText(id, cwd, 'hello')]);
  }
  await c.start();
  const byProject = new Map<string, number>();
  for (const s of c.listSessions()) byProject.set(s.projectName, (byProject.get(s.projectName) ?? 0) + 1);
  assert.deepEqual(Object.fromEntries(byProject), { FatCat: 1, chimcare: 1, research: 1 });
  c.stop(); db.close(); h.cleanup();
});

test('S3–S6: app origin from transcript entrypoint and hook hints', async () => {
  const { h, db, c } = setup();
  const cwd = '/p/app';
  const mk = (entrypoint: string) => {
    const id = uuid();
    writeTranscript(h.projects, cwd, id, [user(id, cwd, 'x', { entrypoint }), assistantText(id, cwd, 'y', { entrypoint })]);
    return id;
  };
  const vs = mk('claude-vscode');
  const cur = mk('claude-vscode');
  const term = mk('cli');
  const desk = mk('claude-desktop');
  await c.start();
  // Cursor vs VS Code is only distinguishable with a hook env hint (or a live process path).
  await c.ingestHook({ ...hook(cur, 'Stop'), env_hint: { bundle: 'com.todesktop.230313mzl4w4u92', term: null, cursor: true } });
  await c.ingestHook({ ...hook(vs, 'Stop'), env_hint: { bundle: 'com.microsoft.VSCode', term: 'vscode', cursor: false } });
  assert.equal(c.getSession(vs)!.origin, 'vscode');
  assert.equal(c.getSession(cur)!.origin, 'cursor');
  assert.equal(c.getSession(term)!.origin, 'terminal');
  assert.equal(c.getSession(desk)!.origin, 'desktop');
  c.stop(); db.close(); h.cleanup();
});

test('S7: completed session — clean finish without process (low) and SessionEnd hook (high)', async () => {
  const { h, db, c } = setup();
  const cwd = '/p/done';
  const a = uuid();
  const b = uuid();
  writeTranscript(h.projects, cwd, a, [user(a, cwd, 'q'), assistantText(a, cwd, 'answer', { stop: 'end_turn' })]);
  writeTranscript(h.projects, cwd, b, [user(b, cwd, 'q'), assistantText(b, cwd, 'answer')]);
  await c.start();
  assert.equal(c.getSession(a)!.status, 'completed');
  assert.equal(c.getSession(a)!.statusConfidence, 'low');
  await c.ingestHook(hook(b, 'SessionEnd', { reason: 'prompt_input_exit' }));
  assert.equal(c.getSession(b)!.status, 'completed');
  assert.equal(c.getSession(b)!.statusConfidence, 'high');
  c.stop(); db.close(); h.cleanup();
});

test('S8: crashed session — hook-reported process gone mid-turn => failed; API error => failed', async () => {
  const { h, db, c } = setup();
  const cwd = '/p/crash';
  const a = uuid();
  const b = uuid();
  writeTranscript(h.projects, cwd, a, [user(a, cwd, 'q'), toolUse(a, cwd, 'Bash', { command: 'npm test' })]);
  writeTranscript(h.projects, cwd, b, [user(b, cwd, 'q'), { ...assistantText(b, cwd, 'API Error: 529 overloaded'), isApiErrorMessage: true }]);
  await c.start();
  // Simulate: hooks had reported a pid that no longer exists (99999999 never exists).
  db.raw.prepare(`INSERT INTO hook_state(session_id,last_type,last_ts,pid,ended) VALUES (?,?,?,?,0)`).run(a, 'tool_call', Date.now() - 60_000, 99_999_999);
  const c2 = new Collector(db, { root: h.projects });
  await c2.start();
  assert.equal(c2.getSession(a)!.status, 'failed');
  assert.equal(c2.getSession(b)!.status, 'failed');
  c.stop(); c2.stop(); db.close(); h.cleanup();
});

test('S9: waiting for permission (live session) and clears once the transcript moves on', async () => {
  const { computeStatus } = await import('../packages/collector/src/status.ts');
  const now = Date.now();
  const live = { alive: true, pid: 42, via: 'hook' as const, registryStatus: null, registryUpdatedAt: null, processOrigin: null, processOriginDetail: null, inferredPid: null };
  const base = { now, hook: { lastType: 'permission_request', lastTs: now - 1000, notificationType: null, pid: 42, ended: false, endReason: null, originHint: null }, live, managed: null, pendingPermission: false, lastEntryKind: 'assistant:tool_use' };
  assert.equal(computeStatus({ ...base, lastActivityAt: now - 2000 }).status, 'waiting_permission');
  assert.equal(computeStatus({ ...base, lastActivityAt: now - 500 }).status, 'working');
  const viaNotification = { ...base.hook, lastType: 'notification', notificationType: 'permission_prompt' };
  assert.equal(computeStatus({ ...base, hook: viaNotification, lastActivityAt: now - 2000 }).status, 'waiting_permission');
  // A recently modified transcript alone never means "active".
  const none = { ...live, alive: false, pid: null, via: null };
  assert.equal(computeStatus({ now, lastActivityAt: now - 10_000, lastEntryKind: 'assistant:tool_use', hook: null, live: none, managed: null, pendingPermission: false }).status, 'unknown');
});

test('S10: collector restart keeps cursors, adds no duplicate events, replays spooled hooks', async () => {
  const { h, db, c } = setup();
  const cwd = '/p/restart';
  const id = uuid();
  const file = writeTranscript(h.projects, cwd, id, [user(id, cwd, 'one'), assistantText(id, cwd, 'two')]);
  await c.start();
  const before = countEvents(db, id);
  assert.ok(before >= 2);
  c.stop();
  append(file, [user(id, cwd, 'three')]); // written while the collector was down
  const spool = path.join(h.data, 'spool.jsonl');
  fs.mkdirSync(h.data, { recursive: true });
  fs.writeFileSync(spool, JSON.stringify(hook(id, 'Stop')) + '\n');
  const c2 = new Collector(db, { root: h.projects });
  await c2.start();
  assert.equal(countEvents(db, id), before + 1, 'only the new line is added');
  assert.equal(await c2.drainSpool(spool), 1);
  assert.equal(fs.existsSync(spool), false);
  assert.equal(countEvents(db, id), before + 2, 'spooled Stop hook ingested once');
  c2.stop(); db.close(); h.cleanup();
});

test('S11: a newly created session appears automatically (watcher)', async () => {
  const { h, db, c } = setup();
  await c.start({ watch: true });
  const seen: string[] = [];
  c.on('session', (s) => seen.push(s.id));
  const id = uuid();
  const cwd = '/p/new';
  const t0 = Date.now();
  writeTranscript(h.projects, cwd, id, [user(id, cwd, 'brand new')]);
  await waitFor(() => seen.includes(id), 12_000);
  const ms = Date.now() - t0;
  assert.ok(c.getSession(id));
  console.log(`    new session surfaced in ${ms} ms`);
  c.stop(); db.close(); h.cleanup();
});

test('S12: duplicate hook events are stored once', async () => {
  const { h, db, c } = setup();
  const id = uuid();
  await c.start();
  const evt = hook(id, 'Notification', { message: 'Claude needs your permission', notification_type: 'permission_prompt' });
  await c.ingestHook(evt);
  await c.ingestHook(evt); // spool replay of the same event
  await c.ingestHook({ ...evt, event_id: uuid() }); // same hook registered twice (different forwarder run)
  assert.equal(countEvents(db, id), 1);
  c.stop(); db.close(); h.cleanup();
});

test('S13: corrupted lines skipped, partial trailing line waits, rotation re-reads', async () => {
  const { h, db, c } = setup();
  const cwd = '/p/corrupt';
  const id = uuid();
  const file = writeTranscript(h.projects, cwd, id, [user(id, cwd, 'good one'), '{"type":"user", broken json', 'not json at all']);
  const partial = JSON.stringify(assistantText(id, cwd, 'complete later'));
  append(file, [partial.slice(0, 40)], false); // half-written line, no newline
  await c.start();
  assert.equal(c.getSession(id)!.userMessages, 1);
  assert.equal(c.stats.corruptLines, 2);
  assert.equal(c.getSession(id)!.assistantMessages, 0, 'partial line not consumed');
  append(file, [partial.slice(40)]);
  c.ingestPath(file);
  c.flush();
  assert.equal(c.getSession(id)!.assistantMessages, 1, 'completed line consumed exactly once');
  // Rotation: file replaced with shorter content
  fs.writeFileSync(file, JSON.stringify(user(id, cwd, 'after rotation')) + '\n');
  c.ingestPath(file);
  c.flush();
  assert.equal(c.getSession(id)!.userMessages, 1);
  assert.match(c.getSession(id)!.lastActivitySummary ?? '', /after rotation/);
  c.stop(); db.close(); h.cleanup();
});

test('privacy + accounting: thinking never stored; usage counted once per message id; subagents roll up', async () => {
  const { h, db, c } = setup();
  const cwd = '/p/tokens';
  const id = uuid();
  const mid = 'msg_same';
  const a1 = assistantText(id, cwd, 'part one', { id: mid, out: 50, stop: 'tool_use' });
  const a2 = assistantText(id, cwd, 'part two', { id: mid, out: 120 }); // same message, final usage
  const tid = 'toolu_1';
  writeTranscript(h.projects, cwd, id, [user(id, cwd, 'go'), a1, a2, toolUse(id, cwd, 'Edit', { file_path: '/p/tokens/a.ts' }, tid), toolResult(id, cwd, tid, 'ok')]);
  const sub = uuid();
  writeTranscript(h.projects, cwd, sub, [assistantText(id, cwd, 'subagent work', { out: 30 })], { subagentOf: id });
  await c.start();
  const s = c.getSession(id)!;
  assert.equal(s.tokens.output, 120 + 5 + 30, 'max usage of msg_same + tool msg + subagent');
  assert.equal(s.subagentCount, 1);
  assert.ok(s.estimatedCostUsd! > 0);
  const all = db.raw.prepare('SELECT summary, detail FROM events').all() as Array<{ summary: string; detail: string | null }>;
  assert.ok(!all.some((r) => `${r.summary}${r.detail}`.includes('SECRET-REASONING')), 'thinking never stored');
  assert.ok(all.some((r) => r.summary.startsWith('Edit /p/tokens/a.ts')), 'file change event recorded');
  c.stop(); db.close(); h.cleanup();
});
