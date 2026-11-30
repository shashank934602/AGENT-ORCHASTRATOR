import { clsx, type ClassValue } from 'clsx';
import { twMerge } from 'tailwind-merge';
import type { SessionRecord } from './api';

export function cn(...inputs: ClassValue[]) {
  return twMerge(clsx(inputs));
}

export function ago(t: number | null | undefined, now = Date.now()): string {
  if (!t) return '—';
  const s = Math.max(0, Math.round((now - t) / 1000));
  if (s < 5) return 'now';
  if (s < 60) return `${s}s ago`;
  const m = Math.round(s / 60);
  if (m < 60) return `${m}m ago`;
  const h = Math.round(m / 60);
  if (h < 48) return `${h}h ago`;
  return `${Math.round(h / 24)}d ago`;
}

export function duration(ms: number | null | undefined): string {
  if (!ms || ms < 0) return '—';
  const m = Math.round(ms / 60000);
  if (m < 1) return '<1m';
  if (m < 60) return `${m}m`;
  const h = Math.floor(m / 60);
  if (h < 48) return `${h}h ${m % 60}m`;
  return `${Math.round(h / 24)}d`;
}

export function compact(n: number): string {
  if (n < 1000) return String(n);
  if (n < 1e6) return `${(n / 1e3).toFixed(n < 1e4 ? 1 : 0)}k`;
  if (n < 1e9) return `${(n / 1e6).toFixed(n < 1e7 ? 1 : 0)}M`;
  return `${(n / 1e9).toFixed(1)}B`;
}

export function usd(n: number | null | undefined): string {
  if (n == null) return '—';
  return n < 1 ? `$${n.toFixed(2)}` : `$${n.toLocaleString(undefined, { maximumFractionDigits: n < 100 ? 2 : 0 })}`;
}

export function shortId(id: string): string {
  return id.slice(0, 8);
}

export function sessionTitle(s: SessionRecord): string {
  return s.title?.trim() || `Session ${shortId(s.id)}`;
}

export const STATUS_META: Record<SessionRecord['status'], { label: string; color: string; live: boolean; rank: number }> = {
  waiting_permission: { label: 'Needs permission', color: 'var(--color-st-permission)', live: true, rank: 0 },
  waiting_input: { label: 'Waiting for you', color: 'var(--color-st-input)', live: true, rank: 1 },
  working: { label: 'Working', color: 'var(--color-st-working)', live: true, rank: 2 },
  running: { label: 'Running', color: 'var(--color-st-working)', live: true, rank: 3 },
  idle: { label: 'Idle', color: 'var(--color-st-idle)', live: true, rank: 4 },
  unknown: { label: 'Unknown', color: 'var(--color-faint)', live: false, rank: 5 },
  failed: { label: 'Failed', color: 'var(--color-st-failed)', live: false, rank: 6 },
  disconnected: { label: 'Disconnected', color: 'var(--color-st-gone)', live: false, rank: 7 },
  completed: { label: 'Completed', color: 'var(--color-st-done)', live: false, rank: 8 },
};

export const ORIGIN_LABEL: Record<SessionRecord['origin'], string> = {
  cursor: 'Cursor',
  vscode: 'VS Code',
  ide: 'VS Code / Cursor',
  terminal: 'Terminal',
  desktop: 'Claude Desktop',
  sdk: 'SDK',
  orchestrator: 'Dashboard',
  unknown: 'Unknown',
};

export const EVENT_COLOR: Record<string, string> = {
  user_prompt: 'var(--color-accent)',
  assistant_message: 'var(--color-ink-2)',
  tool_call: 'var(--color-st-working)',
  tool_result: 'var(--color-st-done)',
  tool_error: 'var(--color-st-failed)',
  error: 'var(--color-st-failed)',
  permission_request: 'var(--color-st-permission)',
  notification: 'var(--color-st-permission)',
  file_change: '#d1b06b',
  stop: 'var(--color-st-input)',
  session_start: 'var(--color-muted)',
  session_end: 'var(--color-muted)',
  subagent_stop: 'var(--color-muted)',
  control: 'var(--color-accent)',
};

export const EVENT_LABEL: Record<string, string> = {
  user_prompt: 'Prompt',
  assistant_message: 'Reply',
  tool_call: 'Tool',
  tool_result: 'Result',
  tool_error: 'Tool error',
  error: 'Error',
  permission_request: 'Permission',
  notification: 'Notice',
  file_change: 'File edit',
  stop: 'Turn done',
  session_start: 'Started',
  session_end: 'Ended',
  subagent_stop: 'Subagent',
  control: 'Dashboard',
};
