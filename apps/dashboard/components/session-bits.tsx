'use client';
import { AppWindow, Bot, Code2, Monitor, MousePointer2, SquareTerminal, HelpCircle, LayoutDashboard } from 'lucide-react';
import { useMemo } from 'react';
import type { EventRow, SessionRecord } from '@/lib/api';
import { EVENT_COLOR, EVENT_LABEL, ORIGIN_LABEL, STATUS_META, cn } from '@/lib/format';
import { TAPE_WINDOW } from '@/lib/live';

export function StatusBadge({ s, withConfidence = false }: { s: SessionRecord; withConfidence?: boolean }) {
  const m = STATUS_META[s.status];
  return (
    <span
      className="inline-flex items-center gap-1.5 whitespace-nowrap text-[12px]"
      title={`${m.label} · ${s.statusConfidence} confidence\n${s.statusEvidence.map((e) => `• ${e.detail}`).join('\n')}`}
    >
      <span className={cn('size-1.5 rounded-full', m.live && s.status !== 'idle' && 'live-dot')} style={{ background: m.color }} />
      <span style={{ color: m.live ? m.color : undefined }} className={m.live ? '' : 'text-ink-2'}>
        {m.label}
      </span>
      {withConfidence && s.statusConfidence !== 'high' && (
        <span className="rounded border border-line px-1 font-mono text-[10px] uppercase tracking-wide text-faint">{s.statusConfidence}</span>
      )}
    </span>
  );
}

const ORIGIN_ICON = {
  cursor: MousePointer2,
  vscode: Code2,
  ide: Code2,
  terminal: SquareTerminal,
  desktop: Monitor,
  sdk: Bot,
  orchestrator: LayoutDashboard,
  unknown: HelpCircle,
} as const;

export function OriginBadge({ s }: { s: SessionRecord }) {
  const Icon = ORIGIN_ICON[s.origin] ?? AppWindow;
  return (
    <span className="inline-flex items-center gap-1.5 whitespace-nowrap text-[12px] text-ink-2" title={s.originDetail ?? undefined}>
      <Icon className="size-3.5 text-muted" />
      {ORIGIN_LABEL[s.origin]}
    </span>
  );
}

/**
 * Activity tape: the session's last 15 minutes as tick marks, newest on the right.
 * Each tick is one event, colored by type. Height encodes importance.
 */
export function ActivityTape({ events, now, className, width = 150 }: { events: EventRow[]; now: number; className?: string; width?: number }) {
  const h = 18;
  const ticks = useMemo(
    () =>
      events
        .filter((e) => now - e.ts <= TAPE_WINDOW)
        .map((e) => ({
          x: Math.max(1, Math.min(width - 1, width - ((now - e.ts) / TAPE_WINDOW) * width)),
          color: EVENT_COLOR[e.type] ?? 'var(--color-muted)',
          tall: e.type === 'user_prompt' || e.type === 'permission_request' || e.type === 'tool_error' || e.type === 'error',
          key: `${e.id}-${e.dedupKey}`,
          title: `${EVENT_LABEL[e.type] ?? e.type}: ${e.summary}`,
        })),
    [events, now, width],
  );
  return (
    <svg width={width} height={h} className={cn('block shrink-0 overflow-visible', className)} role="img" aria-label={`${ticks.length} events in the last 15 minutes`}>
      <line x1={0} y1={h - 0.5} x2={width} y2={h - 0.5} stroke="var(--color-line)" />
      {[5, 10].map((m) => (
        <line key={m} x1={width - (m / 15) * width} x2={width - (m / 15) * width} y1={h - 3} y2={h} stroke="var(--color-line-strong)" />
      ))}
      {ticks.map((t) => (
        <rect key={t.key} x={t.x - 0.75} y={t.tall ? 1 : 7} width={1.5} height={t.tall ? h - 2 : h - 8} rx={0.75} fill={t.color}>
          <title>{t.title}</title>
        </rect>
      ))}
    </svg>
  );
}

export function EventLine({ e, showSession, sessionLabel }: { e: EventRow; showSession?: boolean; sessionLabel?: string }) {
  const color = EVENT_COLOR[e.type] ?? 'var(--color-muted)';
  return (
    <div className="group grid grid-cols-[64px_92px_1fr] items-baseline gap-3 px-4 py-1.5 text-[13px] hover:bg-raised/60">
      <time className="font-mono text-[11px] text-faint tabular" dateTime={new Date(e.ts).toISOString()}>
        {new Date(e.ts).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false })}
      </time>
      <span className="inline-flex items-center gap-1.5 text-[12px]" style={{ color }}>
        <span className="size-1.5 shrink-0 rounded-full" style={{ background: color }} />
        {EVENT_LABEL[e.type] ?? e.type}
      </span>
      <span className="min-w-0 truncate text-ink-2" title={e.summary}>
        {showSession && sessionLabel && <span className="mr-2 text-muted">{sessionLabel} ·</span>}
        {e.summary}
        {e.source === 'hook' && <span className="ml-2 font-mono text-[10px] text-faint">hook</span>}
      </span>
    </div>
  );
}
