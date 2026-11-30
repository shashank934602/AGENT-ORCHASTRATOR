// Live process discovery for Claude Code.
//
// Sources, in order of trust:
//  1. Claude Code's own session registry (~/.claude/sessions/<pid>.json).
//     UNDOCUMENTED internal state: read-only, never required. Each entry is
//     only trusted when its pid is alive AND the process start time matches
//     `procStart` (prevents pid-reuse mistakes). *.key files are never read.
//  2. `ps` + `lsof` (cwd) for every running `claude` executable.
//
// Nothing in here ever signals or kills a process.
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import fs from 'node:fs';
import path from 'node:path';
import type { Origin } from '../../../shared/src/types.ts';
import { sessionRegistryDir } from '../../../shared/src/paths.ts';

const run = promisify(execFile);

export interface ClaudeProcess {
  pid: number;
  ppid: number;
  startUtc: string; // normalized `ps lstart` in UTC
  exe: string;
  command: string;
  cwd: string | null;
  origin: Origin;
  originDetail: string;
}

export interface RegistryEntry {
  pid: number;
  sessionId: string;
  cwd: string | null;
  procStart: string | null;
  status: string | null; // 'busy' | 'idle' | ...
  statusUpdatedAt: number | null;
  entrypoint: string | null;
  kind: string | null;
  name: string | null;
  verified: boolean; // pid alive and start time matches
}

export interface LiveSnapshot {
  takenAt: number;
  processes: ClaudeProcess[];
  registry: RegistryEntry[];
  bySession: Map<string, { pid: number; registry: RegistryEntry; process: ClaudeProcess | null }>;
}

const norm = (s: string) => s.replace(/\s+/g, ' ').trim();

interface PsRow {
  pid: number;
  ppid: number;
  startUtc: string;
  command: string;
  exe: string;
}

async function psTable(): Promise<Map<number, PsRow>> {
  const env = { ...process.env, TZ: 'UTC', LC_ALL: 'C' };
  const [a, b] = await Promise.all([
    run('ps', ['-axww', '-o', 'pid=,ppid=,lstart=,command='], { env, maxBuffer: 16 << 20 }),
    run('ps', ['-axww', '-o', 'pid=,comm='], { env, maxBuffer: 16 << 20 }),
  ]);
  const exe = new Map<number, string>();
  for (const line of b.stdout.split('\n')) {
    const m = line.match(/^\s*(\d+)\s+(.*)$/);
    if (m) exe.set(Number(m[1]), m[2].trim());
  }
  const rows = new Map<number, PsRow>();
  for (const line of a.stdout.split('\n')) {
    const m = line.match(/^\s*(\d+)\s+(\d+)\s+(\w{3}\s+\w{3}\s+\d+\s+[\d:]+\s+\d{4})\s+(.*)$/);
    if (!m) continue;
    const pid = Number(m[1]);
    rows.set(pid, { pid, ppid: Number(m[2]), startUtc: norm(m[3]), command: m[4], exe: exe.get(pid) ?? '' });
  }
  return rows;
}

export function isClaudeExe(exe: string, command: string): boolean {
  const base = path.basename(exe);
  if (base === 'claude') return true;
  if ((base === 'node' || base === 'bun') && /@anthropic-ai\/claude-code\/cli\.(m?js)/.test(command)) return true;
  return false;
}

