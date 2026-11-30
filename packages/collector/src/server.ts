// Local API + WebSocket server. Binds 127.0.0.1 only.
//
// Security model (local-first):
//  - Host header must be 127.0.0.1:<port> or localhost:<port>  (blocks DNS rebinding)
//  - Every /api route except /api/health and /api/bootstrap needs the token
//    (x-cso-token header from the dashboard, Bearer from hook.mjs)
//  - State-changing requests with an Origin header must come from our own origin
//  - No CORS headers are ever sent, so other websites cannot read responses
//  - WebSocket: same-origin check + token as first message
import Fastify, { type FastifyInstance, type FastifyReply, type FastifyRequest } from 'fastify';
import websocket from '@fastify/websocket';
import fastifyStatic from '@fastify/static';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { and, desc, eq, gte, inArray, lte, sql } from 'drizzle-orm';
import type { WebSocket } from 'ws';
import type { Collector } from './collector.ts';
import type { SessionManager } from '../../orchestrator/src/session-manager/manager.ts';
import { schema } from '../../database/src/index.ts';
import type { Capabilities, NormalizedEvent, SessionRecord, WsMessage } from '../../shared/src/types.ts';
import { ACTIVE_STATUSES } from '../../shared/src/types.ts';
import { PRICING_NOTE } from '../../shared/src/pricing.ts';
import { oneLine, redactText, redactValue } from '../../shared/src/redact.ts';
import { isAllowedTranscriptPath } from './discovery/scan.ts';
import { shouldSkipLine, summarizeToolInput } from './transcript-watcher/parser.ts';
import { normalizeHook, type ForwardedHook } from './hooks/normalize.ts';
import { type AppSettings, DEFAULT_SETTINGS, detectClaudeBin, hookTarget, stableNodePath, writeHookRuntime } from './config.ts';
import * as actions from '../../orchestrator/src/command-dispatcher/actions.ts';
import { hookStatus } from './hooks/settings-merge.ts';

export interface ServerDeps {
  collector: Collector;
  manager: SessionManager;
  token: string;
  port: number;
}

const DASHBOARD_DIR = fileURLToPath(new URL('../../../apps/dashboard/out', import.meta.url));

