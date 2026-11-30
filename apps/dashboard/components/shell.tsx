'use client';
import { Activity, BarChart3, FolderTree, LayoutGrid, List, Settings } from 'lucide-react';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import type { ReactNode } from 'react';
import { cn } from '@/lib/format';
import { useLive } from '@/lib/live';
import { NewSessionButton } from './new-session';

const NAV = [
  { href: '/', label: 'Overview', icon: LayoutGrid },
  { href: '/sessions/', label: 'All sessions', icon: List },
  { href: '/projects/', label: 'Projects', icon: FolderTree },
  { href: '/activity/', label: 'Activity', icon: Activity },
  { href: '/analytics/', label: 'Analytics', icon: BarChart3 },
  { href: '/settings/', label: 'Settings', icon: Settings },
];

export function Shell({ children }: { children: ReactNode }) {
  const path = usePathname();
  const { connected, sessions, permissions, error } = useLive();
  const needs = sessions.filter((s) => s.status === 'waiting_permission' || s.status === 'waiting_input').length;
  const active = sessions.filter((s) => ['working', 'running', 'waiting_permission', 'waiting_input', 'idle'].includes(s.status)).length;
  return (
    <div className="flex min-h-dvh">
      <aside className="sticky top-0 hidden h-dvh w-[216px] shrink-0 flex-col border-r border-line bg-panel/60 px-3 py-4 md:flex">
        <div className="mb-5 px-2">
          <p className="text-[13px] font-semibold tracking-tight">Session Control</p>
          <p className="text-[11px] text-muted">Claude Code, every window</p>
        </div>
        <NewSessionButton />
        <nav className="mt-5 space-y-0.5">
          {NAV.map(({ href, label, icon: Icon }) => {
            const on = href === '/' ? path === '/' : path.startsWith(href);
            return (
              <Link
                key={href}
                href={href}
                className={cn(
                  'flex items-center gap-2.5 rounded-md px-2 py-1.5 text-[13px] transition-colors',
                  on ? 'bg-raised text-ink' : 'text-ink-2 hover:bg-raised/60 hover:text-ink',
                )}
              >
                <Icon className="size-4 text-muted" />
                <span className="flex-1">{label}</span>
                {href === '/' && needs > 0 && (
                  <span className="rounded bg-st-permission/15 px-1.5 font-mono text-[11px] text-st-permission tabular">{needs}</span>
                )}
              </Link>
            );
          })}
        </nav>
        <div className="mt-auto space-y-1 px-2 text-[11px] text-muted">
          <p className="flex items-center gap-1.5">
            <span className={cn('size-1.5 rounded-full', connected ? 'live-dot bg-st-done' : 'bg-st-failed')} />
            {connected ? 'Live' : error ? 'Collector unreachable' : 'Reconnecting…'}
          </p>
          <p className="font-mono tabular">
            {active} active · {sessions.length} total
            {permissions.size > 0 && <span className="text-st-permission"> · {permissions.size} asking</span>}
          </p>
        </div>
      </aside>
      <div className="min-w-0 flex-1">
        <MobileNav path={path} />
        {children}
      </div>
    </div>
  );
}

function MobileNav({ path }: { path: string }) {
  return (
    <nav className="flex gap-1 overflow-x-auto border-b border-line px-4 py-2 md:hidden">
      {NAV.map(({ href, label }) => (
        <Link key={href} href={href} className={cn('whitespace-nowrap rounded px-2 py-1 text-[12px]', (href === '/' ? path === '/' : path.startsWith(href)) ? 'bg-raised text-ink' : 'text-muted')}>
          {label}
        </Link>
      ))}
    </nav>
  );
}

export function PageHeader({ title, sub, actions }: { title: string; sub?: ReactNode; actions?: ReactNode }) {
  return (
    <header className="flex flex-wrap items-end justify-between gap-3 border-b border-line px-4 pb-4 pt-6 md:px-8">
      <div>
        <h1 className="text-[20px] font-semibold tracking-[-0.01em]">{title}</h1>
        {sub && <p className="mt-1 text-[13px] text-muted">{sub}</p>}
      </div>
      {actions && <div className="flex items-center gap-2">{actions}</div>}
    </header>
  );
}
