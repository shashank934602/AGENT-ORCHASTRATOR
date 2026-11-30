import type { DatabaseSync } from 'node:sqlite';

const MIGRATIONS: string[] = [
  `
  CREATE TABLE IF NOT EXISTS sessions (
    id TEXT PRIMARY KEY,
    project_path TEXT NOT NULL,
    status TEXT NOT NULL,
    origin TEXT NOT NULL,
    last_activity_at INTEGER,
    data TEXT NOT NULL,
    updated_at INTEGER NOT NULL
  );
  CREATE INDEX IF NOT EXISTS sessions_project_idx ON sessions(project_path);
  CREATE INDEX IF NOT EXISTS sessions_activity_idx ON sessions(last_activity_at);

  CREATE TABLE IF NOT EXISTS transcript_cursors (
    path TEXT PRIMARY KEY,
    session_id TEXT NOT NULL,
    ino INTEGER NOT NULL,
    head_hash TEXT NOT NULL,
    offset INTEGER NOT NULL,
    state TEXT NOT NULL,
    updated_at INTEGER NOT NULL
  );

  CREATE TABLE IF NOT EXISTS events (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    dedup_key TEXT NOT NULL,
    session_id TEXT NOT NULL,
    ts INTEGER NOT NULL,
    source TEXT NOT NULL,
    type TEXT NOT NULL,
    tool_name TEXT,
    tool_use_id TEXT,
    summary TEXT NOT NULL,
    detail TEXT
  );
  CREATE UNIQUE INDEX IF NOT EXISTS events_dedup_idx ON events(dedup_key);
  CREATE INDEX IF NOT EXISTS events_session_ts_idx ON events(session_id, ts);
  CREATE INDEX IF NOT EXISTS events_ts_idx ON events(ts);

  CREATE TABLE IF NOT EXISTS hook_state (
    session_id TEXT PRIMARY KEY,
    last_type TEXT NOT NULL,
    last_ts INTEGER NOT NULL,
    notification_type TEXT,
    pid INTEGER,
    pid_start TEXT,
    ended INTEGER NOT NULL DEFAULT 0,
    end_reason TEXT,
    origin_hint TEXT,
    permission_mode TEXT,
    model TEXT,
    cwd TEXT,
    transcript_path TEXT
  );

  CREATE TABLE IF NOT EXISTS permission_requests (
    id TEXT PRIMARY KEY,
    session_id TEXT NOT NULL,
    tool_name TEXT NOT NULL,
    summary TEXT NOT NULL,
    status TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    decided_at INTEGER
  );

  CREATE TABLE IF NOT EXISTS audit_log (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    ts INTEGER NOT NULL,
    action TEXT NOT NULL,
    session_id TEXT,
    details TEXT,
    result TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS managed_runs (
    id TEXT PRIMARY KEY,
    session_id TEXT NOT NULL,
    adapter TEXT NOT NULL,
    pid INTEGER,
    cwd TEXT NOT NULL,
    permission_mode TEXT NOT NULL,
    status TEXT NOT NULL,
    started_at INTEGER NOT NULL,
    ended_at INTEGER,
    exit_code INTEGER
  );

  CREATE TABLE IF NOT EXISTS settings (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL
  );
  `,
];

export function migrate(raw: DatabaseSync): void {
  raw.exec('CREATE TABLE IF NOT EXISTS _migrations (version INTEGER PRIMARY KEY, applied_at INTEGER NOT NULL)');
  const row = raw.prepare('SELECT MAX(version) AS v FROM _migrations').get() as { v: number | null };
  const current = row?.v ?? 0;
  for (let i = current; i < MIGRATIONS.length; i++) {
    raw.exec('BEGIN');
    try {
      raw.exec(MIGRATIONS[i]);
      raw.prepare('INSERT INTO _migrations(version, applied_at) VALUES (?, ?)').run(i + 1, Date.now());
      raw.exec('COMMIT');
    } catch (e) {
      raw.exec('ROLLBACK');
      throw e;
    }
  }
}
