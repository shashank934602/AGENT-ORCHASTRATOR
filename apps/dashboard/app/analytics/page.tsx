'use client';
import Link from 'next/link';
import { useEffect, useMemo, useState } from 'react';
import { api } from '@/lib/api';
import { compact, duration, usd, STATUS_META } from '@/lib/format';
import { PageHeader } from '@/components/shell';

interface Analytics {
  pricingNote: string;
  sessions: Array<{ id: string; title: string | null; project: string; status: keyof typeof STATUS_META; model: string | null; tokens: { input: number; output: number; cacheRead: number; cacheWrite5m: number; cacheWrite1h: number }; estimatedCostUsd: number | null; durationMs: number | null; toolCalls: number; toolErrors: number }>;
  byProject: Array<{ project: string; sessions: number; tokensOut: number; tokensIn: number; cost: number; failed: number }>;
  daily: Array<{ day: string; type: string; n: number }>;
}

export default function AnalyticsPage() {
  const [a, setA] = useState<Analytics | null>(null);
  useEffect(() => {
    api<Analytics>('/api/analytics').then(setA);
  }, []);
  const days = useMemo(() => {
    if (!a) return [];
    const m = new Map<string, { prompts: number; tools: number; errors: number }>();
    for (let i = 29; i >= 0; i--) {
      const d = new Date(Date.now() - i * 86400_000);
      m.set(d.toLocaleDateString('en-CA'), { prompts: 0, tools: 0, errors: 0 });
    }
    for (const r of a.daily) {
      const x = m.get(r.day);
      if (!x) continue;
      if (r.type === 'user_prompt') x.prompts += r.n;
      else if (r.type === 'tool_call') x.tools += r.n;
      else if (r.type === 'tool_error' || r.type === 'error') x.errors += r.n;
    }
    return [...m.entries()];
  }, [a]);
  if (!a) return <p className="px-8 py-10 text-[13px] text-muted">Loading…</p>;
  const maxTools = Math.max(1, ...days.map(([, d]) => d.tools));
  const maxProj = Math.max(1, ...a.byProject.map((p) => p.tokensOut));
  const top = [...a.sessions].sort((x, y) => (y.estimatedCostUsd ?? 0) - (x.estimatedCostUsd ?? 0)).slice(0, 15);
  const failed = a.sessions.filter((s) => s.status === 'failed');
  return (
    <main className="pb-16">
      <PageHeader title="Analytics" sub={<>Tokens are measured from transcripts. Costs are <em>estimates</em>: {a.pricingNote}</>} />

      <section className="px-4 pt-6 md:px-8">
        <h2 className="text-[12px] uppercase tracking-[0.08em] text-muted">Activity, last 30 days</h2>
        <p className="mt-1 text-[12px] text-faint">Bar height = tool calls per day · dot = prompts · red = errors</p>
        <div className="mt-4 flex h-40 items-end gap-[3px]" role="img" aria-label="Daily tool calls for the last 30 days">
          {days.map(([d, v]) => (
            <div key={d} className="group relative flex h-full flex-1 flex-col justify-end" title={`${d}: ${v.prompts} prompts, ${v.tools} tool calls, ${v.errors} errors`}>
              <div className="w-full rounded-sm bg-st-working/60 group-hover:bg-st-working" style={{ height: `${(v.tools / maxTools) * 100}%`, minHeight: v.tools ? 2 : 0 }} />
              {v.errors > 0 && <div className="mt-px h-1 w-full rounded-sm bg-st-failed" />}
              {v.prompts > 0 && <div className="mx-auto mt-1 size-1 rounded-full bg-accent" />}
            </div>
          ))}
        </div>
        <div className="mt-1 flex justify-between font-mono text-[10px] text-faint"><span>{days[0]?.[0]}</span><span>today</span></div>
      </section>

      <section className="px-4 pt-10 md:px-8">
        <h2 className="text-[12px] uppercase tracking-[0.08em] text-muted">Usage by project</h2>
        <div className="mt-3 space-y-1.5">
          {a.byProject.map((p) => (
            <div key={p.project} className="grid grid-cols-[minmax(120px,220px)_1fr_80px_80px] items-center gap-3 text-[13px]">
              <span className="truncate text-ink-2">{p.project}</span>
              <div className="h-2 rounded-sm bg-raised"><div className="h-2 rounded-sm bg-accent/70" style={{ width: `${(p.tokensOut / maxProj) * 100}%` }} /></div>
              <span className="text-right font-mono text-[12px] text-muted tabular">{compact(p.tokensOut)}</span>
              <span className="text-right font-mono text-[12px] text-ink-2 tabular">{usd(p.cost)}</span>
            </div>
          ))}
        </div>
      </section>

      <section className="pt-10">
        <h2 className="px-4 text-[12px] uppercase tracking-[0.08em] text-muted md:px-8">Sessions by estimated cost</h2>
        <div className="mt-2 overflow-x-auto">
          <table className="w-full min-w-[760px] text-left text-[13px]">
            <thead><tr className="border-y border-line text-[11px] uppercase tracking-[0.06em] text-faint">
              <th className="py-2 pl-4 font-medium md:pl-8">Session</th><th className="font-medium">Model</th><th className="text-right font-medium">Output</th><th className="text-right font-medium">Cache read</th><th className="text-right font-medium">Duration</th><th className="text-right font-medium">Tools / errors</th><th className="pr-4 text-right font-medium md:pr-8">Est. cost</th>
            </tr></thead>
            <tbody>
              {top.map((s) => (
                <tr key={s.id} className="border-b border-line/60 hover:bg-raised/50">
                  <td className="max-w-[320px] truncate py-1.5 pl-4 md:pl-8"><Link className="hover:text-white" href={`/session/?id=${s.id}`}>{s.title ?? s.id.slice(0, 8)}</Link> <span className="text-muted">· {s.project}</span></td>
                  <td className="font-mono text-[11px] text-muted">{s.model?.replace(/^claude-/, '') ?? '—'}</td>
                  <td className="text-right font-mono text-[12px] tabular">{compact(s.tokens.output)}</td>
                  <td className="text-right font-mono text-[12px] text-muted tabular">{compact(s.tokens.cacheRead)}</td>
                  <td className="text-right font-mono text-[12px] text-muted tabular">{duration(s.durationMs)}</td>
                  <td className="text-right font-mono text-[12px] text-muted tabular">{s.toolCalls} / <span className={s.toolErrors ? 'text-st-failed' : ''}>{s.toolErrors}</span></td>
                  <td className="pr-4 text-right font-mono text-[12px] tabular md:pr-8">{usd(s.estimatedCostUsd)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>

      <section className="px-4 pt-10 md:px-8">
        <h2 className="text-[12px] uppercase tracking-[0.08em] text-muted">Failed sessions <span className="font-mono text-faint">{failed.length}</span></h2>
        {failed.length === 0 ? <p className="mt-2 text-[13px] text-muted">No failed sessions detected.</p> : (
          <ul className="mt-2 space-y-1 text-[13px]">{failed.map((s) => <li key={s.id}><Link className="text-ink-2 hover:text-white" href={`/session/?id=${s.id}`}>{s.title ?? s.id.slice(0, 8)}</Link> <span className="text-muted">· {s.project}</span></li>)}</ul>
        )}
      </section>
    </main>
  );
}
