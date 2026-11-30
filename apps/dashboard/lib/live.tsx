'use client';
// Live store: initial REST snapshot + WebSocket deltas, with reconnect.
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { api, getToken, type EventRow, type PermissionRequestRecord, type SessionRecord } from './api';

export interface ManagedLine {
  ts: number;
  kind: string;
  text: string;
}

interface LiveState {
  connected: boolean;
  ready: boolean;
  error: string | null;
  sessions: SessionRecord[];
  byId: Map<string, SessionRecord>;
  recent: EventRow[]; // newest first, bounded
  permissions: Map<string, PermissionRequestRecord>;
  managedOutput: Map<string, ManagedLine[]>;
  flashed: Set<string>;
  now: number;
  refresh: () => void;
}

const Ctx = createContext<LiveState | null>(null);
const RECENT_MAX = 1500;
const TAPE_WINDOW = 15 * 60_000;

export function LiveProvider({ children }: { children: ReactNode }) {
  const [byId, setById] = useState<Map<string, SessionRecord>>(new Map());
  const [recent, setRecent] = useState<EventRow[]>([]);
  const [permissions, setPermissions] = useState<Map<string, PermissionRequestRecord>>(new Map());
  const [managedOutput, setManagedOutput] = useState<Map<string, ManagedLine[]>>(new Map());
  const [connected, setConnected] = useState(false);
  const [ready, setReady] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [flashed, setFlashed] = useState<Set<string>>(new Set());
  const [now, setNow] = useState(() => Date.now());
  const wsRef = useRef<WebSocket | null>(null);
  const retry = useRef(0);
  const seq = useRef(-1);

  const load = useCallback(async () => {
    try {
      const [sessions, events, perms] = await Promise.all([
        api<SessionRecord[]>('/api/sessions'),
        api<EventRow[]>(`/api/activity?since=${Date.now() - TAPE_WINDOW}&limit=1500`),
        api<{ pending: PermissionRequestRecord[] }>('/api/permissions'),
      ]);
      setById(new Map(sessions.map((s) => [s.id, s])));
      setRecent(events);
      setPermissions(new Map(perms.pending.map((p) => [p.id, p])));
      setError(null);
      setReady(true);
    } catch (e: any) {
      setError(e.message ?? 'Could not reach the collector');
    }
  }, []);

  useEffect(() => {
    let closed = false;
    const connect = async () => {
      let token: string;
      try {
        token = await getToken();
      } catch (e: any) {
        setError(e.message);
        schedule();
        return;
      }
      const ws = new WebSocket(`${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/ws`);
      wsRef.current = ws;
      ws.onopen = () => ws.send(JSON.stringify({ auth: token }));
      ws.onmessage = (m) => {
        const d = JSON.parse(m.data);
        if (d.kind === 'hello') {
          setConnected(true);
          retry.current = 0;
          void load(); // resync after (re)connect
        } else if (d.kind === 'session_upsert') {
          const s = d.session as SessionRecord;
          setById((prev) => {
            const next = new Map(prev);
            next.set(s.id, s);
            return next;
          });
          setFlashed((prev) => new Set(prev).add(s.id));
          setTimeout(() => setFlashed((prev) => {
            const n = new Set(prev);
            n.delete(s.id);
            return n;
          }), 1200);
        } else if (d.kind === 'event') {
          const e = { ...d.event, id: seq.current-- } as EventRow;
          setRecent((prev) => [e, ...prev].slice(0, RECENT_MAX));
        } else if (d.kind === 'permission') {
          const p = d.request as PermissionRequestRecord;
          setPermissions((prev) => {
            const next = new Map(prev);
            if (p.status === 'pending') next.set(p.id, p);
            else next.delete(p.id);
            return next;
          });
        } else if (d.kind === 'managed_output') {
          const line = JSON.parse(d.line) as ManagedLine;
          setManagedOutput((prev) => {
            const next = new Map(prev);
            next.set(d.sessionId, [...(next.get(d.sessionId) ?? []), line].slice(-400));
            return next;
          });
        }
      };
      ws.onclose = () => {
        setConnected(false);
        if (!closed) schedule();
      };
    };
    const schedule = () => {
      const delay = Math.min(10_000, 500 * 2 ** retry.current++);
      setTimeout(() => !closed && void connect(), delay);
    };
    void load();
    void connect();
    const tick = setInterval(() => setNow(Date.now()), 5000);
    return () => {
      closed = true;
      clearInterval(tick);
      wsRef.current?.close();
    };
  }, [load]);

  const value = useMemo<LiveState>(() => {
    const sessions = [...byId.values()].sort((a, b) => (b.lastActivityAt ?? 0) - (a.lastActivityAt ?? 0));
    return { connected, ready, error, sessions, byId, recent, permissions, managedOutput, flashed, now, refresh: () => void load() };
  }, [connected, ready, error, byId, recent, permissions, managedOutput, flashed, now, load]);

  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export function useLive(): LiveState {
  const v = useContext(Ctx);
  if (!v) throw new Error('useLive outside LiveProvider');
  return v;
}

export { TAPE_WINDOW };