export async function buildServer(d: ServerDeps): Promise<FastifyInstance> {
  const { collector, manager, token, port } = d;
  const orm = collector.db.orm;
  const app = Fastify({ logger: false, bodyLimit: 10 * 1024 * 1024 });
  const allowedHosts = new Set([`127.0.0.1:${port}`, `localhost:${port}`]);
  const allowedOrigins = new Set([`http://127.0.0.1:${port}`, `http://localhost:${port}`]);

  // ---------------------------------------------------------- settings
  let settings: AppSettings = { ...DEFAULT_SETTINGS };
  const row = collector.db.raw.prepare(`SELECT value FROM settings WHERE key='app'`).get() as { value: string } | undefined;
  if (row) {
    try {
      settings = { ...settings, ...JSON.parse(row.value) };
    } catch {}
  }
  const saveSettings = () =>
    collector.db.raw
      .prepare(`INSERT INTO settings(key, value) VALUES ('app', ?) ON CONFLICT(key) DO UPDATE SET value=excluded.value`)
      .run(JSON.stringify(settings));
  writeHookRuntime(port, token, settings);
  const claudeBin = () => detectClaudeBin(settings.claudeBin);

  // ---------------------------------------------------------- guards
  app.addHook('onRequest', async (req, reply) => {
    const host = String(req.headers.host ?? '');
    if (!allowedHosts.has(host)) return reply.code(403).send({ error: 'Forbidden host' });
    const url = req.url.split('?')[0];
    if (!url.startsWith('/api/')) return;
    if (url === '/api/health' || url === '/api/bootstrap') return;
    const bearer = String(req.headers.authorization ?? '').replace(/^Bearer\s+/i, '');
    const hdr = String(req.headers['x-cso-token'] ?? '');
    const ok = safeEq(hdr, token) || safeEq(bearer, token);
    if (!ok) return reply.code(401).send({ error: 'Unauthorized' });
    if (req.method !== 'GET') {
      const origin = req.headers.origin;
      if (origin && !allowedOrigins.has(String(origin))) return reply.code(403).send({ error: 'Forbidden origin' });
    }
  });

  await app.register(websocket);

  // ---------------------------------------------------------- realtime
  const clients = new Set<WebSocket>();
  const broadcast = (m: WsMessage) => {
    const s = JSON.stringify(m);
    for (const c of clients) if (c.readyState === 1) c.send(s);
  };
  collector.on('session', (session: SessionRecord) => broadcast({ kind: 'session_upsert', session }));
  collector.on('event', (event: NormalizedEvent) => broadcast({ kind: 'event', event }));
  manager.on('permission', (request) => {
    broadcast({ kind: 'permission', request });
    collector.markDirty(request.sessionId);
  });
  manager.on('output', (sessionId: string, line) => broadcast({ kind: 'managed_output', sessionId, line: JSON.stringify(line), ts: line.ts }));
  manager.on('state', (sessionId: string) => collector.markDirty(sessionId));

  app.get('/ws', { websocket: true }, (socket: WebSocket, req: FastifyRequest) => {
    const origin = req.headers.origin;
    if (origin && !allowedOrigins.has(String(origin))) return socket.close(1008, 'origin');
    let authed = false;
    const t = setTimeout(() => !authed && socket.close(1008, 'auth timeout'), 3000);
    socket.on('message', (buf: Buffer) => {
      if (authed) return;
      try {
        const m = JSON.parse(buf.toString());
        if (m?.auth && safeEq(String(m.auth), token)) {
          authed = true;
          clearTimeout(t);
          clients.add(socket);
          socket.send(JSON.stringify({ kind: 'hello', serverTime: Date.now() } satisfies WsMessage));
          return;
        }
      } catch {}
      socket.close(1008, 'auth');
    });
    socket.on('close', () => clients.delete(socket));
  });

  // ---------------------------------------------------------- hooks (from hook.mjs)
  app.post('/api/hooks/event', async (req) => {
    const r = await collector.ingestHook(req.body as ForwardedHook);
    return { ok: r.ok };
  });

  app.post('/api/hooks/permission', async (req, reply) => {
    const f = req.body as ForwardedHook;
    const n = normalizeHook(f);
    if (!n || n.hookName !== 'PermissionRequest') return { decision: null };
    await collector.ingestHook(f);
    const managed = manager.has(n.sessionId);
    if (!managed && !settings.remoteApproval) return { decision: null };
    const toolName = String(f.input.tool_name ?? 'tool');
    const summary = oneLine(redactText(summarizeToolInput(toolName, f.input.tool_input)), 300);
    const p = manager.requestPermission(n.sessionId, toolName, summary, settings.approvalTimeoutSec * 1000);
    // If the hook process gives up (Claude answered elsewhere / interrupted), expire the request.
    reply.raw.on('close', () => {
      if (!reply.raw.writableEnded) manager.cancel(p.id);
    });
    const r = await p.result;
    manager.audit('permission_decision', n.sessionId, { toolName, summary, decision: r.decision ?? 'timeout' }, r.decision ?? 'expired');
    return { decision: r.decision, message: r.message };
  });

  // ---------------------------------------------------------- read API
  app.get('/api/health', async () => ({ ok: true, version: '0.1.0', uptimeMs: Date.now() - collector.stats.startedAt }));
  app.get('/api/bootstrap', async (req, reply) => {
    // Only same-origin browser contexts (or non-browser local tools) may fetch the token.
    const site = req.headers['sec-fetch-site'];
    if (site && site !== 'same-origin' && site !== 'none') return reply.code(403).send({ error: 'Forbidden' });
    return { token, port };
  });

  const capabilities = (s: SessionRecord): Capabilities => {
    const managed = manager.has(s.id);
    const lim: string[] = [];
    if (!managed) {
      lim.push(
        s.origin === 'desktop'
          ? 'Claude Desktop does not expose a supported API to message, pause or stop its sessions. Use Open or Resume in Terminal.'
          : 'This session is owned by another app. Messaging, stopping and restarting are only available for sessions launched from this dashboard.',
      );
    }
    if (!settings.remoteApproval && !managed) lim.push('Dashboard approvals are off (Settings → Remote approval).');
    return {
      canResumeInTerminal: !!s.projectPath,
      canOpenFolder: !!s.projectPath,
      canSendMessage: managed,
      canStop: managed,
      canRestart: managed,
      canApprovePermissions: managed || settings.remoteApproval,
      limitations: lim,
    };
  };

  app.get('/api/sessions', async () => collector.listSessions());

  app.get('/api/sessions/:id', async (req, reply) => {
    const { id } = req.params as { id: string };
    const s = collector.getSession(id);
    if (!s) return reply.code(404).send({ error: 'Not found' });
    return {
      session: s,
      capabilities: capabilities(s),
      subagents: collector.subagentFiles(id).map(({ path: _p, ...rest }) => rest),
      managed: manager.state(id),
      permissions: manager.listPending().filter((p) => p.sessionId === id),
    };
  });

  app.get('/api/sessions/:id/events', async (req) => {
    const { id } = req.params as { id: string };
    const q = req.query as { before?: string; limit?: string };
    const limit = clamp(Number(q.limit ?? 200), 1, 1000);
    const conds = [eq(schema.events.sessionId, id)];
    if (q.before) conds.push(lte(schema.events.ts, Number(q.before)));
    const rows = await orm.select().from(schema.events).where(and(...conds)).orderBy(desc(schema.events.ts), desc(schema.events.id)).limit(limit);
    return rows.map(eventRow);
  });

  app.get('/api/sessions/:id/transcript', async (req, reply) => {
    const { id } = req.params as { id: string };
    const s = collector.getSession(id);
    if (!s || !s.transcriptPath || !isAllowedTranscriptPath(s.transcriptPath)) return reply.code(404).send({ error: 'Transcript not available' });
    const q = req.query as { limit?: string; page?: string };
    const limit = clamp(Number(q.limit ?? 300), 1, 2000);
    const items = readVisibleTranscript(s.transcriptPath);
    const page = Math.max(0, Number(q.page ?? 0));
    const end = items.length - page * limit;
    return { total: items.length, page, items: items.slice(Math.max(0, end - limit), Math.max(0, end)) };
  });

  app.get('/api/projects', async () => {
    const groups = new Map<string, SessionRecord[]>();
    for (const s of collector.listSessions()) {
      const k = s.projectPath || s.projectKey;
      if (!groups.has(k)) groups.set(k, []);
      groups.get(k)!.push(s);
    }
    return [...groups.entries()]
      .map(([projectPath, sessions]) => ({
        projectPath,
        projectName: sessions[0].projectName,
        sessions,
        activeCount: sessions.filter((s) => ACTIVE_STATUSES.includes(s.status)).length,
        lastActivityAt: sessions[0].lastActivityAt,
      }))
      .sort((a, b) => b.activeCount - a.activeCount || (b.lastActivityAt ?? 0) - (a.lastActivityAt ?? 0));
  });

  app.get('/api/overview', async () => {
    const all = collector.listSessions();
    const tokens = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 };
    let cost = 0;
    let unpriced = 0;
    for (const s of all) {
      tokens.input += s.tokens.input;
      tokens.output += s.tokens.output;
      tokens.cacheRead += s.tokens.cacheRead;
      tokens.cacheWrite += s.tokens.cacheWrite5m + s.tokens.cacheWrite1h;
      if (s.estimatedCostUsd == null) unpriced++;
      else cost += s.estimatedCostUsd;
    }
    return {
      total: all.length,
      active: all.filter((s) => ACTIVE_STATUSES.includes(s.status)).length,
      working: all.filter((s) => s.status === 'working').length,
      waiting: all.filter((s) => s.status === 'waiting_permission' || s.status === 'waiting_input').length,
      waitingPermission: all.filter((s) => s.status === 'waiting_permission').length,
      failed: all.filter((s) => s.status === 'failed').length,
      projects: new Set(all.map((s) => s.projectPath || s.projectKey)).size,
      tokens,
      estimatedCostUsd: Math.round(cost * 100) / 100,
      unpricedSessions: unpriced,
      pricingNote: PRICING_NOTE,
      hooks: hookStatus(),
      pendingPermissions: manager.listPending(),
    };
  });

  app.get('/api/activity', async (req) => {
    const q = req.query as { project?: string; session?: string; type?: string; since?: string; until?: string; limit?: string };
    const limit = clamp(Number(q.limit ?? 300), 1, 2000);
    const conds = [];
    if (q.session) conds.push(eq(schema.events.sessionId, q.session));
    if (q.project) {
      const ids = collector.listSessions().filter((s) => s.projectPath === q.project).map((s) => s.id);
      if (!ids.length) return [];
      conds.push(inArray(schema.events.sessionId, ids));
    }
    if (q.type) conds.push(inArray(schema.events.type, q.type.split(',')));
    if (q.since) conds.push(gte(schema.events.ts, Number(q.since)));
    if (q.until) conds.push(lte(schema.events.ts, Number(q.until)));
    const rows = await orm
      .select()
      .from(schema.events)
      .where(conds.length ? and(...conds) : undefined)
      .orderBy(desc(schema.events.ts), desc(schema.events.id))
      .limit(limit);
    return rows.map(eventRow);
  });

  app.get('/api/analytics', async () => {
    const all = collector.listSessions();
    const days = 30;
    const since = Date.now() - days * 86400_000;
    const daily = (await orm
      .select({
        day: sql<string>`strftime('%Y-%m-%d', ${schema.events.ts} / 1000, 'unixepoch', 'localtime')`,
        type: schema.events.type,
        n: sql<number>`count(*)`,
      })
      .from(schema.events)
      .where(gte(schema.events.ts, since))
      .groupBy(sql`1`, schema.events.type)) as Array<{ day: string; type: string; n: number }>;
    const byProject = new Map<string, { project: string; sessions: number; tokensOut: number; tokensIn: number; cost: number; failed: number }>();
    for (const s of all) {
      const k = s.projectName;
      const p = byProject.get(k) ?? { project: k, sessions: 0, tokensOut: 0, tokensIn: 0, cost: 0, failed: 0 };
      p.sessions++;
      p.tokensOut += s.tokens.output;
      p.tokensIn += s.tokens.input + s.tokens.cacheRead + s.tokens.cacheWrite5m + s.tokens.cacheWrite1h;
      p.cost += s.estimatedCostUsd ?? 0;
      if (s.status === 'failed') p.failed++;
      byProject.set(k, p);
    }
    return {
      pricingNote: PRICING_NOTE,
      sessions: all.map((s) => ({
        id: s.id,
        title: s.title,
        project: s.projectName,
        status: s.status,
        model: s.model,
        tokens: s.tokens,
        estimatedCostUsd: s.estimatedCostUsd,
        durationMs: s.createdAt && s.lastActivityAt ? s.lastActivityAt - s.createdAt : null,
        toolCalls: s.toolCalls,
        toolErrors: s.toolErrors,
      })),
      byProject: [...byProject.values()].sort((a, b) => b.cost - a.cost),
      daily,
    };
  });

  app.get('/api/permissions', async () => ({
    pending: manager.listPending(),
    recent: await orm.select().from(schema.permissionRequests).orderBy(desc(schema.permissionRequests.createdAt)).limit(100),
  }));

  app.get('/api/audit', async () => orm.select().from(schema.auditLog).orderBy(desc(schema.auditLog.id)).limit(300));

  app.get('/api/settings', async () => ({ settings, claudeBinDetected: claudeBin(), hooks: hookStatus(), hookScript: hookTarget() }));

  app.put('/api/settings', async (req) => {
    const b = (req.body ?? {}) as Partial<AppSettings>;
    const next = { ...settings };
    if (typeof b.remoteApproval === 'boolean') next.remoteApproval = b.remoteApproval;
    if (Number.isFinite(b.approvalTimeoutSec)) next.approvalTimeoutSec = clamp(Number(b.approvalTimeoutSec), 10, 600);
    if (b.defaultPermissionMode && ['default', 'acceptEdits', 'plan'].includes(b.defaultPermissionMode)) next.defaultPermissionMode = b.defaultPermissionMode;
    if (b.claudeBin === null || (typeof b.claudeBin === 'string' && path.isAbsolute(b.claudeBin))) next.claudeBin = b.claudeBin;
    if (Array.isArray(b.newFolderRoots)) next.newFolderRoots = b.newFolderRoots.filter((x) => typeof x === 'string' && path.isAbsolute(x)).slice(0, 10);
    settings = next;
    saveSettings();
    writeHookRuntime(port, token, settings);
    manager.audit('settings_update', null, settings, 'ok');
    return { settings };
  });

  // ---------------------------------------------------------- control API
  const act = async (reply: FastifyReply, action: string, sessionId: string | null, details: unknown, fn: () => Promise<unknown>) => {
    try {
      const r = await fn();
      manager.audit(action, sessionId, details, 'ok');
      if (sessionId) controlEvent(sessionId, `${action}`, details);
      return r ?? { ok: true };
    } catch (e: any) {
      manager.audit(action, sessionId, details, `error: ${e.message}`);
      return reply.code(e instanceof actions.ActionError ? e.status : 400).send({ error: e.message });
    }
  };
  const controlEvent = (sessionId: string, summary: string, detail: unknown) =>
    collector.recordEvent({
      dedupKey: `o:${crypto.randomUUID()}`,
      sessionId,
      ts: Date.now(),
      source: 'orchestrator',
      type: 'control',
      toolName: null,
      toolUseId: null,
      summary: `Dashboard: ${summary}`,
      detail: redactValue(detail ?? null, 500),
    });
  const needSession = (id: string) => {
    if (!actions.UUID.test(id)) throw new actions.ActionError('Invalid session id');
    const s = collector.getSession(id);
    if (!s) throw new actions.ActionError('Unknown session', 404);
    return s;
  };
  const needBin = () => {
    const b = claudeBin();
    if (!b) throw new actions.ActionError('Could not find the claude CLI. Set its path in Settings.', 500);
    return b;
  };

  app.post('/api/sessions/:id/open', async (req, reply) => {
    const { id } = req.params as { id: string };
    const { target } = (req.body ?? {}) as { target?: string };
    return act(reply, `open:${target}`, id, { target }, async () => {
      const s = needSession(id);
      const dir = actions.validateWorkdir(s.projectPath);
      if (target === 'folder') await actions.revealFolder(dir);
      else if (target === 'cursor' || target === 'vscode') await actions.openInEditor(dir, target);
      else if (target === 'desktop') await actions.openClaudeDesktop();
      else if (target === 'terminal') {
        if (s.status !== 'completed' && s.status !== 'disconnected' && s.status !== 'failed' && s.status !== 'unknown' && !s.managed) {
          throw new actions.ActionError('This session is still open in another app. Close it there first, or it will fork.', 409);
        }
        await actions.openInTerminal({ claudeBin: needBin(), dir, sessionId: id, resume: true });
      } else throw new actions.ActionError('Unknown open target');
      return { ok: true };
    });
  });

  app.post('/api/managed', async (req, reply) => {
    const b = (req.body ?? {}) as { cwd?: string; prompt?: string; permissionMode?: string; model?: string; where?: string };
    const where = b.where ?? 'dashboard';
    const mode = (['default', 'acceptEdits', 'plan'].includes(String(b.permissionMode)) ? b.permissionMode : settings.defaultPermissionMode) as AppSettings['defaultPermissionMode'];
    const model = typeof b.model === 'string' && /^[a-z0-9.\-\[\]]{1,60}$/i.test(b.model) ? b.model : null;
    const prompt = typeof b.prompt === 'string' ? b.prompt.slice(0, 20000) : null;
    const sessionId = crypto.randomUUID();
    return act(reply, `new_session:${where}`, sessionId, { cwd: b.cwd, where, mode, model }, async () => {
      const dir = actions.validateWorkdir(b.cwd);
      if (where === 'dashboard') {
        const st = manager.launch({ claudeBin: needBin(), cwd: dir, sessionId, resume: false, permissionMode: mode, model, settingsJson: permissionHookSettings() }, prompt);
        collector.markDirty(sessionId);
        return { sessionId, managed: st };
      }
      if (where === 'terminal') {
        await actions.openInTerminal({ claudeBin: needBin(), dir, sessionId, resume: false, prompt, permissionMode: mode });
        return { sessionId };
      }
      if (where === 'cursor' || where === 'vscode') {
        await actions.openInEditor(dir, where);
        return { sessionId: null, note: 'Folder opened. Start the Claude panel in the editor; the session will appear automatically.' };
      }
      throw new actions.ActionError('Unknown target');
    });
  });

  app.post('/api/sessions/:id/continue-here', async (req, reply) => {
    const { id } = req.params as { id: string };
    const b = (req.body ?? {}) as { permissionMode?: string };
    return act(reply, 'continue_here', id, {}, async () => {
      const s = needSession(id);
      if (manager.has(id)) throw new actions.ActionError('Already running in this dashboard', 409);
      if (ACTIVE_STATUSES.includes(s.status) || s.status === 'unknown') {
        throw new actions.ActionError('This session still has a live process in another app. Close it there first.', 409);
      }
      const dir = actions.validateWorkdir(s.projectPath);
      const mode = (['default', 'acceptEdits', 'plan'].includes(String(b.permissionMode)) ? b.permissionMode : settings.defaultPermissionMode) as AppSettings['defaultPermissionMode'];
      manager.launch({ claudeBin: needBin(), cwd: dir, sessionId: id, resume: true, permissionMode: mode, settingsJson: permissionHookSettings() });
      collector.markDirty(id);
      return { ok: true };
    });
  });

  app.post('/api/managed/:id/message', async (req, reply) => {
    const { id } = req.params as { id: string };
    const { text } = (req.body ?? {}) as { text?: string };
    return act(reply, 'send_message', id, { chars: text?.length ?? 0 }, async () => {
      if (typeof text !== 'string' || !text.trim()) throw new actions.ActionError('Message is empty');
      if (!manager.has(id)) throw new actions.ActionError('Only sessions launched from this dashboard can receive messages', 409);
      manager.send(id, text.slice(0, 20000));
      return { ok: true };
    });
  });

  app.post('/api/managed/:id/stop', async (req, reply) => {
    const { id } = req.params as { id: string };
    const { confirm } = (req.body ?? {}) as { confirm?: boolean };
    return act(reply, 'stop', id, {}, async () => {
      if (confirm !== true) throw new actions.ActionError('Stopping requires explicit confirmation');
      if (!manager.has(id)) throw new actions.ActionError('Only sessions launched from this dashboard can be stopped', 409);
      const code = await manager.stop(id);
      collector.markDirty(id);
      return { ok: true, exitCode: code };
    });
  });

  app.post('/api/managed/:id/restart', async (req, reply) => {
    const { id } = req.params as { id: string };
    const { confirm } = (req.body ?? {}) as { confirm?: boolean };
    return act(reply, 'restart', id, {}, async () => {
      if (confirm !== true) throw new actions.ActionError('Restarting requires explicit confirmation');
      const st = manager.state(id);
      if (!st) throw new actions.ActionError('Only sessions launched from this dashboard can be restarted', 409);
      if (st.running) await manager.stop(id);
      manager.launch({ claudeBin: needBin(), cwd: st.cwd, sessionId: id, resume: true, permissionMode: st.permissionMode as any, settingsJson: permissionHookSettings() });
      collector.markDirty(id);
      return { ok: true };
    });
  });

  app.post('/api/permissions/:id/decision', async (req, reply) => {
    const { id } = req.params as { id: string };
    const { decision } = (req.body ?? {}) as { decision?: string };
    return act(reply, `permission:${decision}`, null, { id }, async () => {
      if (decision !== 'allow' && decision !== 'deny') throw new actions.ActionError('decision must be allow or deny');
      return manager.decide(id, decision);
    });
  });

  app.get('/api/folders/recent', async () => {
    const seen = new Map<string, number>();
    for (const s of collector.listSessions()) {
      if (!s.projectPath || s.isScratch) continue;
      seen.set(s.projectPath, Math.max(seen.get(s.projectPath) ?? 0, s.lastActivityAt ?? 0));
    }
    return [...seen.entries()]
      .filter(([p]) => fs.existsSync(p))
      .sort((a, b) => b[1] - a[1])
      .map(([p]) => ({ path: p, name: path.basename(p) }));
  });

  app.post('/api/folders/pick', async (_req, reply) =>
    act(reply, 'pick_folder', null, {}, async () => {
      const p = await actions.pickFolder();
      return { path: p };
    }),
  );

  app.post('/api/folders/create', async (req, reply) => {
    const b = (req.body ?? {}) as { parent?: string; name?: string };
    return act(reply, 'create_folder', null, b, async () => ({ path: actions.createFolder(String(b.parent ?? ''), String(b.name ?? ''), settings.newFolderRoots) }));
  });

  // ---------------------------------------------------------- dashboard static files
  if (fs.existsSync(DASHBOARD_DIR)) {
    await app.register(fastifyStatic, { root: DASHBOARD_DIR, prefix: '/', extensions: ['html'] });
    app.setNotFoundHandler((req, reply) => {
      if (req.url.startsWith('/api/')) return reply.code(404).send({ error: 'Not found' });
      return reply.code(404).sendFile('404.html');
    });
  } else {
    app.get('/', async (_req, reply) =>
      reply.type('text/html').send('<p style="font-family:system-ui">Collector is running. Build the dashboard with <code>npm run build</code>.</p>'),
    );
  }

  function permissionHookSettings(): string | null {
    // Managed headless sessions: Claude Code denies tools that would prompt unless a
    // PermissionRequest hook answers, so we always attach ours for runs we own.
    const target = hookTarget();
    if (!fs.existsSync(target)) return null;
    const cmd = `"${stableNodePath()}" "${target}" permission --cso-hook`;
    return JSON.stringify({ hooks: { PermissionRequest: [{ hooks: [{ type: 'command', command: cmd, timeout: settings.approvalTimeoutSec + 30 }] }] } });
  }

  return app;
}

