// Install Claude Session Orchestrator hooks into ~/.claude/settings.json.
//
//   npm run hooks:install                       preview only (no changes)
//   npm run hooks:install -- --yes              apply
//   npm run hooks:install -- --yes --with-permission   also route permission prompts to the dashboard
//
// Guarantees: backup before write, other hooks untouched, idempotent, atomic write,
// aborts on invalid JSON. Undo with: npm run hooks:uninstall -- --yes
import fs from 'node:fs';
import path from 'node:path';
import { describeDiff, mergeOurs, readSettings, settingsPath, writeSettingsAtomic, OBSERVED_EVENTS } from '../packages/collector/src/hooks/settings-merge.ts';
import { DEFAULT_SETTINGS, ensureDataDir, hookTarget, loadOrCreateToken, stableNodePath, writeHookRuntime } from '../packages/collector/src/config.ts';
import { DEFAULT_PORT, dataDir } from '../packages/shared/src/paths.ts';

const args = process.argv.slice(2);
const apply = args.includes('--yes');
const withPermission = args.includes('--with-permission');
const file = args.includes('--settings') ? args[args.indexOf('--settings') + 1] : settingsPath();

let current;
try {
  current = readSettings(file);
} catch (e: any) {
  console.error(`✗ ${file} is not valid JSON (${e.message}). Nothing was changed.`);
  process.exit(1);
}
const next = mergeOurs(current.json, { nodePath: stableNodePath(), hookPath: hookTarget(), withPermission });
const changes = describeDiff(current.json, next);

console.log(`Settings file: ${file}${current.exists ? '' : ' (will be created)'}`);
console.log(`Hook script:   ${hookTarget()}`);
console.log(`Node:          ${stableNodePath()}\n`);
console.log('What this adds:');
console.log(`  • One background (async) hook on: ${OBSERVED_EVENTS.map((e) => e.event).join(', ')}`);
console.log('    It sends session id, event name, tool name/input summary and which app launched it to 127.0.0.1 only.');
console.log('    It never blocks Claude; if the dashboard is down, events are queued in ~/.claude-orchestrator/spool.jsonl.');
if (withPermission) console.log('  • A PermissionRequest hook so permission prompts can be answered from the dashboard (Settings → Remote approval).');
console.log('  • Your existing hooks and every other setting stay exactly as they are.\n');

if (!changes.length) {
  console.log('✓ Already installed. Nothing to change.');
  process.exit(0);
}
console.log('Changes:');
for (const l of changes) console.log(l);
if (changes.some((l) => l.includes('unexpected'))) {
  console.error('\n✗ Refusing: a non-hook setting would change.');
  process.exit(1);
}
if (!apply) {
  console.log('\nPreview only. Run again with --yes to apply.');
  process.exit(0);
}

ensureDataDir();
writeHookRuntime(DEFAULT_PORT, loadOrCreateToken(), DEFAULT_SETTINGS);
let backup: string | null = null;
if (current.exists && current.raw !== null) {
  backup = path.join(dataDir(), 'backups', `settings.${new Date().toISOString().replace(/[:.]/g, '-')}.json`);
  fs.writeFileSync(backup, current.raw, { mode: 0o600 });
}
fs.mkdirSync(path.dirname(file), { recursive: true });
writeSettingsAtomic(file, next);
console.log(`\n✓ Installed.${backup ? ` Backup: ${backup}` : ''}`);
console.log('  New and resumed Claude Code sessions pick up the hooks automatically. Already-open sessions may need a restart.');
