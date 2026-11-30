'use client';
import { ArrowLeft, Code2, FolderOpen, Monitor, MousePointer2, Play, RotateCcw, Send, Square, SquareTerminal } from 'lucide-react';
import Link from 'next/link';
import { useSearchParams } from 'next/navigation';
import { Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { api, type EventRow, type SessionDetail } from '@/lib/api';
import { useLive } from '@/lib/live';
import { ago, cn, compact, duration, sessionTitle, usd } from '@/lib/format';
import { EventLine, OriginBadge, StatusBadge } from '@/components/session-bits';
import { PermissionCards } from '@/components/permissions';
import { Button } from '@/components/ui/button';
import { Dialog, DialogClose, DialogContent } from '@/components/ui/dialog';
import { Textarea } from '@/components/ui/input';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';

export default function SessionPage() {
  return (
    <Suspense fallback={<p className="px-8 py-10 text-[13px] text-muted">Loading…</p>}>
      <SessionView />
    </Suspense>
  );
}

interface TranscriptItem {
  ts: number | null;
  role: string;
  kind: string;
  text: string;
  toolName?: string;
  isError?: boolean;
}

function SessionView() {
  const id = useSearchParams().get('id') ?? '';
  const { byId, recent, now, managedOutput } = useLive();
  const live = byId.get(id);
  const [detail, setDetail] = useState<SessionDetail | null>(null);
  const [events, setEvents] = useState<EventRow[]>([]);
  const [err, setErr] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      const [d, ev] = await Promise.all([api<SessionDetail>(`/api/sessions/${id}`), api<EventRow[]>(`/api/sessions/${id}/events?limit=400`)]);
      setDetail(d);
      setEvents(ev);
      setErr(null);
    } catch (e: any) {
      setErr(e.message);
    }
  }, [id]);
  useEffect(() => {
    if (id) void load();
  }, [id, load]);
  // refresh capabilities/managed state when the live record changes status
  useEffect(() => {
    if (id && live) void api<SessionDetail>(`/api/sessions/${id}`).then(setDetail).catch(() => {});
  }, [id, live?.status, live?.managed]);

  const merged = useMemo(() => {
    const seen = new Set(events.map((e) => e.dedupKey));
    const fresh = recent.filter((e) => e.sessionId === id && !seen.has(e.dedupKey));
    return [...fresh, ...events].sort((a, b) => b.ts - a.ts);
  }, [events, recent, id]);

  const s = live ?? detail?.session;
  if (err && !s) return <p className="px-8 py-10 text-[13px] text-st-failed">{err}</p>;
  if (!s) return <p className="px-8 py-10 text-[13px] text-muted">Loading session…</p>;
  const caps = detail?.capabilities;
  const output = [...(detail?.managed?.output ?? []), ...(managedOutput.get(id) ?? [])].filter((l, i, a) => a.findIndex((x) => x.ts === l.ts && x.text === l.text) === i);

  return (
    <main className="pb-16">
      <header className="border-b border-line px-4 pb-4 pt-5 md:px-8">
        <Link href="/sessions/" className="mb-3 inline-flex items-center gap-1 text-[12px] text-muted hover:text-ink">
          <ArrowLeft className="size-3.5" /> All sessions
        </Link>
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div className="min-w-0">
            <h1 className="truncate text-[20px] font-semibold tracking-[-0.01em]">{sessionTitle(s)}</h1>
            <div className="mt-2 flex flex-wrap items-center gap-x-4 gap-y-1 text-[12px] text-muted">
              <StatusBadge s={s} withConfidence />
              <OriginBadge s={s} />
              <span title={s.projectPath}>{s.projectName}</span>
              {s.gitBranch && <span className="font-mono">⎇ {s.gitBranch}</span>}
              {s.model && <span className="font-mono">{s.model}</span>}
              {s.pid && <span className="font-mono">pid {s.pid}</span>}
              <span className="font-mono text-faint">{s.id}</span>
            </div>
          </div>
          <Controls s={s} caps={caps} managedRunning={!!detail?.managed?.running} onChange={load} />
        </div>
        {caps && caps.limitations.length > 0 && (
          <p className="mt-3 text-[12px] text-muted">{caps.limitations[0]}</p>
        )}
      </header>

      <div className="px-4 pt-4 md:px-8">
        <PermissionCards sessionId={id} />
      </div>

      {s.managed && <MessageBox id={id} busy={detail?.managed?.busy ?? false} />}

      <section className="grid grid-cols-2 gap-px border-y border-line bg-line mt-4 sm:grid-cols-4 lg:grid-cols-7">
        <Fact label="Prompts" value={String(s.userMessages)} />
        <Fact label="Tool calls" value={String(s.toolCalls)} />
        <Fact label="Tool errors" value={String(s.toolErrors)} />
        <Fact label="Output tokens" value={compact(s.tokens.output)} />
        <Fact label="Cache read" value={compact(s.tokens.cacheRead)} />
        <Fact label="Est. API cost" value={usd(s.estimatedCostUsd)} hint="Estimate at API list prices; subscription plans aren't billed per token" />
        <Fact label="Runtime" value={duration(s.createdAt && s.lastActivityAt ? s.lastActivityAt - s.createdAt : null)} />
      </section>

      <Tabs defaultValue={s.managed ? 'console' : 'activity'} className="mt-2">
        <TabsList className="px-4 md:px-8">
          {s.managed && <TabsTrigger value="console">Console</TabsTrigger>}
          <TabsTrigger value="activity">Activity</TabsTrigger>
          <TabsTrigger value="transcript">Transcript</TabsTrigger>
          <TabsTrigger value="subagents">Subagents {s.subagentCount ? `(${s.subagentCount})` : ''}</TabsTrigger>
          <TabsTrigger value="status">Status & details</TabsTrigger>
        </TabsList>
        {s.managed && (
          <TabsContent value="console" className="py-2">
            <div className="mx-4 max-h-[60vh] overflow-y-auto rounded-lg border border-line bg-panel p-3 font-mono text-[12px] leading-relaxed md:mx-8">
              {output.length === 0 && <p className="text-muted">Waiting for output…</p>}
              {output.map((l, i) => (
                <p key={i} className={cn('whitespace-pre-wrap', l.kind === 'error' || l.kind === 'stderr' ? 'text-st-failed' : l.kind === 'tool' ? 'text-st-working' : l.kind === 'assistant' ? 'text-ink' : 'text-muted')}>
                  <span className="mr-2 text-faint">{new Date(l.ts).toLocaleTimeString([], { hour12: false })}</span>
                  {l.kind === 'tool' ? `→ ${l.text}` : l.text}
                </p>
              ))}
            </div>
          </TabsContent>
        )}
        <TabsContent value="activity" className="py-2">
          {merged.length === 0 && <p className="px-4 py-6 text-[13px] text-muted md:px-8">No events recorded yet.</p>}
          {merged.map((e) => <EventLine key={`${e.id}-${e.dedupKey}`} e={e} />)}
        </TabsContent>
        <TabsContent value="transcript" className="py-2">
          <Transcript id={id} version={s.lastActivityAt ?? 0} />
        </TabsContent>
        <TabsContent value="subagents" className="py-2">
          {!detail?.subagents.length && <p className="px-4 py-6 text-[13px] text-muted md:px-8">This session hasn’t started any subagents.</p>}
          {detail?.subagents.map((a) => (
            <div key={a.agentId} className="grid grid-cols-[1fr_auto_auto_auto] items-center gap-4 border-b border-line/60 px-4 py-2 text-[13px] md:px-8">
              <span className="min-w-0 truncate text-ink-2">{a.summary ?? a.agentId}</span>
              <span className="font-mono text-[12px] text-muted tabular">{a.toolCalls} tools</span>
              <span className="font-mono text-[12px] text-muted tabular">{compact(a.tokensOut)} out</span>
              <span className="font-mono text-[12px] text-faint tabular">{ago(a.lastActivityAt, now)}</span>
            </div>
          ))}
        </TabsContent>
        <TabsContent value="status" className="px-4 py-4 md:px-8">
          <h3 className="text-[12px] uppercase tracking-[0.08em] text-faint">Why this status</h3>
          <ul className="mt-2 space-y-1 text-[13px]">
            {s.statusEvidence.map((e, i) => (
              <li key={i} className="flex gap-3"><span className="w-28 shrink-0 font-mono text-[11px] text-faint">{e.source}</span><span className="text-ink-2">{e.detail}</span></li>
            ))}
          </ul>
          <dl className="mt-6 grid grid-cols-[160px_1fr] gap-x-4 gap-y-1.5 text-[13px]">
            {[
              ['Folder', s.projectPath],
              ['Transcript', s.transcriptPath],
              ['App detail', s.originDetail ?? '—'],
              ['Entry point', s.entrypoint ?? '—'],
              ['Claude Code', s.claudeVersion ?? '—'],
              ['Started', s.createdAt ? new Date(s.createdAt).toLocaleString() : '—'],
              ['Last activity', s.lastActivityAt ? new Date(s.lastActivityAt).toLocaleString() : '—'],
              ['Input tokens', `${compact(s.tokens.input)} uncached · ${compact(s.tokens.cacheRead)} cache read · ${compact(s.tokens.cacheWrite5m + s.tokens.cacheWrite1h)} cache write`],
            ].map(([k, v]) => (
              <div key={k} className="contents"><dt className="text-muted">{k}</dt><dd className="min-w-0 break-all font-mono text-[12px] text-ink-2">{v}</dd></div>
            ))}
          </dl>
        </TabsContent>
      </Tabs>
    </main>
  );
}

