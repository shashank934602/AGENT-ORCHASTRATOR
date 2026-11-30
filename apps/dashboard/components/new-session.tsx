'use client';
import { FolderOpen, FolderPlus, Plus } from 'lucide-react';
import { useRouter } from 'next/navigation';
import { useEffect, useState } from 'react';
import { api } from '@/lib/api';
import { Button } from './ui/button';
import { Dialog, DialogContent, DialogTrigger } from './ui/dialog';
import { Input, Select, Textarea } from './ui/input';
import { cn } from '@/lib/format';

const WHERE = [
  { id: 'dashboard', label: 'This dashboard', hint: 'Type, stop and restart from here' },
  { id: 'terminal', label: 'Terminal', hint: 'Opens Terminal running claude' },
  { id: 'cursor', label: 'Cursor', hint: 'Opens the folder; start the Claude panel there' },
  { id: 'vscode', label: 'VS Code', hint: 'Opens the folder; start the Claude panel there' },
] as const;

export function NewSessionButton({ compact = false, defaultCwd }: { compact?: boolean; defaultCwd?: string }) {
  const [open, setOpen] = useState(false);
  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>
        <Button variant={compact ? 'default' : 'primary'} size="md" className={compact ? '' : 'w-full'}>
          <Plus /> New session
        </Button>
      </DialogTrigger>
      {open && <NewSessionForm onDone={() => setOpen(false)} defaultCwd={defaultCwd} />}
    </Dialog>
  );
}

function NewSessionForm({ onDone, defaultCwd }: { onDone: () => void; defaultCwd?: string }) {
  const router = useRouter();
  const [recent, setRecent] = useState<Array<{ path: string; name: string }>>([]);
  const [cwd, setCwd] = useState(defaultCwd ?? '');
  const [where, setWhere] = useState<(typeof WHERE)[number]['id']>('dashboard');
  const [prompt, setPrompt] = useState('');
  const [mode, setMode] = useState('default');
  const [model, setModel] = useState('');
  const [newName, setNewName] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);

  useEffect(() => {
    api<Array<{ path: string; name: string }>>('/api/folders/recent').then((r) => {
      setRecent(r);
      if (!defaultCwd && r[0]) setCwd(r[0].path);
    });
  }, [defaultCwd]);

  const pick = async () => {
    setErr(null);
    const r = await api<{ path: string | null }>('/api/folders/pick', { method: 'POST', body: {} }).catch((e) => (setErr(e.message), null));
    if (r?.path) setCwd(r.path);
  };
  const createFolder = async () => {
    setErr(null);
    const parent = cwd ? cwd.replace(/\/[^/]+$/, '') : '';
    try {
      const r = await api<{ path: string }>('/api/folders/create', { method: 'POST', body: { parent, name: newName } });
      setCwd(r.path);
      setNewName('');
    } catch (e: any) {
      setErr(e.message);
    }
  };
  const start = async () => {
    setBusy(true);
    setErr(null);
    try {
      const r = await api<{ sessionId: string | null; note?: string }>('/api/managed', {
        method: 'POST',
        body: { cwd, prompt: prompt || null, permissionMode: mode, model: model || null, where },
      });
      if (r.note) setNote(r.note);
      else {
        onDone();
        if (r.sessionId) router.push(`/session/?id=${r.sessionId}`);
      }
    } catch (e: any) {
      setErr(e.message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <DialogContent title="New Claude Code session" description="Pick a folder and where the session should run.">
      <div className="space-y-4">
        <div>
          <label className="mb-1.5 block text-[12px] text-muted">Folder</label>
          <div className="flex gap-2">
            <Select value={recent.some((r) => r.path === cwd) ? cwd : '__custom'} onChange={(e) => e.target.value !== '__custom' && setCwd(e.target.value)}>
              {recent.map((r) => (
                <option key={r.path} value={r.path}>
                  {r.name} — {r.path}
                </option>
              ))}
              <option value="__custom">{cwd && !recent.some((r) => r.path === cwd) ? cwd : 'Other folder…'}</option>
            </Select>
            <Button onClick={pick} title="Choose with the macOS folder picker">
              <FolderOpen /> Browse
            </Button>
          </div>
          <div className="mt-2 flex gap-2">
            <Input placeholder="New folder name (created next to the selected folder)" value={newName} onChange={(e) => setNewName(e.target.value)} />
            <Button onClick={createFolder} disabled={!newName.trim()}>
              <FolderPlus /> Create
            </Button>
          </div>
        </div>

        <fieldset>
          <legend className="mb-1.5 block text-[12px] text-muted">Run in</legend>
          <div className="grid grid-cols-2 gap-2">
            {WHERE.map((w) => (
              <button
                key={w.id}
                type="button"
                onClick={() => setWhere(w.id)}
                className={cn(
                  'rounded-md border px-3 py-2 text-left transition-colors',
                  where === w.id ? 'border-accent/70 bg-accent/10' : 'border-line hover:border-line-strong',
                )}
              >
                <span className="block text-[13px] font-medium">{w.label}</span>
                <span className="block text-[11px] text-muted">{w.hint}</span>
              </button>
            ))}
          </div>
        </fieldset>

        {(where === 'dashboard' || where === 'terminal') && (
          <>
            <div>
              <label className="mb-1.5 block text-[12px] text-muted">First message (optional)</label>
              <Textarea rows={3} placeholder="e.g. Fix the login bug on the profile page" value={prompt} onChange={(e) => setPrompt(e.target.value)} />
            </div>
            <div className="grid grid-cols-2 gap-2">
              <div>
                <label className="mb-1.5 block text-[12px] text-muted">Permissions</label>
                <Select value={mode} onChange={(e) => setMode(e.target.value)}>
                  <option value="default">Ask before each action</option>
                  <option value="acceptEdits">Auto-accept file edits</option>
                  <option value="plan">Plan only (no changes)</option>
                </Select>
              </div>
              <div>
                <label className="mb-1.5 block text-[12px] text-muted">Model</label>
                <Select value={model} onChange={(e) => setModel(e.target.value)}>
                  <option value="">Your default</option>
                  <option value="opus">Opus</option>
                  <option value="sonnet">Sonnet</option>
                  <option value="haiku">Haiku</option>
                </Select>
              </div>
            </div>
            {where === 'dashboard' && mode === 'default' && (
              <p className="text-[12px] text-muted">Permission requests from this session will appear in the dashboard for you to allow or deny.</p>
            )}
          </>
        )}

        {err && <p className="rounded-md border border-st-failed/40 bg-st-failed/10 px-3 py-2 text-[13px] text-st-failed">{err}</p>}
        {note && <p className="rounded-md border border-line bg-raised px-3 py-2 text-[13px] text-ink-2">{note}</p>}

        <div className="flex justify-end gap-2 pt-1">
          <Button variant="ghost" onClick={onDone}>
            Cancel
          </Button>
          <Button variant="primary" onClick={start} disabled={busy || !cwd}>
            {busy ? 'Starting…' : where === 'dashboard' ? 'Start session' : `Open in ${WHERE.find((w) => w.id === where)!.label}`}
          </Button>
        </div>
      </div>
    </DialogContent>
  );
}
