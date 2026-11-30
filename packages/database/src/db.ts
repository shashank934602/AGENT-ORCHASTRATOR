// SQLite via Node's built-in node:sqlite (no native build step) exposed to
// Drizzle through its official sqlite-proxy driver.
// Compatibility note: drizzle-orm 0.45 ships no node:sqlite driver, and
// better-sqlite3 requires a native build that is fragile on new Node majors.
import { DatabaseSync } from 'node:sqlite';
import fs from 'node:fs';
import path from 'node:path';
import { drizzle } from 'drizzle-orm/sqlite-proxy';
import * as schema from './schema.ts';
import { migrate } from './migrate.ts';

export type Db = ReturnType<typeof createDrizzle>;

function createDrizzle(raw: DatabaseSync) {
  return drizzle(
    async (sql, params, method) => {
      const stmt = raw.prepare(sql);
      if (method === 'run') {
        stmt.run(...(params as never[]));
        return { rows: [] };
      }
      stmt.setReturnArrays(true);
      if (method === 'get') {
        const row = stmt.get(...(params as never[]));
        return { rows: (row ?? undefined) as unknown as unknown[] };
      }
      return { rows: stmt.all(...(params as never[])) as unknown as unknown[] };
    },
    { schema },
  );
}

export interface Database {
  raw: DatabaseSync;
  orm: Db;
  close(): void;
}

export function openDatabase(file: string): Database {
  if (file !== ':memory:') {
    fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  }
  const raw = new DatabaseSync(file);
  raw.exec('PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL; PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 3000;');
  migrate(raw);
  if (file !== ':memory:') {
    try {
      fs.chmodSync(file, 0o600);
    } catch {}
  }
  return { raw, orm: createDrizzle(raw), close: () => raw.close() };
}

/** Run fn inside a transaction on the raw handle (synchronous, fast path). */
export function tx<T>(raw: DatabaseSync, fn: () => T): T {
  raw.exec('BEGIN');
  try {
    const r = fn();
    raw.exec('COMMIT');
    return r;
  } catch (e) {
    raw.exec('ROLLBACK');
    throw e;
  }
}
