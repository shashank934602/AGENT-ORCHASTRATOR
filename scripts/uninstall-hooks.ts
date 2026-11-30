// Remove every hook entry added by Claude Session Orchestrator (identified by --cso-hook).
//   npm run hooks:uninstall            preview
//   npm run hooks:uninstall -- --yes   apply (backs up first)
import fs from 'node:fs';
import path from 'node:path';
import { describeDiff, readSettings, settingsPath, stripOurs, writeSettingsAtomic } from '../packages/collector/src/hooks/settings-merge.ts';
import { ensureDataDir } from '../packages/collector/src/config.ts';
import { dataDir } from '../packages/shared/src/paths.ts';

const args = process.argv.slice(2);
const apply = args.includes('--yes');
const file = args.includes('--settings') ? args[args.indexOf('--settings') + 1] : settingsPath();
let current;
try {
  current = readSettings(file);
} catch (e: any) {
  console.error(`✗ ${file} is not valid JSON (${e.message}). Nothing was changed.`);
  process.exit(1);
}
const { next, removed } = stripOurs(current.json);
if (!removed) {
  console.log('✓ No orchestrator hooks found. Nothing to remove.');
  process.exit(0);
}
console.log(`Removing ${removed} hook entr${removed === 1 ? 'y' : 'ies'} from ${file}:`);
for (const l of describeDiff(current.json, next)) console.log(l);
if (!apply) {
  console.log('\nPreview only. Run again with --yes to apply.');
  process.exit(0);
}
ensureDataDir();
const backup = path.join(dataDir(), 'backups', `settings.${new Date().toISOString().replace(/[:.]/g, '-')}.json`);
fs.writeFileSync(backup, current.raw ?? '{}', { mode: 0o600 });
writeSettingsAtomic(file, next);
console.log(`\n✓ Removed. Backup: ${backup}`);