function Fact({ label, value, hint }: { label: string; value: string; hint?: string }) {
  return (
    <div className="bg-base px-4 py-3 md:px-6" title={hint}>
      <p className="text-[11px] uppercase tracking-[0.08em] text-faint">{label}</p>
      <p className="mt-0.5 font-mono text-[16px] tabular">{value}</p>
    </div>
  );
}

function Controls({ s, caps, managedRunning, onChange }: { s: NonNullable<SessionDetail['session']>; caps?: SessionDetail['capabilities']; managedRunning: boolean; onChange: () => void }) {
  const [err, setErr] = useState<string | null>(null);
  const [confirm, setConfirm] = useState<null | 'stop' | 'restart'>(null);
  const isLive = ['working', 'running', 'waiting_permission', 'waiting_input', 'idle', 'unknown'].includes(s.status);
  const call = async (path: string, body: unknown = {}) => {
    setErr(null);
    try {
      await api(path, { method: 'POST', body });
      onChange();
    } catch (e: any) {
      setErr(e.message);
    }
  };
  const open = (target: string) => call(`/api/sessions/${s.id}/open`, { target });
  return (
    <div className="flex flex-col items-end gap-2">
      <div className="flex flex-wrap justify-end gap-2">
        <Button size="sm" onClick={() => open('folder')} title="Open the project folder in Finder"><FolderOpen /> Folder</Button>
        {(s.origin === 'cursor' || s.origin === 'ide') && <Button size="sm" onClick={() => open('cursor')}><MousePointer2 /> Open in Cursor</Button>}
        {(s.origin === 'vscode' || s.origin === 'ide') && <Button size="sm" onClick={() => open('vscode')}><Code2 /> VS Code</Button>}
        {s.origin === 'desktop' && <Button size="sm" onClick={() => open('desktop')}><Monitor /> Open Claude Desktop</Button>}
        {!isLive && !s.managed && (
          <>
            <Button size="sm" onClick={() => open('terminal')} title="claude --resume in Terminal"><SquareTerminal /> Resume in Terminal</Button>
            <Button size="sm" variant="primary" onClick={() => call(`/api/sessions/${s.id}/continue-here`)} title="Resume this session inside the dashboard"><Play /> Continue here</Button>
          </>
        )}
        {caps?.canStop && managedRunning && (
          <>
            <Button size="sm" onClick={() => setConfirm('restart')}><RotateCcw /> Restart</Button>
            <Button size="sm" variant="danger" onClick={() => setConfirm('stop')}><Square /> Stop</Button>
          </>
        )}
      </div>
      {err && <p className="max-w-md text-right text-[12px] text-st-failed">{err}</p>}
      <Dialog open={!!confirm} onOpenChange={(o) => !o && setConfirm(null)}>
        {confirm && (
          <DialogContent
            title={confirm === 'stop' ? 'Stop this session?' : 'Restart this session?'}
            description={
              confirm === 'stop'
                ? 'Claude is interrupted and the process exits. The conversation is kept and can be resumed later.'
                : 'The process is stopped and started again with the same conversation.'
            }
          >
            <div className="flex justify-end gap-2">
              <DialogClose asChild><Button variant="ghost">Cancel</Button></DialogClose>
              <Button
                variant={confirm === 'stop' ? 'danger' : 'primary'}
                onClick={async () => {
                  const c = confirm;
                  setConfirm(null);
                  await call(`/api/managed/${s.id}/${c}`, { confirm: true });
                }}
              >
                {confirm === 'stop' ? 'Stop session' : 'Restart session'}
              </Button>
            </div>
          </DialogContent>
        )}
      </Dialog>
    </div>
  );
}

