// Client for the local collector API (same origin). The token is fetched from
// /api/bootstrap, which only answers same-origin requests.
import type { SessionRecord, NormalizedEvent, Capabilities, PermissionRequestRecord } from '../../../packages/shared/src/types.ts';

export type { SessionRecord, NormalizedEvent, Capabilities, PermissionRequestRecord };

let tokenPromise: Promise<string> | null = null;

export function getToken(): Promise<string> {
  if (!tokenPromise) {
    tokenPromise = fetch('/api/bootstrap', { credentials: 'same-origin' })
      .then((r) => {
        if (!r.ok) throw new Error('Collector refused the dashboard token request');
        return r.json();
      })
      .then((j) => j.token as string)
      .catch((e) => {
        tokenPromise = null;
        throw e;
      });
  }
  return tokenPromise;
}

export class ApiError extends Error {
  status: number;
  constructor(msg: string, status: number) {
    super(msg);
    this.status = status;
  }
}

export async function api<T = unknown>(path: string, init: { method?: string; body?: unknown } = {}): Promise<T> {
  const token = await getToken();
  const res = await fetch(path, {
    method: init.method ?? 'GET',
    headers: { 'x-cso-token': token, ...(init.body !== undefined ? { 'content-type': 'application/json' } : {}) },
    body: init.body !== undefined ? JSON.stringify(init.body) : undefined,
  });
  const json = await res.json().catch(() => ({}));
  if (!res.ok) throw new ApiError((json as any)?.error ?? `Request failed (${res.status})`, res.status);
  return json as T;
}

export interface EventRow extends Omit<NormalizedEvent, 'detail'> {
  id: number;
  detail: any;
}

export interface SessionDetail {
  session: SessionRecord;
  capabilities: Capabilities;
  subagents: Array<{ agentId: string; toolCalls: number; lastActivityAt: number | null; tokensOut: number; summary: string | null }>;
  managed: null | {
    sessionId: string;
    pid: number | null;
    running: boolean;
    busy: boolean;
    cwd: string;
    permissionMode: string;
    startedAt: number;
    exitCode: number | null;
    output: Array<{ ts: number; kind: string; text: string }>;
  };
  permissions: PermissionRequestRecord[];
}

export interface Overview {
  total: number;
  active: number;
  working: number;
  waiting: number;
  waitingPermission: number;
  failed: number;
  projects: number;
  tokens: { input: number; output: number; cacheRead: number; cacheWrite: number };
  estimatedCostUsd: number;
  unpricedSessions: number;
  pricingNote: string;
  hooks: { installed: boolean; events: string[]; permission: boolean; error?: string };
  pendingPermissions: PermissionRequestRecord[];
}
