import os from 'node:os';
import path from 'node:path';

export function claudeHome(): string {
  return process.env.CSO_CLAUDE_HOME ?? path.join(os.homedir(), '.claude');
}

export function projectsDir(): string {
  return path.join(claudeHome(), 'projects');
}

/** Claude Code's own live-session registry (undocumented; read-only use). */
export function sessionRegistryDir(): string {
  return path.join(claudeHome(), 'sessions');
}

export function dataDir(): string {
  return process.env.CSO_DATA_DIR ?? path.join(os.homedir(), '.claude-orchestrator');
}

export const DEFAULT_PORT = Number(process.env.CSO_PORT ?? 4317);
export const HOST = '127.0.0.1';

/** Claude Code encodes a cwd as a directory name by replacing non-alphanumerics with '-'. */
export function encodeProjectDir(cwd: string): string {
  return cwd.replace(/[^a-zA-Z0-9]/g, '-');
}

export function isScratchPath(p: string): boolean {
  return /Application Support\/Claude\/scratch-workspaces\//.test(p) ||
    /Application-Support-Claude-scratch-workspaces/.test(p);
}

export function projectNameFor(cwd: string): string {
  if (isScratchPath(cwd)) return 'Claude Desktop scratch';
  const base = path.basename(cwd.replace(/\/+$/, '')).trim();
  return base || cwd;
}

/** True when `child` resolves inside `parent` (both should be real paths). */
export function isInside(parent: string, child: string): boolean {
  const rel = path.relative(parent, child);
  return rel !== '' && !rel.startsWith('..') && !path.isAbsolute(rel);
}
