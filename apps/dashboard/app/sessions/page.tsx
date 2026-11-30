'use client';
import { Search } from 'lucide-react';
import { useMemo, useState } from 'react';
import { useLive } from '@/lib/live';
import { ORIGIN_LABEL, STATUS_META, sessionTitle } from '@/lib/format';
import { PageHeader } from '@/components/shell';
import { SessionTable } from '@/components/session-table';
import { Input, Select } from '@/components/ui/input';
import { Button } from '@/components/ui/button';

export default function SessionsPage() {
  const { sessions } = useLive();
  const [q, setQ] = useState('');
  const [status, setStatus] = useState('');
  const [origin, setOrigin] = useState('');
  const [project, setProject] = useState('');
  const [liveOnly, setLiveOnly] = useState(false);
  const projects = useMemo(() => [...new Set(sessions.map((s) => s.projectName))].sort(), [sessions]);
  const list = useMemo(() => {
    const needle = q.trim().toLowerCase();
    return sessions.filter(
      (s) =>
        (!needle || `${sessionTitle(s)} ${s.id} ${s.projectPath} ${s.gitBranch ?? ''} ${s.model ?? ''}`.toLowerCase().includes(needle)) &&
        (!status || s.status === status) &&
        (!origin || s.origin === origin) &&
        (!project || s.projectName === project) &&
        (!liveOnly || STATUS_META[s.status].live),
    );
  }, [sessions, q, status, origin, project, liveOnly]);
  return (
    <main className="pb-12">
      <PageHeader title="All sessions" sub={`${list.length} of ${sessions.length}`} />
      <div className="flex flex-wrap gap-2 px-4 py-3 md:px-8">
        <div className="relative min-w-[220px] flex-1">
          <Search className="pointer-events-none absolute left-2.5 top-2.5 size-3.5 text-faint" />
          <Input className="pl-8" placeholder="Search title, id, folder, branch, model" value={q} onChange={(e) => setQ(e.target.value)} />
        </div>
        <Select className="w-auto" value={status} onChange={(e) => setStatus(e.target.value)}>
          <option value="">Any status</option>
          {Object.entries(STATUS_META).map(([k, v]) => <option key={k} value={k}>{v.label}</option>)}
        </Select>
        <Select className="w-auto" value={origin} onChange={(e) => setOrigin(e.target.value)}>
          <option value="">Any app</option>
          {Object.entries(ORIGIN_LABEL).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
        </Select>
        <Select className="w-auto max-w-[200px]" value={project} onChange={(e) => setProject(e.target.value)}>
          <option value="">Any project</option>
          {projects.map((p) => <option key={p} value={p}>{p}</option>)}
        </Select>
        <Button variant={liveOnly ? 'primary' : 'default'} onClick={() => setLiveOnly(!liveOnly)}>Live only</Button>
      </div>
      <div className="border-t border-line">
        <SessionTable sessions={list} />
      </div>
    </main>
  );
}
