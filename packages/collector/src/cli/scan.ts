// Milestone 1: standalone discovery scanner.
//   npm run scan                 table of all sessions grouped by project
//   npm run scan -- --json       normalized session records as JSON
//   npm run scan -- --active     only sessions with a live process
//   npm run scan -- --db <file>  persist to a SQLite file (incremental on rerun)
import { openDatabase } from '../../../database/src/db.ts';
import { Collector } from '../collector.ts';
import { ACTIVE_STATUSES, type SessionRecord } from '../../../shared/src/types.ts';

const args = process.argv.slice(2);
const json = args.includes('--json');
const onlyActive = args.includes('--active');
const dbIdx = args.indexOf('--db');
const dbFile = dbIdx >= 0 ? args[dbIdx + 1] : ':memory:';

const t0 = performance.now();
const db = openDatabase(dbFile);
const c = new Collector(db, { emitEvents: dbFile !== ':memory:' });
await c.start({ watch: false });
const ms = Math.round(performance.now() - t0);

let sessions = c.listSessions();
if (onlyActive) sessions = sessions.filter((s) => ACTIVE_STATUSES.includes(s.status));

if (json) {
  process.stdout.write(JSON.stringify({ scannedInMs: ms, count: sessions.length, sessions }, null, 2) + '\n');
} else {
  const groups = new Map<string, SessionRecord[]>();
  for (const s of sessions) {
    const k = s.projectPath || s.projectKey;
    if (!groups.has(k)) groups.set(k, []);
    groups.get(k)!.push(s);
  }
  const ago = (t: number | null) => {
    if (!t) return '-';
    const m = Math.round((Date.now() - t) / 60000);
    return m < 60 ? `${m}m ago` : m < 1440 ? `${Math.round(m / 60)}h ago` : `${Math.round(m / 1440)}d ago`;
  };
  const active = sessions.filter((s) => ACTIVE_STATUSES.includes(s.status)).length;
  console.log(`\n${sessions.length} sessions · ${active} active · ${groups.size} projects · scanned in ${ms} ms\n`);
  for (const [proj, list] of [...groups.entries()].sort((a, b) => (b[1][0].lastActivityAt ?? 0) - (a[1][0].lastActivityAt ?? 0))) {
    console.log(`▸ ${list[0].projectName}  (${proj})`);
    for (const s of list) {
      const title = (s.title ?? '').slice(0, 44).padEnd(44);
      const status = `${s.status}${s.statusConfidence !== 'high' ? `(${s.statusConfidence})` : ''}`.padEnd(26);
      const sub = s.subagentCount ? ` +${s.subagentCount} subagents` : '';
      console.log(
        `   ${s.id.slice(0, 8)}  ${status} ${s.origin.padEnd(8)} ${title} ${ago(s.lastActivityAt).padStart(8)}  ${s.pid ? 'pid ' + s.pid : ''}${sub}`,
      );
    }
  }
  console.log(`\ncorrupt/partial lines skipped: ${c.stats.corruptLines}`);
}
c.stop();
db.close();
