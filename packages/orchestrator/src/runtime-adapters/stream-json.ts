// Managed runtime: `claude -p --input-format stream-json --output-format stream-json`.
// This is Claude Code's supported headless streaming mode (the same mode the
// VS Code / Cursor extensions drive). Verified on 2.1.332: one process accepts
// multiple user messages on stdin and keeps the session id given by --session-id.
//
// Ownership: we hold the ChildProcess handle. Stop/restart only ever signal
// this handle's pid; nothing here looks processes up by name.
import { spawn, type ChildProcess } from 'node:child_process';
import { EventEmitter } from 'node:events';
import readline from 'node:readline';

export interface LaunchSpec {
  claudeBin: string;
  cwd: string;
  sessionId: string;
  resume: boolean; // true => --resume <id>, false => --session-id <id>
  permissionMode: 'default' | 'acceptEdits' | 'plan';
  model?: string | null;
  settingsJson?: string | null; // per-run settings (e.g. PermissionRequest hook)
}

export interface OutputLine {
  ts: number;
  kind: 'init' | 'assistant' | 'tool' | 'result' | 'error' | 'stderr' | 'exit' | 'user';
  text: string;
}

const ALLOWED_ENV_DROP = /^(CSO_|CLAUDECODE$|CLAUDE_CODE_ENTRYPOINT$|CLAUDE_CODE_SSE_PORT$)/;

export class StreamJsonRuntime extends EventEmitter {
  readonly spec: LaunchSpec;
  private child: ChildProcess | null = null;
  private queue: string[] = [];
  busy = false;
  exitCode: number | null = null;
  startedAt = Date.now();
  stopping = false;

  constructor(spec: LaunchSpec) {
    super();
    this.spec = spec;
  }

  get pid(): number | null {
    return this.child?.pid ?? null;
  }

  get running(): boolean {
    return !!this.child && this.child.exitCode === null && this.child.signalCode === null;
  }

  start(): void {
    const s = this.spec;
    const args = [
      '-p',
      '--input-format', 'stream-json',
      '--output-format', 'stream-json',
      '--verbose',
      '--permission-mode', s.permissionMode,
      s.resume ? '--resume' : '--session-id', s.sessionId,
    ];
    if (s.model) args.push('--model', s.model);
    if (s.settingsJson) args.push('--settings', s.settingsJson);
    const env: NodeJS.ProcessEnv = {};
    for (const [k, v] of Object.entries(process.env)) if (!ALLOWED_ENV_DROP.test(k)) env[k] = v;
    // spawn with an argv array: no shell, no string interpolation of user input
    const child = spawn(s.claudeBin, args, { cwd: s.cwd, env, stdio: ['pipe', 'pipe', 'pipe'] });
    this.child = child;
    child.on('error', (e) => this.out('error', `Failed to start claude: ${e.message}`));
    readline.createInterface({ input: child.stdout! }).on('line', (l) => this.onLine(l));
    readline.createInterface({ input: child.stderr! }).on('line', (l) => {
      if (l.trim()) this.out('stderr', l.slice(0, 500));
    });
    child.on('exit', (code, sig) => {
      this.exitCode = code ?? (sig ? 128 : null);
      this.busy = false;
      this.out('exit', `Process exited (${sig ?? code})`);
      this.emit('exit', this.exitCode);
    });
  }

  private onLine(line: string): void {
    let o: any;
    try {
      o = JSON.parse(line);
    } catch {
      return;
    }
    if (o.type === 'system' && o.subtype === 'init') {
      this.out('init', `Session ready · ${o.model ?? ''} · ${o.permissionMode ?? ''}`);
    } else if (o.type === 'assistant') {
      this.busy = true;
      for (const b of o.message?.content ?? []) {
        if (b.type === 'text' && b.text?.trim()) this.out('assistant', b.text.slice(0, 2000));
        else if (b.type === 'tool_use') this.out('tool', `${b.name}`);
      }
      this.emit('state');
    } else if (o.type === 'result') {
      this.busy = false;
      this.out(o.is_error ? 'error' : 'result', o.is_error ? String(o.result ?? o.subtype ?? 'error') : 'Turn finished');
      this.emit('state');
      this.drain();
    }
  }

  private out(kind: OutputLine['kind'], text: string): void {
    this.emit('output', { ts: Date.now(), kind, text } satisfies OutputLine);
  }

  /** Queue a user message; delivered when the current turn finishes. */
  send(text: string): void {
    this.queue.push(text);
    this.drain();
  }

  private drain(): void {
    if (this.busy || !this.running || !this.queue.length) return;
    const text = this.queue.shift()!;
    const msg = { type: 'user', message: { role: 'user', content: [{ type: 'text', text }] } };
    this.busy = true;
    this.emit('state');
    this.child!.stdin!.write(JSON.stringify(msg) + '\n');
  }

  /** Graceful stop: close stdin + SIGINT, escalate to SIGTERM then SIGKILL. */
  async stop(): Promise<number | null> {
    if (!this.child || !this.running) return this.exitCode;
    this.stopping = true;
    const child = this.child;
    const exited = new Promise<void>((r) => child.once('exit', () => r()));
    try {
      child.stdin?.end();
    } catch {}
    child.kill('SIGINT');
    const wait = (ms: number) => Promise.race([exited.then(() => true), new Promise<boolean>((r) => setTimeout(() => r(false), ms))]);
    if (!(await wait(5000))) {
      child.kill('SIGTERM');
      if (!(await wait(5000))) child.kill('SIGKILL');
    }
    await exited;
    return this.exitCode;
  }
}
