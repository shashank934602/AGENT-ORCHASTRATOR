'use client';
import { ShieldAlert } from 'lucide-react';
import Link from 'next/link';
import { useState } from 'react';
import { api, type PermissionRequestRecord } from '@/lib/api';
import { ago, sessionTitle } from '@/lib/format';
import { useLive } from '@/lib/live';
import { Button } from './ui/button';

export function PermissionCards({ sessionId }: { sessionId?: string }) {
  const { permissions, byId, now } = useLive();
  const list = [...permissions.values()].filter((p) => !sessionId || p.sessionId === sessionId);
  if (!list.length) return null;
  return (
    <div className="space-y-2">
      {list.map((p) => (
        <PermissionCard key={p.id} p={p} title={byId.get(p.sessionId) ? sessionTitle(byId.get(p.sessionId)!) : p.sessionId.slice(0, 8)} now={now} />
      ))}
    </div>
  );
}

function PermissionCard({ p, title, now }: { p: PermissionRequestRecord; title: string; now: number }) {
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const decide = async (decision: 'allow' | 'deny') => {
    setBusy(true);
    try {
      await api(`/api/permissions/${p.id}/decision`, { method: 'POST', body: { decision } });
    } catch (e: any) {
      setErr(e.message);
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="flex flex-wrap items-center gap-3 rounded-lg border border-st-permission/40 bg-st-permission/[0.06] px-4 py-3">
      <ShieldAlert className="size-4 shrink-0 text-st-permission" />
      <div className="min-w-0 flex-1">
        <p className="truncate text-[13px] text-ink">
          <span className="font-medium">{p.toolName}</span> <span className="text-ink-2">{p.summary.replace(new RegExp(`^${p.toolName}:\\s*`), '')}</span>
        </p>
        <p className="truncate text-[12px] text-muted">
          <Link className="hover:text-ink" href={`/session/?id=${p.sessionId}`}>
            {title}
          </Link>{' '}
          · asked {ago(p.createdAt, now)}
        </p>
        {err && <p className="text-[12px] text-st-failed">{err}</p>}
      </div>
      <div className="flex gap-2">
        <Button variant="danger" size="sm" disabled={busy} onClick={() => decide('deny')}>
          Deny
        </Button>
        <Button variant="approve" size="sm" disabled={busy} onClick={() => decide('allow')}>
          Allow
        </Button>
      </div>
    </div>
  );
}