const APP_PATTERNS: Array<[RegExp, Origin, string]> = [
  [/\/\.cursor\/extensions\//, 'cursor', 'Cursor extension'],
  [/\/Cursor\.app\//, 'cursor', 'Cursor'],
  [/\/\.vscode(-insiders)?\/extensions\//, 'vscode', 'VS Code extension'],
  [/\/Visual Studio Code.*\.app\//, 'vscode', 'VS Code'],
  [/\/Library\/Application Support\/Claude\//, 'desktop', 'Claude Desktop'],
  [/\/Claude\.app\//, 'desktop', 'Claude Desktop'],
];

const TERMINAL_APPS: Array<[RegExp, string]> = [
  [/\/Terminal\.app\//, 'Terminal'],
  [/\/iTerm2?\.app\//i, 'iTerm2'],
  [/\/Warp\.app\//, 'Warp'],
  [/\/Ghostty\.app\//i, 'Ghostty'],
  [/\/WezTerm\.app\//i, 'WezTerm'],
  [/\/kitty\.app\//i, 'kitty'],
  [/\/Alacritty\.app\//i, 'Alacritty'],
  [/\/Cursor\.app\//, 'Cursor integrated terminal'],
  [/\/Visual Studio Code.*\.app\//, 'VS Code integrated terminal'],
  [/\btmux\b/, 'tmux'],
];

export function classifyProcess(row: PsRow, table: Map<number, PsRow>): { origin: Origin; detail: string } {
  for (const [re, origin, detail] of APP_PATTERNS) {
    if (re.test(row.exe) || re.test(row.command)) return { origin, detail };
  }
  // Walk ancestors to find the hosting terminal application.
  let cur = table.get(row.ppid);
  for (let i = 0; cur && i < 12; i++) {
    if (cur.pid === row.pid) break;
    for (const [re, name] of TERMINAL_APPS) {
      if (re.test(cur.exe) || re.test(cur.command)) return { origin: 'terminal', detail: name };
    }
    if (process.env.CSO_SELF_PID && cur.pid === Number(process.env.CSO_SELF_PID)) {
      return { origin: 'orchestrator', detail: 'Launched by orchestrator' };
    }
    cur = table.get(cur.ppid);
  }
  if (/--output-format(=|\s+)stream-json/.test(row.command)) return { origin: 'sdk', detail: 'Headless / SDK' };
  return { origin: 'terminal', detail: 'Terminal (host app unknown)' };
}

async function cwds(pids: number[]): Promise<Map<number, string>> {
  const out = new Map<number, string>();
  if (!pids.length) return out;
  try {
    const { stdout } = await run('lsof', ['-a', '-d', 'cwd', '-Fpn', '-p', pids.join(',')], { maxBuffer: 4 << 20 });
    let cur = 0;
    for (const line of stdout.split('\n')) {
      if (line.startsWith('p')) cur = Number(line.slice(1));
      else if (line.startsWith('n') && cur) out.set(cur, line.slice(1));
    }
  } catch (e: any) {
    // lsof exits 1 when some pids vanished; partial stdout is still usable.
    if (typeof e?.stdout === 'string') {
      let cur = 0;
      for (const line of e.stdout.split('\n')) {
        if (line.startsWith('p')) cur = Number(line.slice(1));
        else if (line.startsWith('n') && cur) out.set(cur, line.slice(1));
      }
    }
  }
  return out;
}

export function readRegistry(dir = sessionRegistryDir()): Omit<RegistryEntry, 'verified'>[] {
  const out: Omit<RegistryEntry, 'verified'>[] = [];
  let names: string[] = [];
  try {
    names = fs.readdirSync(dir);
  } catch {
    return out;
  }
  for (const n of names) {
    if (!/^\d+\.json$/.test(n)) continue; // never touch *.key (contains tokens)
    try {
      const o = JSON.parse(fs.readFileSync(path.join(dir, n), 'utf8'));
      if (typeof o?.sessionId !== 'string' || typeof o?.pid !== 'number') continue;
      out.push({
        pid: o.pid,
        sessionId: o.sessionId,
        cwd: typeof o.cwd === 'string' ? o.cwd : null,
        procStart: typeof o.procStart === 'string' ? norm(o.procStart) : null,
        status: typeof o.status === 'string' ? o.status : null,
        statusUpdatedAt: typeof o.statusUpdatedAt === 'number' ? o.statusUpdatedAt : null,
        entrypoint: typeof o.entrypoint === 'string' ? o.entrypoint : null,
        kind: typeof o.kind === 'string' ? o.kind : null,
        name: typeof o.name === 'string' ? o.name : null,
      });
    } catch {
      // partially written file; ignore this round
    }
  }
  return out;
}

export async function takeSnapshot(): Promise<LiveSnapshot> {
  const table = await psTable();
  const claudeRows = [...table.values()].filter((r) => isClaudeExe(r.exe, r.command));
  const cwdMap = await cwds(claudeRows.map((r) => r.pid));
  const processes: ClaudeProcess[] = claudeRows.map((r) => {
    const c = classifyProcess(r, table);
    return { ...r, cwd: cwdMap.get(r.pid) ?? null, origin: c.origin, originDetail: c.detail };
  });
  const byPid = new Map(processes.map((p) => [p.pid, p]));
  const registry: RegistryEntry[] = readRegistry().map((e) => {
    const row = table.get(e.pid);
    const verified = !!row && (!e.procStart || e.procStart === row.startUtc);
    return { ...e, verified };
  });
  const bySession = new Map<string, { pid: number; registry: RegistryEntry; process: ClaudeProcess | null }>();
  for (const e of registry) {
    if (!e.verified) continue;
    bySession.set(e.sessionId, { pid: e.pid, registry: e, process: byPid.get(e.pid) ?? null });
  }
  return { takenAt: Date.now(), processes, registry, bySession };
}

/** Is `pid` alive and (optionally) started at `startUtc`? Used to verify hook-reported pids. */
export async function pidAlive(pid: number, startUtc?: string | null): Promise<boolean> {
  try {
    const { stdout } = await run('ps', ['-o', 'lstart=', '-p', String(pid)], { env: { ...process.env, TZ: 'UTC', LC_ALL: 'C' } });
    const s = norm(stdout);
    if (!s) return false;
    return !startUtc || s === norm(startUtc);
  } catch {
    return false;
  }
}
