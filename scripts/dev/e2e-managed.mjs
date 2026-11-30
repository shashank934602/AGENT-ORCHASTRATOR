// End-to-end check of managed sessions through the real API (uses a tiny amount of Claude usage).
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
const base = 'http://127.0.0.1:4317';
const dir = path.join(os.homedir(), 'Library', 'Caches', 'claude-session-orchestrator-e2e');
fs.rmSync(dir, { recursive: true, force: true });
fs.mkdirSync(dir, { recursive: true });
const { token } = await (await fetch(`${base}/api/bootstrap`)).json();
const api = async (p, method = 'GET', body) => {
  const r = await fetch(base + p, { method, headers: { 'x-cso-token': token, ...(body ? { 'content-type': 'application/json' } : {}) }, body: body ? JSON.stringify(body) : undefined });
  return { status: r.status, json: await r.json() };
};
const t0 = Date.now();
const log = (...a) => console.log(`${((Date.now() - t0) / 1000).toFixed(1).padStart(5)}s`, ...a);
const ws = new WebSocket('ws://127.0.0.1:4317/ws');
let sid = null;
const statuses = [];
let turns = 0;
let permissionsSeen = 0;
await new Promise((r) => (ws.onopen = r));
ws.send(JSON.stringify({ auth: token }));
ws.onmessage = async (m) => {
  const d = JSON.parse(m.data);
  if (d.kind === 'session_upsert' && d.session.id === sid) {
    if (statuses.at(-1) !== d.session.status) { statuses.push(d.session.status); log('status ->', d.session.status, `(${d.session.statusConfidence})`, d.session.origin); }
  }
  if (d.kind === 'permission' && d.request.sessionId === sid && d.request.status === 'pending') {
    permissionsSeen++;
    log('permission request:', d.request.summary);
    const r = await api(`/api/permissions/${d.request.id}/decision`, 'POST', { decision: 'allow' });
    log('approved via dashboard API ->', r.status);
  }
  if (d.kind === 'managed_output' && d.sessionId === sid) {
    const l = JSON.parse(d.line);
    if (l.kind === 'result' && l.text === 'Turn finished') turns++;
    if (['assistant', 'tool', 'result', 'error', 'exit'].includes(l.kind)) log(`  [${l.kind}] ${l.text.slice(0, 80)}`);
  }
};
const start = await api('/api/managed', 'POST', { cwd: dir, prompt: 'Use the Bash tool to run exactly: touch e2e-ok.txt   Then reply with the single word DONE.', permissionMode: 'default', model: 'haiku', where: 'dashboard' });
sid = start.json.sessionId;
log('start ->', start.status, sid);
const until = async (pred, ms) => { const e = Date.now() + ms; while (!pred() && Date.now() < e) await new Promise((r) => setTimeout(r, 200)); return pred(); };
await until(() => turns >= 1, 90_000);
log('file created by approved tool call:', fs.existsSync(path.join(dir, 'e2e-ok.txt')));
const tm = Date.now();
const msg = await api(`/api/managed/${sid}/message`, 'POST', { text: 'Reply with exactly: second turn ok' });
log(`message POST took ${Date.now() - tm} ms`);
log('second message ->', msg.status);
await until(() => turns >= 2, 60_000);
const nostop = await api(`/api/managed/${sid}/stop`, 'POST', {});
log('stop without confirm ->', nostop.status, nostop.json.error);
const stop = await api(`/api/managed/${sid}/stop`, 'POST', { confirm: true });
log('stop with confirm ->', stop.status, JSON.stringify(stop.json));
await new Promise((r) => setTimeout(r, 1500));
const detail = await api(`/api/sessions/${sid}`);
log('final:', detail.json.session.status, '| managed running:', detail.json.managed?.running, '| turns:', turns, '| permissions:', permissionsSeen);
const audit = (await api('/api/audit')).json.filter((a) => a.sessionId === sid || a.action.startsWith('permission'));
log('audit:', audit.map((a) => `${a.action}=${a.result}`).join(', '));
ws.close();
fs.rmSync(dir, { recursive: true, force: true });
process.exit(0);
