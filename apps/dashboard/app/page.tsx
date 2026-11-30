'use client';
import Link from 'next/link';
import { useEffect, useState } from 'react';
import { PlugZap } from 'lucide-react';
import { api, type Overview } from '@/lib/api';
import { useLive } from '@/lib/live';
import { ago, compact, sessionTitle, usd, STATUS_META, cn } from '@/lib/format';
import { PageHeader } from '@/components/shell';
import { SessionTable, useEventsBySession } from '@/components/session-table';
import { ActivityTape, EventLine, OriginBadge, StatusBadge } from '@/components/session-bits';
import { PermissionCards } from '@/components/permissions';
import { NewSessionButton } from '@/components/new-session';

const LIVE = ['working', 'running', 'waiting_permission', 'waiting_input', 'idle'];

export default function OverviewPage() {
  const { sessions, recent, byId, now, ready, error } = useLive();
  const [ov, setOv] = useState<Overview | null>(null);
  const byS = useEventsBySession();
  useEffect(() => {
    api<Overview>('/api/overview').then(setOv).catch(() => {});
  }, [sessions.length]);

  const needs = sessions
    .filter((s) => s.status === 'waiting_permission' || s.status === 'waiting_input')
    .sort((a, b) => STATUS_META[a.status].rank - STATUS_META[b.status].rank || (b.lastActivityAt ?? 0) - (a.lastActivityAt ?? 0));
  const live = sessions.filter((s) => LIVE.includes(s.status) && !needs.includes(s));
  const projects = new Set(sessions.map((s) => s.projectPath)).size;

  if (error && !ready) return <Unreachable msg={error} />;

  return (
    <main>
      <PageHeader title="Overview" sub={`${sessions.length} sessions across ${projects} project folders`} actions={<span className="md:hidden"><NewSessionButton compact /></span>} />

      {ov && !ov.hooks.installed && (
        <div className="mx-4 mt-5 flex flex-wrap items-center gap-3 rounded-lg border border-line bg-panel px-4 py-3 text-[13px] md:mx-8">
          <PlugZap className="size-4 text-muted" />
          <span className="flex-1 text-ink-2">
            Hooks aren’t installed, so “needs permission” can’t be detected exactly. Status comes from transcripts and running processes.
          </span>
          <Link href="/settings/" className="text-accent hover:underline">How to install</Link>
        </div>
      )}

      <section className="px-4 pt-6 md:px-8">
        <h2 className="mb-3 flex items-center gap-2 text-[12px] font-medium uppercase tracking-[0.08em] text-st-permission">
          Needs you <span className="font-mono text-faint">{needs.length}</span>
        </h2>
        <PermissionCards />
        {needs.length === 0 ? (
          <p className="rounded-lg border border-dashed border-line px-4 py-6 text-[13px] text-muted">Nothing is waiting on you. Sessions that ask for permission or finish a turn show up here.</p>
        ) : (
          <div className="mt-2 grid gap-2 lg:grid-cols-2">
            {needs.map((s) => (
              <Link
                key={s.id}
                href={`/session/?id=${s.id}`}
                className={cn(
                  'group rounded-lg border bg-panel px-4 py-3 transition-colors hover:bg-raised',
                  s.status === 'waiting_permission' ? 'border-st-permission/50' : 'border-line',
                )}
              >
                <div className="flex items-center justify-between gap-3">
                  <StatusBadge s={s} />
                  <span className="font-mono text-[11px] text-faint tabular">{ago(s.lastActivityAt, now)}</span>
                </div>
                <p className="mt-1.5 truncate text-[14px] font-medium">{sessionTitle(s)}</p>
                <div className="mt-1 flex items-center justify-between gap-3">
                  <span className="truncate text-[12px] text-muted">
                    {s.projectName} · <OriginBadge s={s} />
                  </span>
                  <ActivityTape events={byS.get(s.id) ?? []} now={now} width={120} />
                </div>
              </Link>
            ))}
          </div>
        )}
      </section>

      <section className="grid grid-cols-2 gap-px overflow-hidden border-y border-line bg-line mt-8 sm:grid-cols-3 lg:grid-cols-6">
        <Stat label="Active now" value={String(live.length + needs.length)} />
        <Stat label="Waiting" value={String(needs.length)} tone={needs.length ? 'var(--color-st-permission)' : undefined} />
        <Stat label="Failed" value={String(sessions.filter((s) => s.status === 'failed').length)} tone="var(--color-st-failed)" />
        <Stat label="Projects" value={String(projects)} />
        <Stat label="Output tokens" value={ov ? compact(ov.tokens.output) : '—'} hint="Measured from transcripts" />
        <Stat label="Est. API cost" value={ov ? usd(ov.estimatedCostUsd) : '—'} hint={ov?.pricingNote} note="At API prices · not billed on Max" />
      </section>

      <section className="pt-8">
        <h2 className="mb-2 px-4 text-[12px] font-medium uppercase tracking-[0.08em] text-muted md:px-8">Running</h2>
        <SessionTable sessions={live} empty="No other sessions are running." />
      </section>

      <section className="pb-12 pt-8">
        <div className="mb-2 flex items-baseline justify-between px-4 md:px-8">
          <h2 className="text-[12px] font-medium uppercase tracking-[0.08em] text-muted">Live feed</h2>
          <Link href="/activity/" className="text-[12px] text-muted hover:text-ink">All activity →</Link>
        </div>
        <div className="border-y border-line">
          {recent.slice(0, 14).map((e) => (
            <EventLine key={`${e.id}-${e.dedupKey}`} e={e} showSession sessionLabel={byId.get(e.sessionId) ? sessionTitle(byId.get(e.sessionId)!).slice(0, 32) : e.sessionId.slice(0, 8)} />
          ))}
          {!recent.length && <p className="px-4 py-6 text-[13px] text-muted md:px-8">No activity in the last 15 minutes.</p>}
        </div>
      </section>
    </main>
  );
}

function Stat({ label, value, tone, hint, note }: { label: string; value: string; tone?: string; hint?: string; note?: string }) {
  return (
    <div className="bg-base px-4 py-4 md:px-6" title={hint}>
      <p className="text-[11px] uppercase tracking-[0.08em] text-faint">{label}</p>
      <p className="mt-1 font-mono text-[22px] tabular" style={{ color: tone && value !== '0' ? tone : undefined }}>{value}</p>
      {note && <p className="mt-0.5 text-[11px] text-faint">{note}</p>}
    </div>
  );
}

function Unreachable({ msg }: { msg: string }) {
  return (
    <main className="px-8 py-16">
      <p className="text-[15px]">Can’t reach the collector.</p>
      <p className="mt-1 text-[13px] text-muted">{msg}. Start it with <code className="font-mono text-ink-2">npm start</code> in the project folder; this page reconnects automatically.</p>
    </main>
  );
}
