// Drizzle schema. DDL lives in migrate.ts and must stay in sync with this file
// (we use node:sqlite through drizzle's sqlite-proxy driver; see db.ts).
import { sqliteTable, text, integer, index, uniqueIndex } from 'drizzle-orm/sqlite-core';

export const sessions = sqliteTable(
  'sessions',
  {
    id: text('id').primaryKey(),
    projectPath: text('project_path').notNull(),
    status: text('status').notNull(),
    origin: text('origin').notNull(),
    lastActivityAt: integer('last_activity_at'),
    data: text('data').notNull(), // full SessionRecord JSON
    updatedAt: integer('updated_at').notNull(),
  },
  (t) => [index('sessions_project_idx').on(t.projectPath), index('sessions_activity_idx').on(t.lastActivityAt)],
);

export const transcriptCursors = sqliteTable('transcript_cursors', {
  path: text('path').primaryKey(),
  sessionId: text('session_id').notNull(),
  ino: integer('ino').notNull(),
  headHash: text('head_hash').notNull(),
  offset: integer('offset').notNull(),
  state: text('state').notNull(), // parser accumulator JSON
  updatedAt: integer('updated_at').notNull(),
});

export const events = sqliteTable(
  'events',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    dedupKey: text('dedup_key').notNull(),
    sessionId: text('session_id').notNull(),
    ts: integer('ts').notNull(),
    source: text('source').notNull(),
    type: text('type').notNull(),
    toolName: text('tool_name'),
    toolUseId: text('tool_use_id'),
    summary: text('summary').notNull(),
    detail: text('detail'),
  },
  (t) => [
    uniqueIndex('events_dedup_idx').on(t.dedupKey),
    index('events_session_ts_idx').on(t.sessionId, t.ts),
    index('events_ts_idx').on(t.ts),
  ],
);

export const hookState = sqliteTable('hook_state', {
  sessionId: text('session_id').primaryKey(),
  lastType: text('last_type').notNull(),
  lastTs: integer('last_ts').notNull(),
  notificationType: text('notification_type'),
  pid: integer('pid'),
  pidStart: text('pid_start'),
  ended: integer('ended').notNull().default(0),
  endReason: text('end_reason'),
  originHint: text('origin_hint'),
  permissionMode: text('permission_mode'),
  model: text('model'),
  cwd: text('cwd'),
  transcriptPath: text('transcript_path'),
});

export const permissionRequests = sqliteTable('permission_requests', {
  id: text('id').primaryKey(),
  sessionId: text('session_id').notNull(),
  toolName: text('tool_name').notNull(),
  summary: text('summary').notNull(),
  status: text('status').notNull(),
  createdAt: integer('created_at').notNull(),
  decidedAt: integer('decided_at'),
});

export const auditLog = sqliteTable('audit_log', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  ts: integer('ts').notNull(),
  action: text('action').notNull(),
  sessionId: text('session_id'),
  details: text('details'),
  result: text('result').notNull(),
});

export const managedRuns = sqliteTable('managed_runs', {
  id: text('id').primaryKey(),
  sessionId: text('session_id').notNull(),
  adapter: text('adapter').notNull(),
  pid: integer('pid'),
  cwd: text('cwd').notNull(),
  permissionMode: text('permission_mode').notNull(),
  status: text('status').notNull(), // starting | running | exited | stopped | failed
  startedAt: integer('started_at').notNull(),
  endedAt: integer('ended_at'),
  exitCode: integer('exit_code'),
});

export const settings = sqliteTable('settings', {
  key: text('key').primaryKey(),
  value: text('value').notNull(),
});
