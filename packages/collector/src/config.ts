// Local configuration, token and hook runtime files under ~/.claude-orchestrator.
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { dataDir, DEFAULT_PORT } from '../../shared/src/paths.ts';

export interface AppSettings {
  remoteApproval: boolean; // answer PermissionRequest for user sessions from the dashboard
  approvalTimeoutSec: number;
  defaultPermissionMode: 'default' | 'acceptEdits' | 'plan';
  claudeBin: string | null; // null = auto-detect
  newFolderRoots: string[]; // where "New folder" may create directories
}

export const DEFAULT_SETTINGS: AppSettings = {
  remoteApproval: false,
  approvalTimeoutSec: 120,
  defaultPermissionMode: 'default',
  claudeBin: null,
  newFolderRoots: [path.join(os.homedir(), 'Desktop')],
};

export function ensureDataDir(): string {
  const d = dataDir();
  fs.mkdirSync(d, { recursive: true, mode: 0o700 });
  for (const sub of ['bin', 'backups', 'launch', 'logs']) fs.mkdirSync(path.join(d, sub), { recursive: true, mode: 0o700 });
  return d;
}

export function loadOrCreateToken(): string {
  const f = path.join(ensureDataDir(), 'token');
  try {
    const t = fs.readFileSync(f, 'utf8').trim();
    if (/^[a-f0-9]{64}$/.test(t)) return t;
  } catch {}
  const t = crypto.randomBytes(32).toString('hex');
  fs.writeFileSync(f, t, { mode: 0o600 });
  return t;
}

export const HOOK_SOURCE = fileURLToPath(new URL('./hooks/hook-forwarder.mjs', import.meta.url));
export function hookTarget(): string {
  return path.join(dataDir(), 'bin', 'hook.mjs');
}

/** Copy the forwarder to its stable location and write the config it reads. Does NOT touch ~/.claude. */
export function writeHookRuntime(port: number, token: string, s: AppSettings): void {
  ensureDataDir();
  const target = hookTarget();
  const src = fs.readFileSync(HOOK_SOURCE);
  let same = false;
  try {
    same = fs.readFileSync(target).equals(src);
  } catch {}
  if (!same) {
    fs.writeFileSync(target + '.tmp', src, { mode: 0o700 });
    fs.renameSync(target + '.tmp', target);
  }
  const cfg = path.join(dataDir(), 'hook-config.json');
  fs.writeFileSync(cfg + '.tmp', JSON.stringify({ port, token, approvalTimeoutSec: s.approvalTimeoutSec }), { mode: 0o600 });
  fs.renameSync(cfg + '.tmp', cfg);
}

export function detectClaudeBin(preferred: string | null): string | null {
  const candidates = [
    preferred,
    path.join(os.homedir(), '.local', 'bin', 'claude'),
    '/opt/homebrew/bin/claude',
    '/usr/local/bin/claude',
    path.join(os.homedir(), '.claude', 'local', 'claude'),
  ].filter(Boolean) as string[];
  for (const c of candidates) {
    try {
      fs.accessSync(c, fs.constants.X_OK);
      return c;
    } catch {}
  }
  return null;
}

export { DEFAULT_PORT };

/** A node path that survives `brew upgrade` (versioned Cellar paths do not). */
export function stableNodePath(): string {
  for (const c of [process.env.CSO_NODE, '/opt/homebrew/bin/node', '/usr/local/bin/node']) {
    if (!c) continue;
    try {
      if (fs.realpathSync(c) === fs.realpathSync(process.execPath)) return c;
    } catch {}
  }
  return process.execPath;
}