function MessageBox({ id, busy }: { id: string; busy: boolean }) {
  const [text, setText] = useState('');
  const [err, setErr] = useState<string | null>(null);
  const send = async () => {
    if (!text.trim()) return;
    setErr(null);
    try {
      await api(`/api/managed/${id}/message`, { method: 'POST', body: { text } });
      setText('');
    } catch (e: any) {
      setErr(e.message);
    }
  };
  return (
    <div className="px-4 pt-4 md:px-8">
      <div className="flex items-end gap-2 rounded-lg border border-line bg-panel p-2 focus-within:border-accent/60">
        <Textarea
          rows={2}
          className="border-0 bg-transparent focus:border-0"
          placeholder={busy ? 'Claude is working — your message is queued and sent when this turn ends' : 'Message Claude (⌘↩ to send)'}
          value={text}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) void send();
          }}
        />
        <Button variant="primary" onClick={send} disabled={!text.trim()}><Send /> Send</Button>
      </div>
      {err && <p className="mt-1 text-[12px] text-st-failed">{err}</p>}
    </div>
  );
}

function Transcript({ id, version }: { id: string; version: number }) {
  const [items, setItems] = useState<TranscriptItem[] | null>(null);
  const [total, setTotal] = useState(0);
  const [err, setErr] = useState<string | null>(null);
  const bottom = useRef<HTMLDivElement>(null);
  useEffect(() => {
    api<{ total: number; items: TranscriptItem[] }>(`/api/sessions/${id}/transcript?limit=400`)
      .then((r) => {
        setItems(r.items);
        setTotal(r.total);
      })
      .catch((e) => setErr(e.message));
  }, [id, version]);
  if (err) return <p className="px-4 py-6 text-[13px] text-st-failed md:px-8">{err}</p>;
  if (!items) return <p className="px-4 py-6 text-[13px] text-muted md:px-8">Loading transcript…</p>;
  return (
    <div className="space-y-3 px-4 py-2 md:px-8">
      {total > items.length && <p className="text-[12px] text-muted">Showing the latest {items.length} of {total} items.</p>}
      <p className="text-[12px] text-faint">Messages, tool calls and results only. Claude’s private reasoning is never shown.</p>
      {items.map((it, i) =>
        it.kind === 'text' ? (
          <div key={i} className={cn('max-w-3xl rounded-lg px-3 py-2 text-[13px] leading-relaxed', it.role === 'user' ? 'ml-auto border border-line bg-raised' : 'bg-transparent')}>
            <p className="mb-1 text-[11px] uppercase tracking-[0.08em] text-faint">{it.role === 'user' ? 'You' : 'Claude'}</p>
            <p className="whitespace-pre-wrap break-words text-ink-2">{it.text}</p>
          </div>
        ) : (
          <details key={i} className={cn('max-w-3xl rounded-md border px-3 py-1.5 text-[12px]', it.isError ? 'border-st-failed/40' : 'border-line')}>
            <summary className="cursor-pointer select-none font-mono text-muted">
              {it.kind === 'tool_use' ? '→ ' : it.isError ? '✕ ' : '← '}
              {it.toolName ?? 'tool'} {it.kind === 'tool_result' ? (it.isError ? 'error' : 'result') : ''}
            </summary>
            <pre className="mt-1.5 max-h-80 overflow-auto whitespace-pre-wrap break-words font-mono text-[11px] text-ink-2">{it.text || '(empty)'}</pre>
          </details>
        ),
      )}
      <div ref={bottom} />
    </div>
  );
}
