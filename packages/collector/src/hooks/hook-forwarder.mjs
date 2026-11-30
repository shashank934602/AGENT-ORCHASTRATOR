#!/usr/bin/env node
// Claude Session Orchestrator hook forwarder. Installed to
// ~/.claude-orchestrator/bin/hook.mjs and referenced from ~/.claude/settings.json.
//
//   node hook.mjs event       -> forward a lifecycle event (always exit 0, no stdout)
//   node hook.mjs permission  -> ask the dashboard to approve/deny (PermissionRequest)
//
// Safety: never blocks Claude Code beyond its own short timeouts, never prints
// anything unless the dashboard made an explicit decision, never forwards
// environment variables (only three app-identification hints).
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import http from 'node:http';

const MODE = process.argv[2] === 'permission' ? 'permission' : 'event';
const DATA = process.env.CSO_DATA_DIR || path.join(os.homedir(), '.claude-orchestrator');
const SPOOL = path.join(DATA, 'spool.jsonl');
const SPOOL_MAX = 20 * 1024 * 1024;

const hardExit = setTimeout(() => process.exit(0), MODE === 'permission' ? 15 * 60_000 : 4000);
hardExit.unref();

function readStdin(limit = 8 * 1024 * 1024) {
  return new Promise((resolve) => {
    const chunks = [];
    let size = 0;
    const done = () => resolve(Buffer.concat(chunks).toString('utf8'));
    process.stdin.on('data', (c) => {
      size += c.length;
      if (size <= limit) chunks.push(c);
    });
    process.stdin.on('end', done);
    process.stdin.on('error', done);
    setTimeout(done, 2000).unref();
  });
}

function shrink(v, depth = 0) {
  if (typeof v === 'string') return v.length > 8000 ? v.slice(0, 8000) + '…[truncated]' : v;
  if (depth > 5) return '[…]';
  if (Array.isArray(v)) return v.slice(0, 100).map((x) => shrink(x, depth + 1));
  if (v && typeof v === 'object') {
    const o = {};
    for (const [k, x] of Object.entries(v)) o[k] = shrink(x, depth + 1);
    return o;
  }
  return v;
}

function config() {
  try {
    return JSON.parse(fs.readFileSync(path.join(DATA, 'hook-config.json'), 'utf8'));
  } catch {
    return null;
  }
}

function spool(payload) {
  try {
    let size = 0;
    try {
      size = fs.statSync(SPOOL).size;
    } catch {}
    if (size > SPOOL_MAX) return;
    fs.mkdirSync(DATA, { recursive: true, mode: 0o700 });
    fs.appendFileSync(SPOOL, JSON.stringify(payload) + '\n', { mode: 0o600 });
  } catch {}
}

// node:http instead of fetch: the built-in fetch client was observed to stall
// for seconds on Node 26 in some environments; plain http is predictable.
function post(cfg, route, body, timeoutMs) {
  return new Promise((resolve, reject) => {
    const data = JSON.stringify(body);
    const req = http.request(
      {
        host: '127.0.0.1',
        port: cfg.port,
        path: route,
        method: 'POST',
        agent: false,
        timeout: timeoutMs,
        headers: { 'content-type': 'application/json', 'content-length': Buffer.byteLength(data), authorization: `Bearer ${cfg.token}` },
      },
      (res) => {
        const chunks = [];
        res.on('data', (c) => chunks.push(c));
        res.on('end', () => {
          if (res.statusCode !== 200) return reject(new Error(`HTTP ${res.statusCode}`));
          try {
            resolve(JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}'));
          } catch {
            resolve({});
          }
        });
      },
    );
    req.on('timeout', () => req.destroy(new Error('timeout')));
    req.on('error', reject);
    req.end(data);
  });
}

const raw = await readStdin();
let input = null;
try {
  input = JSON.parse(raw);
} catch {
  process.exit(0);
}

const payload = {
  event_id: crypto.randomUUID(),
  received_at: Date.now(),
  ppid: process.ppid,
  env_hint: {
    bundle: process.env.__CFBundleIdentifier || null,
    term: process.env.TERM_PROGRAM || null,
    cursor: !!process.env.CURSOR_TRACE_ID,
  },
  input: shrink(input),
};

const cfg = config();
if (MODE === 'event') {
  if (!cfg) {
    spool(payload);
    process.exit(0);
  }
  try {
    await post(cfg, '/api/hooks/event', payload, 1500);
  } catch {
    spool(payload);
  }
  process.exit(0);
}

// PermissionRequest: only answer when the dashboard explicitly decided.
// Any failure -> print nothing, exit 0 -> Claude Code handles the prompt itself.
if (!cfg) process.exit(0);
try {
  const waitMs = Math.max(5, Number(cfg.approvalTimeoutSec || 120)) * 1000;
  const r = await post(cfg, '/api/hooks/permission', payload, waitMs + 3000);
  if (r && (r.decision === 'allow' || r.decision === 'deny')) {
    const decision = { behavior: r.decision };
    if (r.decision === 'deny') decision.message = r.message || 'Denied from Claude Session Orchestrator dashboard';
    process.stdout.write(JSON.stringify({ hookSpecificOutput: { hookEventName: 'PermissionRequest', decision } }));
  }
} catch {}
process.exit(0);
