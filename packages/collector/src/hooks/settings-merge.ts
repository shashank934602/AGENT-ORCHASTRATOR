// Safe, idempotent merge of our hooks into ~/.claude/settings.json.
// Our entries are identified by the `--cso-hook` marker in the command string.
// Other hooks (yours or other tools') are never modified or reordered.
import fs from 'node:fs';
import path from 'node:path';
import { claudeHome } from '../../../shared/src/paths.ts';

export const MARKER = '--cso-hook';

/** Events we observe. `matcher: true` = event supports a tool matcher ("*" = all). */
export const OBSERVED_EVENTS: Array<{ event: string; matcher: boolean }> = [
  { event: 'SessionStart', matcher: false },
  { event: 'UserPromptSubmit', matcher: false },
  { event: 'PreToolUse', matcher: true },
  { event: 'PostToolUse', matcher: true },
  { event: 'PostToolUseFailure', matcher: true },
  { event: 'Notification', matcher: false },
  { event: 'Stop', matcher: false },
  { event: 'SubagentStop', matcher: false },
  { event: 'SessionEnd', matcher: false },
];

export function settingsPath(): string {
  return path.join(claudeHome(), 'settings.json');
}

export function ourCommand(nodePath: string, hookPath: string, mode: 'event' | 'permission'): string {
  return `"${nodePath}" "${hookPath}" ${mode} ${MARKER}`;
}

function isOurs(h: any): boolean {
  return typeof h?.command === 'string' && h.command.includes(MARKER);
}

/** Remove every hook entry we own; drop groups/events that become empty because of us. */
export function stripOurs(settings: any): { next: any; removed: number } {
  const next = structuredClone(settings ?? {});
  let removed = 0;
  if (!next.hooks || typeof next.hooks !== 'object') return { next, removed };
  for (const ev of Object.keys(next.hooks)) {
    const groups = next.hooks[ev];
    if (!Array.isArray(groups)) continue;
    const kept = [];
    for (const g of groups) {
      if (!g || !Array.isArray(g.hooks)) {
        kept.push(g);
        continue;
      }
      const before = g.hooks.length;
      const hooks = g.hooks.filter((h: any) => !isOurs(h));
      removed += before - hooks.length;
      if (hooks.length === 0 && before > 0) continue; // group existed only for us
      kept.push({ ...g, hooks });
    }
    if (kept.length) next.hooks[ev] = kept;
    else delete next.hooks[ev];
  }
  if (Object.keys(next.hooks).length === 0) delete next.hooks;
  return { next, removed };
}

export function mergeOurs(settings: any, opts: { nodePath: string; hookPath: string; withPermission: boolean }): any {
  const { next } = stripOurs(settings);
  next.hooks = next.hooks ?? {};
  for (const { event, matcher } of OBSERVED_EVENTS) {
    const group: any = { hooks: [{ type: 'command', command: ourCommand(opts.nodePath, opts.hookPath, 'event'), timeout: 5, async: true }] };
    if (matcher) group.matcher = '*';
    next.hooks[event] = [...(Array.isArray(next.hooks[event]) ? next.hooks[event] : []), group];
  }
  if (opts.withPermission) {
    const group = { matcher: '*', hooks: [{ type: 'command', command: ourCommand(opts.nodePath, opts.hookPath, 'permission'), timeout: 150 }] };
    next.hooks.PermissionRequest = [...(Array.isArray(next.hooks.PermissionRequest) ? next.hooks.PermissionRequest : []), group];
  }
  return next;
}

export function readSettings(file = settingsPath()): { exists: boolean; json: any; raw: string | null } {
  let raw: string | null = null;
  try {
    raw = fs.readFileSync(file, 'utf8');
  } catch {
    return { exists: false, json: {}, raw: null };
  }
  if (!raw.trim()) return { exists: true, json: {}, raw };
  return { exists: true, json: JSON.parse(raw), raw }; // throws on invalid JSON: caller must abort
}

/** Atomic write preserving the original file mode. */
export function writeSettingsAtomic(file: string, json: any): void {
  let mode = 0o644;
  try {
    mode = fs.statSync(file).mode & 0o777;
  } catch {}
  const tmp = `${file}.cso-tmp-${process.pid}`;
  fs.writeFileSync(tmp, JSON.stringify(json, null, 2) + '\n', { mode });
  JSON.parse(fs.readFileSync(tmp, 'utf8')); // verify before swapping in
  fs.renameSync(tmp, file);
}

export function hookStatus(file = settingsPath()): { installed: boolean; events: string[]; permission: boolean; error?: string } {
  try {
    const { json } = readSettings(file);
    const events: string[] = [];
    let permission = false;
    for (const [ev, groups] of Object.entries<any>(json.hooks ?? {})) {
      if (!Array.isArray(groups)) continue;
      const has = groups.some((g: any) => Array.isArray(g?.hooks) && g.hooks.some(isOurs));
      if (has) {
        if (ev === 'PermissionRequest') permission = true;
        else events.push(ev);
      }
    }
    return { installed: events.length > 0, events, permission };
  } catch (e: any) {
    return { installed: false, events: [], permission: false, error: e.message };
  }
}

/** Human-readable description of what install would change. */
export function describeDiff(before: any, after: any): string[] {
  const lines: string[] = [];
  const evs = new Set([...Object.keys(before?.hooks ?? {}), ...Object.keys(after?.hooks ?? {})]);
  for (const ev of [...evs].sort()) {
    const b = JSON.stringify(before?.hooks?.[ev] ?? null);
    const a = JSON.stringify(after?.hooks?.[ev] ?? null);
    if (b === a) continue;
    const nb = (before?.hooks?.[ev] ?? []).length;
    const na = (after?.hooks?.[ev] ?? []).length;
    lines.push(`  hooks.${ev}: ${nb} group(s) -> ${na} group(s)`);
  }
  const otherKeys = new Set([...Object.keys(before ?? {}), ...Object.keys(after ?? {})]);
  otherKeys.delete('hooks');
  for (const k of otherKeys) if (JSON.stringify(before?.[k]) !== JSON.stringify(after?.[k])) lines.push(`  ${k}: CHANGED (unexpected!)`);
  return lines;
}
