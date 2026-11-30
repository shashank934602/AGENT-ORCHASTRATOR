// Finds Claude Code transcripts under ~/.claude/projects.
// Layout (verified on Claude Code 2.1.332):
//   <projects>/<encoded-cwd>/<sessionId>.jsonl                     main transcript
//   <projects>/<encoded-cwd>/<sessionId>/subagents/agent-*.jsonl   subagent transcripts
import fs from 'node:fs';
import path from 'node:path';
import { projectsDir, isInside } from '../../../shared/src/paths.ts';

export interface TranscriptFile {
  path: string;
  sessionId: string; // parent session id for subagent files
  projectKey: string;
  isSubagent: boolean;
  size: number;
  mtimeMs: number;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function safeStat(p: string): fs.Stats | null {
  try {
    return fs.lstatSync(p);
  } catch {
    return null;
  }
}

export function listTranscripts(root = projectsDir()): TranscriptFile[] {
  const out: TranscriptFile[] = [];
  let realRoot: string;
  try {
    realRoot = fs.realpathSync(root);
  } catch {
    return out;
  }
  let projects: fs.Dirent[] = [];
  try {
    projects = fs.readdirSync(realRoot, { withFileTypes: true });
  } catch {
    return out;
  }
  for (const proj of projects) {
    if (!proj.isDirectory()) continue; // symlinks are skipped deliberately
    const pdir = path.join(realRoot, proj.name);
    let entries: fs.Dirent[] = [];
    try {
      entries = fs.readdirSync(pdir, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const e of entries) {
      if (e.isFile() && e.name.endsWith('.jsonl')) {
        const sid = e.name.slice(0, -6);
        if (!UUID.test(sid)) continue;
        const p = path.join(pdir, e.name);
        const st = safeStat(p);
        if (!st) continue;
        out.push({ path: p, sessionId: sid, projectKey: proj.name, isSubagent: false, size: st.size, mtimeMs: st.mtimeMs });
      } else if (e.isDirectory() && UUID.test(e.name)) {
        const sdir = path.join(pdir, e.name, 'subagents');
        let subs: fs.Dirent[] = [];
        try {
          subs = fs.readdirSync(sdir, { withFileTypes: true });
        } catch {
          continue;
        }
        for (const s of subs) {
          if (!s.isFile() || !s.name.endsWith('.jsonl')) continue;
          const p = path.join(sdir, s.name);
          const st = safeStat(p);
          if (!st) continue;
          out.push({ path: p, sessionId: e.name, projectKey: proj.name, isSubagent: true, size: st.size, mtimeMs: st.mtimeMs });
        }
      }
    }
  }
  return out;
}

/** Validate that a path is a transcript inside the projects dir (used before any file read from API input). */
export function isAllowedTranscriptPath(p: string, root = projectsDir()): boolean {
  try {
    const real = fs.realpathSync(p);
    const realRoot = fs.realpathSync(root);
    return real.endsWith('.jsonl') && isInside(realRoot, real);
  } catch {
    return false;
  }
}
