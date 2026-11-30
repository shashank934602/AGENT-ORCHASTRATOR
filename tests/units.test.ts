// Unit tests: settings merge (S14), redaction, process classification, server security.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { tmpHome } from './helpers.ts';
import { mergeOurs, stripOurs, hookStatus, writeSettingsAtomic, readSettings, MARKER } from '../packages/collector/src/hooks/settings-merge.ts';
import { redactText, redactValue } from '../packages/shared/src/redact.ts';
import { classifyProcess, isClaudeExe } from '../packages/collector/src/process-monitor/processes.ts';
import { estimateCost, priceFor } from '../packages/shared/src/pricing.ts';

const opts = { nodePath: '/opt/homebrew/bin/node', hookPath: '/Users/me/.claude-orchestrator/bin/hook.mjs', withPermission: false };

test('S14: existing custom hooks are preserved; install is idempotent; uninstall restores original', () => {
  const original = {
    model: 'opus',
    permissions: { allow: ['Bash(ls)'] },
    hooks: {
      PreToolUse: [{ matcher: 'Bash', hooks: [{ type: 'command', command: '/usr/local/bin/my-guard.sh' }] }],
      Stop: [{ hooks: [{ type: 'command', command: 'say done' }] }],
    },
  };
  const once = mergeOurs(original, opts);
  const twice = mergeOurs(once, opts);
  assert.deepEqual(twice, once, 'idempotent');
  assert.equal(once.hooks.PreToolUse[0].hooks[0].command, '/usr/local/bin/my-guard.sh', 'user hook kept first');
  assert.equal(once.hooks.PreToolUse.length, 2);
  assert.equal(once.hooks.Stop[0].hooks[0].command, 'say done');
  assert.ok(once.hooks.Stop[1].hooks[0].command.includes(MARKER));
  assert.equal(once.hooks.Stop[1].hooks[0].async, true, 'observational hooks never block Claude');
  assert.equal(once.hooks.PermissionRequest, undefined, 'permission hook is opt-in');
  assert.deepEqual(once.model, 'opus');
  assert.deepEqual(stripOurs(once).next, original, 'uninstall restores the exact original');
  const withPerm = mergeOurs(original, { ...opts, withPermission: true });
  assert.equal(withPerm.hooks.PermissionRequest.length, 1);
  assert.equal(withPerm.hooks.PermissionRequest[0].hooks[0].async, undefined, 'permission hook must be synchronous');
});

test('S14b: atomic write + status on a real file, invalid JSON aborts', () => {
  const h = tmpHome();
  const f = path.join(h.claude, 'settings.json');
  fs.writeFileSync(f, JSON.stringify({ hooks: { Stop: [{ hooks: [{ type: 'command', command: 'echo hi' }] }] } }), { mode: 0o600 });
  writeSettingsAtomic(f, mergeOurs(readSettings(f).json, opts));
  assert.equal(fs.statSync(f).mode & 0o777, 0o600, 'file mode preserved');
  assert.equal(hookStatus(f).installed, true);
  fs.writeFileSync(f, '{ not json');
  assert.throws(() => readSettings(f));
  h.cleanup();
});

test('redaction removes common secrets', () => {
  const s = redactText('key sk-ant-api03-abcdefghijklmnop and ghp_abcdefghijklmnopqrstuvwxyz0123 and OPENAI_API_KEY=sk-1234567890abcdefghijXYZ postgres://u:hunter2@db/x');
  assert.ok(!s.includes('abcdefghijklmnop'));
  assert.ok(!s.includes('hunter2'));
  assert.ok(!s.includes('ghp_abcdefghijklmnopqrstuvwxyz0123'));
  const v = redactValue({ env: { A: 'b' }, nested: { password: 'p', ok: 'fine' } }) as any;
  assert.equal(v.env, '[REDACTED]');
  assert.equal(v.nested.password, '[REDACTED]');
  assert.equal(v.nested.ok, 'fine');
});

