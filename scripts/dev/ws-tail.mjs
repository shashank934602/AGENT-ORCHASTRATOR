// Dev tool: print live WebSocket messages from the local collector.
// usage: node scripts/dev/ws-tail.mjs [seconds]
const port = process.env.CSO_PORT ?? 4317;
const base = `http://127.0.0.1:${port}`;
const { token } = await (await fetch(`${base}/api/bootstrap`)).json();
const ws = new WebSocket(`ws://127.0.0.1:${port}/ws`);
const t0 = Date.now();
ws.onopen = () => ws.send(JSON.stringify({ auth: token }));
ws.onmessage = (m) => {
  const d = JSON.parse(m.data);
  const at = ((Date.now() - t0) / 1000).toFixed(1).padStart(5);
  if (d.kind === 'event') console.log(`${at}s EVENT   ${d.event.sessionId.slice(0, 8)} ${d.event.source}/${d.event.type} ${d.event.summary.slice(0, 90)}`);
  else if (d.kind === 'session_upsert') console.log(`${at}s SESSION ${d.session.id.slice(0, 8)} ${d.session.status}(${d.session.statusConfidence}) ${d.session.origin} ${(d.session.title ?? '').slice(0, 40)}`);
  else console.log(`${at}s ${d.kind}`);
};
ws.onclose = (e) => console.log('closed', e.code);
setTimeout(() => process.exit(0), Number(process.argv[2] ?? 20) * 1000);
