'use client';
import { useEffect, useState } from 'react';
import { api } from '@/lib/api';
import { PageHeader } from '@/components/shell';
import { Switch } from '@/components/ui/switch';
import { Input, Select } from '@/components/ui/input';
import { Button } from '@/components/ui/button';

interface SettingsResp {
  settings: { remoteApproval: boolean; approvalTimeoutSec: number; defaultPermissionMode: string; claudeBin: string | null; newFolderRoots: string[] };
  claudeBinDetected: string | null;
  hooks: { installed: boolean; events: string[]; permission: boolean; error?: string };
  hookScript: string;
}
interface AuditRow { id: number; ts: number; action: string; sessionId: string | null; result: string }

export default function SettingsPage() {
  const [d, setD] = useState<SettingsResp | null>(null);
  const [audit, setAudit] = useState<AuditRow[]>([]);
  const [msg, setMsg] = useState<string | null>(null);
  const load = () => {
    api<SettingsResp>('/api/settings').then(setD);
    api<AuditRow[]>('/api/audit').then(setAudit);
  };
  useEffect(load, []);
  const save = async (patch: Partial<SettingsResp['settings']>) => {
    try {
      await api('/api/settings', { method: 'PUT', body: patch });
      setMsg('Saved');
      setTimeout(() => setMsg(null), 1500);
      load();
    } catch (e: any) {
      setMsg(e.message);
    }
  };
  if (!d) return <p className="px-8 py-10 text-[13px] text-muted">Loading…</p>;
  const s = d.settings;
  return (
    <main className="pb-16">
      <PageHeader title="Settings" sub={msg ?? 'Everything here stays on this Mac.'} />
      <div className="max-w-3xl divide-y divide-line px-4 md:px-8">
        <Row title="Claude Code hooks" desc="Hooks tell the dashboard the moment a session starts, needs permission, finishes a turn or closes. Without them, status comes from transcripts and running processes only.">
          {d.hooks.installed ? (
            <p className="text-[13px] text-st-done">Installed for {d.hooks.events.length} events{d.hooks.permission ? ' + permission approvals' : ''}.</p>
          ) : (
            <p className="text-[13px] text-st-permission">Not installed.</p>
          )}
          <p className="mt-2 text-[12px] text-muted">Install or remove from the project folder. You’ll see exactly what changes before anything is written, and your current settings are backed up first:</p>
          <pre className="mt-2 rounded-md border border-line bg-panel px-3 py-2 font-mono text-[12px] text-ink-2">npm run hooks:install          # preview{'\n'}npm run hooks:install -- --yes # apply{'\n'}npm run hooks:uninstall -- --yes</pre>
        </Row>
        <Row title="Approve permissions from the dashboard" desc="When on, permission requests from your Cursor, VS Code and terminal sessions also wait here for Allow or Deny. Requires hooks installed with --with-permission. Sessions started from this dashboard always use the dashboard for approvals.">
          <div className="flex items-center gap-3">
            <Switch checked={s.remoteApproval} onCheckedChange={(v) => save({ remoteApproval: v })} />
            <span className="text-[13px] text-ink-2">{s.remoteApproval ? 'On' : 'Off'}</span>
          </div>
          <p className="mt-2 text-[12px] text-muted">If nobody answers within the timeout, Claude Code decides on its own. In headless sessions that means the action is denied.</p>
          <label className="mt-3 flex items-center gap-2 text-[13px] text-ink-2">
            Wait up to <Input type="number" min={10} max={600} className="w-20" defaultValue={s.approvalTimeoutSec} onBlur={(e) => save({ approvalTimeoutSec: Number(e.target.value) })} /> seconds
          </label>
        </Row>
        <Row title="New sessions" desc="Defaults for sessions you start from the dashboard.">
          <label className="block text-[12px] text-muted">Permission mode</label>
          <Select className="mt-1 w-64" value={s.defaultPermissionMode} onChange={(e) => save({ defaultPermissionMode: e.target.value })}>
            <option value="default">Ask before each action</option>
            <option value="acceptEdits">Auto-accept file edits</option>
            <option value="plan">Plan only</option>
          </Select>
          <label className="mt-3 block text-[12px] text-muted">claude command</label>
          <div className="mt-1 flex gap-2">
            <Input defaultValue={s.claudeBin ?? ''} placeholder={d.claudeBinDetected ?? 'not found'} id="bin" />
            <Button onClick={() => { const v = (document.getElementById('bin') as HTMLInputElement).value.trim(); save({ claudeBin: v || null }); }}>Save</Button>
          </div>
          <p className="mt-1 text-[12px] text-muted">Using: <span className="font-mono">{d.claudeBinDetected ?? 'not found'}</span></p>
          <label className="mt-3 block text-[12px] text-muted">“New folder” is allowed inside</label>
          <Input className="mt-1" defaultValue={s.newFolderRoots.join(', ')} onBlur={(e) => save({ newFolderRoots: e.target.value.split(',').map((x) => x.trim()).filter(Boolean) })} />
        </Row>
        <Row title="Audit log" desc="Every action taken from this dashboard.">
          <div className="max-h-80 overflow-y-auto rounded-md border border-line">
            {audit.length === 0 && <p className="px-3 py-3 text-[13px] text-muted">No actions yet.</p>}
            {audit.map((r) => (
              <div key={r.id} className="grid grid-cols-[140px_1fr_auto] gap-3 border-b border-line/60 px-3 py-1.5 text-[12px] last:border-0">
                <span className="font-mono text-faint">{new Date(r.ts).toLocaleString([], { hour12: false })}</span>
                <span className="truncate text-ink-2">{r.action}{r.sessionId ? ` · ${r.sessionId.slice(0, 8)}` : ''}</span>
                <span className={r.result === 'ok' ? 'text-st-done' : 'text-st-failed'}>{r.result}</span>
              </div>
            ))}
          </div>
        </Row>
      </div>
    </main>
  );
}

function Row({ title, desc, children }: { title: string; desc: string; children: React.ReactNode }) {
  return (
    <section className="grid gap-4 py-6 md:grid-cols-[240px_1fr]">
      <div>
        <h2 className="text-[14px] font-medium">{title}</h2>
        <p className="mt-1 text-[12px] leading-relaxed text-muted">{desc}</p>
      </div>
      <div>{children}</div>
    </section>
  );
}
