'use client';
import Link from 'next/link';
import { useMemo } from 'react';
import type { EventRow, SessionRecord } from '@/lib/api';
import { ago, cn, compact, duration, sessionTitle, shortId } from '@/lib/format';
import { useLive } from '@/lib/live';
import { ActivityTape, OriginBadge, StatusBadge } from './session-bits';

export function useEventsBySession(): Map<string, EventRow[]> {
  const { recent } = useLive();
  return useMemo(() => {
    const m = new Map<string, EventRow[]>();
    for (const e of recent) {
      const arr = m.get(e.sessionId);
      if (arr) arr.push(e);
      else m.set(e.sessionId, [e]);
    }
    return m;
  }, [recent]);
}

export function SessionTable({ sessions, showProject = true, empty }: { sessions: SessionRecord[]; showProject?: boolean; empty?: string }) {
  const { now, flashed } = useLive();
  const byS = useEventsBySession();
  if (!sessions.length) return <p className="px-4 py-10 text-center text-[13px] text-muted">{empty ?? 'No sessions match.'}</p>;
  return (
    <div className="overflow-x-auto">
      <table className="w-full min-w-[920px] border-collapse text-left">
        <thead>
          <tr className="whitespace-nowrap border-b border-line text-[11px] uppercase tracking-[0.06em] text-faint">
            <th className="py-2 pl-4 pr-3 font-medium">Session</th>
            {showProject && <th className="px-3 font-medium">Project</th>}
            <th className="px-3 font-medium">Status</th>
            <th className="px-3 font-medium">Last 15 min</th>
            <th className="px-3 font-medium">App</th>
            <th className="px-3 font-medium">Model</th>
            <th className="px-3 text-right font-medium">Tokens out</th>
            <th className="px-3 text-right font-medium">Runtime</th>
            <th className="py-2 pl-3 pr-4 text-right font-medium">Last activity</th>
          </tr>
        </thead>
        <tbody>
          {sessions.map((s) => (
            <tr key={s.id} className={cn('group border-b border-line/60 transition-colors hover:bg-raised/50', flashed.has(s.id) && 'flash')}>
              <td className="max-w-[360px] py-2 pl-4 pr-3">
                <Link href={`/session/?id=${s.id}`} className="block min-w-0 outline-none">
                  <span className="block truncate text-[13px] font-medium text-ink group-hover:text-white">{sessionTitle(s)}</span>
                  <span className="mt-0.5 block truncate text-[12px] text-muted">
                    <span className="font-mono text-[11px] text-faint">{shortId(s.id)}</span>
                    {s.subagentCount > 0 && <span className="ml-2">+{s.subagentCount} subagents</span>}
                    {s.lastActivitySummary && <span className="ml-2">{s.lastActivitySummary}</span>}
                  </span>
                </Link>
              </td>
              {showProject && (
                <td className="max-w-[180px] truncate px-3 text-[13px] text-ink-2" title={s.projectPath}>
                  {s.projectName}
                </td>
              )}
              <td className="px-3">
                <StatusBadge s={s} withConfidence />
              </td>
              <td className="px-3">
                <ActivityTape events={byS.get(s.id) ?? []} now={now} width={120} />
              </td>
              <td className="px-3">
                <OriginBadge s={s} />
              </td>
              <td className="whitespace-nowrap px-3 font-mono text-[11px] text-muted">{s.model?.replace(/^claude-/, '') ?? '—'}</td>
              <td className="px-3 text-right font-mono text-[12px] text-ink-2 tabular">{compact(s.tokens.output)}</td>
              <td className="px-3 text-right font-mono text-[12px] text-muted tabular">
                {duration(s.createdAt && s.lastActivityAt ? s.lastActivityAt - s.createdAt : null)}
              </td>
              <td className="py-2 pl-3 pr-4 text-right font-mono text-[12px] text-muted tabular">{ago(s.lastActivityAt, now)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