test('process classification: Cursor, VS Code, Desktop, Terminal ancestry', () => {
  const row = (pid: number, ppid: number, exe: string, command = exe) => ({ pid, ppid, startUtc: 'x', exe, command });
  const table = new Map([
    [1, row(1, 0, '/sbin/launchd')],
    [10, row(10, 1, '/System/Applications/Utilities/Terminal.app/Contents/MacOS/Terminal')],
    [11, row(11, 10, '/bin/zsh')],
    [12, row(12, 11, '/Users/me/.local/bin/claude', 'claude')],
    [20, row(20, 1, '/Users/me/.cursor/extensions/anthropic.claude-code-2.1.332-darwin-arm64/resources/native-binary/claude')],
    [21, row(21, 1, '/Users/me/.vscode/extensions/anthropic.claude-code-2.1.332/resources/native-binary/claude')],
    [22, row(22, 1, '/Users/me/Library/Application Support/Claude/claude-code/2.1.330/claude')],
  ]);
  assert.equal(classifyProcess(table.get(12)!, table).detail, 'Terminal');
  assert.equal(classifyProcess(table.get(20)!, table).origin, 'cursor');
  assert.equal(classifyProcess(table.get(21)!, table).origin, 'vscode');
  assert.equal(classifyProcess(table.get(22)!, table).origin, 'desktop');
  assert.equal(isClaudeExe('/Applications/Claude.app/Contents/MacOS/Claude', 'Claude'), false, 'Desktop GUI app itself is not a session');
  assert.equal(isClaudeExe('/opt/homebrew/bin/node', 'node /x/node_modules/@anthropic-ai/claude-code/cli.js'), true);
});

test('pricing: longest-prefix match and estimates', () => {
  assert.equal(priceFor('claude-opus-5-5')!.input, 4);
  assert.equal(priceFor('claude-opus-5')!.input, 5);
  assert.equal(priceFor('claude-opus-5-5[1m]')!.output, 20);
  assert.equal(priceFor('gpt-4'), null);
  assert.equal(estimateCost('claude-opus-5-5', { input: 1_000_000, output: 0, cacheRead: 0, cacheWrite5m: 0, cacheWrite1h: 0 }), 4);
});

test('server security: host, token, origin and bootstrap checks', async () => {
  const h = tmpHome();
  const { openDatabase } = await import('../packages/database/src/db.ts');
  const { Collector } = await import('../packages/collector/src/collector.ts');
  const { SessionManager } = await import('../packages/orchestrator/src/session-manager/manager.ts');
  const { buildServer } = await import('../packages/collector/src/server.ts');
  const db = openDatabase(':memory:');
  const c = new Collector(db, { root: h.projects });
  await c.start();
  const m = new SessionManager(db.raw);
  const token = 'a'.repeat(64);
  const app = await buildServer({ collector: c, manager: m, token, port: 4999 });
  const ok = { host: '127.0.0.1:4999' };
  assert.equal((await app.inject({ url: '/api/health', headers: { host: 'evil.example:4999' } })).statusCode, 403, 'DNS rebinding blocked');
  assert.equal((await app.inject({ url: '/api/sessions', headers: ok })).statusCode, 401, 'token required');
  assert.equal((await app.inject({ url: '/api/sessions', headers: { ...ok, 'x-cso-token': 'wrong'.padEnd(64, 'x') } })).statusCode, 401);
  assert.equal((await app.inject({ url: '/api/sessions', headers: { ...ok, 'x-cso-token': token } })).statusCode, 200);
  assert.equal((await app.inject({ url: '/api/bootstrap', headers: { ...ok, 'sec-fetch-site': 'cross-site' } })).statusCode, 403, 'other sites cannot fetch the token');
  const post = await app.inject({ method: 'POST', url: '/api/folders/pick', headers: { ...ok, 'x-cso-token': token, origin: 'https://evil.example' }, payload: {} });
  assert.equal(post.statusCode, 403, 'cross-origin mutation blocked');
  const bad = await app.inject({ method: 'POST', url: '/api/managed', headers: { ...ok, 'x-cso-token': token }, payload: { cwd: '/etc', where: 'dashboard' } });
  assert.equal(bad.statusCode, 403, 'cannot launch outside home');
  const stop = await app.inject({ method: 'POST', url: `/api/managed/${'0'.repeat(8)}-0000-0000-0000-000000000000/stop`, headers: { ...ok, 'x-cso-token': token }, payload: { confirm: true } });
  assert.equal(stop.statusCode, 409, 'cannot stop sessions this app does not own');
  assert.equal(JSON.stringify((await app.inject({ url: '/api/sessions', headers: { ...ok, 'x-cso-token': token } })).headers).includes('access-control-allow-origin'), false, 'no CORS');
  await app.close();
  c.stop();
  db.close();
  h.cleanup();
});
