'use client';
import { ChevronRight } from 'lucide-react';
import { useMemo, useState } from 'react';
import { useLive } from '@/lib/live';
import { ago, cn, STATUS_META } from '@/lib/format';
import type { SessionRecord } from '@/lib/api';
import { PageHeader } from '@/components/shell';
import { SessionTable } from '@/components/session-table';
import { NewSessionButton } from '@/components/new-session';

export default function ProjectsPage() {
  const { sessions, now } = useLive();
  const groups = useMemo(() => {
    const m = new Map<string, SessionRecord[]>();
    for (const s of sessions) {
      const k = s.isScratch ? '__scratch' : s.projectPath || s.projectKey;
      m.set(k, [...(m.get(k) ?? []), s]);
    }
    return [...m.entries()]
      .map(([k, list]) => ({ key: k, name: k === '__scratch' ? 'Claude Desktop scratch' : list[0].projectName, path: k === '__scratch' ? 'Desktop scratch workspaces' : k, list, live: list.filter((s) => STATUS_META[s.status].live).length, last: list[0].lastActivityAt }))
      .sort((a, b) => b.live - a.live || (b.last ?? 0) - (a.last ?? 0));
  }, [sessions]);
  const [open, setOpen] = useState<Set<string>>(new Set());
  const toggle = (k: string) => setOpen((p) => { const n = new Set(p); n.has(k) ? n.delete(k) : n.add(k); return n; });
  return (
    <main className="pb-12">
      <PageHeader title="Projects" sub={`${groups.length} folders · sessions grouped by the folder they run in`} />
      <div className="divide-y divide-line border-b border-line">
        {groups.map((g) => {
          const isOpen = open.has(g.key) || (g.live > 0 && !open.has(`!${g.key}`));
          return (
            <section key={g.key}>
              <button
                className="flex w-full items-center gap-3 px-4 py-3 text-left hover:bg-raised/50 md:px-8"
                onClick={() => (isOpen ? setOpen((p) => { const n = new Set(p); n.delete(g.key); n.add(`!${g.key}`); return n; }) : setOpen((p) => { const n = new Set(p); n.add(g.key); n.delete(`!${g.key}`); return n; }))}
                aria-expanded={isOpen}
              >
                <ChevronRight className={cn('size-4 text-muted transition-transform', isOpen && 'rotate-90')} />
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-[14px] font-medium">{g.name}</span>
                  <span className="block truncate font-mono text-[11px] text-faint">{g.path}</span>
                </span>
                <span className="flex items-center gap-4 text-[12px] text-muted">
                  {g.live > 0 && <span className="text-st-working">{g.live} live</span>}
                  <span>{g.list.length} {g.list.length === 1 ? 'session' : 'sessions'}</span>
                  <span className="hidden font-mono tabular sm:inline">{ago(g.last, now)}</span>
                </span>
              </button>
              {isOpen && (
                <div className="border-t border-line/60 bg-panel/40">
                  {g.key !== '__scratch' && <div className="flex justify-end px-4 pt-2 md:px-8"><NewSessionButton compact defaultCwd={g.path} /></div>}
                  <SessionTable sessions={g.list} showProject={false} />
                </div>
              )}
            </section>
          );
        })}
      </div>
    </main>
  );
}
