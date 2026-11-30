'use client';
import { useEffect, useMemo, useState } from 'react';
import { api, type EventRow } from '@/lib/api';
import { useLive } from '@/lib/live';
import { EVENT_LABEL, sessionTitle } from '@/lib/format';
import { PageHeader } from '@/components/shell';
import { EventLine } from '@/components/session-bits';
import { Input, Select } from '@/components/ui/input';

const RANGES = [
  { id: '1h', label: 'Last hour', ms: 3600_000 },
  { id: '24h', label: 'Last 24 hours', ms: 86400_000 },
  { id: '7d', label: 'Last 7 days', ms: 7 * 86400_000 },
  { id: 'all', label: 'All time', ms: 0 },
];

export default function ActivityPage() {
  const { sessions, byId, recent } = useLive();
  const [project, setProject] = useState('');
  const [session, setSession] = useState('');
  const [type, setType] = useState('');
  const [range, setRange] = useState('24h');
  const [day, setDay] = useState('');
  const [rows, setRows] = useState<EventRow[]>([]);
  const [loading, setLoading] = useState(false);
  const projects = useMemo(() => [...new Map(sessions.map((s) => [s.projectPath, s.projectName])).entries()], [sessions]);
  const query = useMemo(() => {
    const p = new URLSearchParams({ limit: '600' });
    if (project) p.set('project', project);
    if (session) p.set('session', session);
    if (type) p.set('type', type);
    if (day) {
      const start = new Date(`${day}T00:00:00`).getTime();
      p.set('since', String(start));
      p.set('until', String(start + 86400_000));
    } else {
      const r = RANGES.find((x) => x.id === range)!;
      if (r.ms) p.set('since', String(Date.now() - r.ms));
    }
    return p.toString();
  }, [project, session, type, range, day]);
  useEffect(() => {
    setLoading(true);
    api<EventRow[]>(`/api/activity?${query}`).then(setRows).finally(() => setLoading(false));
  }, [query]);
  // splice in live events that match the current filters
  const merged = useMemo(() => {
    if (day) return rows;
    const seen = new Set(rows.map((r) => r.dedupKey));
    const projIds = project ? new Set(sessions.filter((s) => s.projectPath === project).map((s) => s.id)) : null;
    const fresh = recent.filter(
      (e) => !seen.has(e.dedupKey) && (!session || e.sessionId === session) && (!projIds || projIds.has(e.sessionId)) && (!type || e.type === type) && (!rows[0] || e.ts >= rows[0].ts),
    );
    return [...fresh, ...rows];
  }, [rows, recent, session, project, type, day, sessions]);
  return (
    <main className="pb-12">
      <PageHeader title="Activity" sub="Every event from every session, newest first" />
      <div className="flex flex-wrap gap-2 px-4 py-3 md:px-8">
        <Select className="w-auto max-w-[220px]" value={project} onChange={(e) => { setProject(e.target.value); setSession(''); }}>
          <option value="">All projects</option>
          {projects.map(([p, n]) => <option key={p} value={p}>{n}</option>)}
        </Select>
        <Select className="w-auto max-w-[260px]" value={session} onChange={(e) => setSession(e.target.value)}>
          <option value="">All sessions</option>
          {sessions.filter((s) => !project || s.projectPath === project).map((s) => <option key={s.id} value={s.id}>{sessionTitle(s).slice(0, 50)}</option>)}
        </Select>
        <Select className="w-auto" value={type} onChange={(e) => setType(e.target.value)}>
          <option value="">All event types</option>
          {Object.entries(EVENT_LABEL).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
        </Select>
        <Select className="w-auto" value={range} onChange={(e) => { setRange(e.target.value); setDay(''); }} disabled={!!day}>
          {RANGES.map((r) => <option key={r.id} value={r.id}>{r.label}</option>)}
        </Select>
        <Input type="date" className="w-auto" value={day} onChange={(e) => setDay(e.target.value)} aria-label="Specific day" />
      </div>
      <div className="border-y border-line">
        {loading && !merged.length && <p className="px-4 py-6 text-[13px] text-muted md:px-8">Loading…</p>}
        {!loading && !merged.length && <p className="px-4 py-6 text-[13px] text-muted md:px-8">No events match these filters.</p>}
        {merged.map((e) => (
          <EventLine key={`${e.id}-${e.dedupKey}`} e={e} showSession sessionLabel={byId.get(e.sessionId) ? sessionTitle(byId.get(e.sessionId)!).slice(0, 32) : e.sessionId.slice(0, 8)} />
        ))}
      </div>
    </main>
  );
}
