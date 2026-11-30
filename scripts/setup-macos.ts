// Run the collector + dashboard in the background at login with launchd.
//   npm run setup:macos             preview the LaunchAgent
//   npm run setup:macos -- --yes    install and start it
//   npm run setup:macos -- --remove stop and remove it
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { dataDir } from '../packages/shared/src/paths.ts';
import { stableNodePath } from '../packages/collector/src/config.ts';

const LABEL = 'com.local.claude-session-orchestrator';
const plistPath = path.join(os.homedir(), 'Library', 'LaunchAgents', `${LABEL}.plist`);
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const entry = path.join(root, 'packages', 'collector', 'src', 'main.ts');
const logs = path.join(dataDir(), 'logs');
const uid = process.getuid!();
const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

const plist = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key><string>${LABEL}</string>
  <key>ProgramArguments</key>
  <array><string>${esc(stableNodePath())}</string><string>${esc(entry)}</string></array>
  <key>WorkingDirectory</key><string>${esc(root)}</string>
  <key>EnvironmentVariables</key>
  <dict><key>PATH</key><string>${esc([path.dirname(process.execPath), path.join(os.homedir(), '.local/bin'), '/opt/homebrew/bin', '/usr/local/bin', '/usr/bin', '/bin', '/usr/sbin', '/sbin'].join(':'))}</string></dict>
  <key>RunAtLoad</key><true/>
  <key>KeepAlive</key><dict><key>SuccessfulExit</key><false/></dict>
  <key>ThrottleInterval</key><integer>10</integer>
  <key>StandardOutPath</key><string>${esc(path.join(logs, 'collector.log'))}</string>
  <key>StandardErrorPath</key><string>${esc(path.join(logs, 'collector.err.log'))}</string>
</dict>
</plist>
`;

const args = process.argv.slice(2);
if (args.includes('--remove')) {
  try { execFileSync('launchctl', ['bootout', `gui/${uid}/${LABEL}`], { stdio: 'ignore' }); } catch {}
  fs.rmSync(plistPath, { force: true });
  console.log('✓ Background service removed.');
  process.exit(0);
}
console.log(`LaunchAgent: ${plistPath}\n\n${plist}`);
if (!args.includes('--yes')) {
  console.log('Preview only. Run with --yes to install and start (runs at login, restarts if it crashes).');
  process.exit(0);
}
fs.mkdirSync(path.dirname(plistPath), { recursive: true });
fs.mkdirSync(logs, { recursive: true, mode: 0o700 });
fs.writeFileSync(plistPath, plist);
try { execFileSync('launchctl', ['bootout', `gui/${uid}/${LABEL}`], { stdio: 'ignore' }); } catch {}
execFileSync('launchctl', ['bootstrap', `gui/${uid}`, plistPath]);
console.log('✓ Installed. Dashboard: http://127.0.0.1:4317  ·  Logs: ' + logs);