function safeEq(a: string, b: string): boolean {
  const ab = Buffer.from(a);
  const bb = Buffer.from(b);
  return ab.length === bb.length && crypto.timingSafeEqual(ab, bb);
}

function clamp(n: number, lo: number, hi: number): number {
  return Number.isFinite(n) ? Math.min(hi, Math.max(lo, n)) : lo;
}

function eventRow(r: typeof schema.events.$inferSelect) {
  let detail: unknown = null;
  if (r.detail) {
    try {
      detail = JSON.parse(r.detail);
    } catch {}
  }
  return { ...r, detail };
}

/** User-visible transcript items only: text, tool calls, tool results. Thinking is never returned. */
function readVisibleTranscript(file: string) {
  const items: Array<{ ts: number | null; role: string; kind: string; text: string; toolName?: string; isError?: boolean; agent?: boolean }> = [];
  const content = fs.readFileSync(file, 'utf8');
  const toolNames = new Map<string, string>();
  for (const line of content.split('\n')) {
    if (!line || shouldSkipLine(line)) continue;
    let o: any;
    try {
      o = JSON.parse(line);
    } catch {
      continue;
    }
    if ((o.type !== 'user' && o.type !== 'assistant') || !o.message || o.isMeta) continue;
    const ts = o.timestamp ? Date.parse(o.timestamp) : null;
    const c = o.message.content;
    if (typeof c === 'string') {
      items.push({ ts, role: o.type, kind: 'text', text: redactText(c).slice(0, 20000) });
      continue;
    }
    if (!Array.isArray(c)) continue;
    for (const b of c) {
      if (b?.type === 'text' && b.text) items.push({ ts, role: o.type, kind: 'text', text: redactText(b.text).slice(0, 20000) });
      else if (b?.type === 'tool_use') {
        toolNames.set(b.id, b.name);
        items.push({ ts, role: 'assistant', kind: 'tool_use', toolName: b.name, text: JSON.stringify(redactValue(b.input, 3000), null, 2) });
      } else if (b?.type === 'tool_result') {
        const t = typeof b.content === 'string' ? b.content : Array.isArray(b.content) ? b.content.filter((x: any) => x?.type === 'text').map((x: any) => x.text).join('\n') : '';
        items.push({ ts, role: 'tool', kind: 'tool_result', toolName: toolNames.get(b.tool_use_id), isError: b.is_error === true, text: redactText(t).slice(0, 5000) });
      } else if (b?.type === 'image') items.push({ ts, role: o.type, kind: 'text', text: '[image]' });
      // thinking / redacted_thinking: intentionally skipped
    }
  }
  return items;
}
