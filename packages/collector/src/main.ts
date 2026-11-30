// Entry point: collector + orchestrator + API/WebSocket server + dashboard.
import path from 'node:path';
import { openDatabase } from '../../database/src/db.ts';
import { dataDir, DEFAULT_PORT, HOST } from '../../shared/src/paths.ts';
import { Collector } from './collector.ts';
import { SessionManager } from '../../orchestrator/src/session-manager/manager.ts';
import { buildServer } from './server.ts';
import { ensureDataDir, loadOrCreateToken } from './config.ts';

process.env.CSO_SELF_PID = String(process.pid);
ensureDataDir();
const port = DEFAULT_PORT;
const token = loadOrCreateToken();
const db = openDatabase(path.join(dataDir(), 'orchestrator.db'));
const collector = new Collector(db);
const manager = new SessionManager(db.raw);
collector.managedProvider = (id) => manager.info(id);
collector.pendingPermissionFor = (id) => manager.hasPending(id);
collector.on('warn', (m) => console.warn('[collector]', m));

const t0 = Date.now();
console.log('Scanning ~/.claude/projects …');
await collector.start({ watch: true });
const spooled = await collector.drainSpool(path.join(dataDir(), 'spool.jsonl'));
console.log(`Indexed ${collector.listSessions().length} sessions in ${Date.now() - t0} ms${spooled ? `, replayed ${spooled} queued hook events` : ''}.`);

const app = await buildServer({ collector, manager, token, port });
await app.listen({ host: HOST, port });
console.log(`Dashboard: http://${HOST}:${port}`);

// Drain events hook.mjs queued while we were starting.
setInterval(() => void collector.drainSpool(path.join(dataDir(), 'spool.jsonl')), 15_000).unref();

const shutdown = async (sig: string) => {
  console.log(`\n${sig}: stopping managed sessions and shutting down…`);
  await manager.stopAll().catch(() => {});
  collector.stop();
  await app.close().catch(() => {});
  db.close();
  process.exit(0);
};
process.on('SIGINT', () => void shutdown('SIGINT'));
process.on('SIGTERM', () => void shutdown('SIGTERM'));
