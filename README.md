# Claude Session Orchestrator

A local command center for every Claude Code session on this Mac. It covers sessions in VS Code, Cursor, the terminal and Claude Desktop's Code tab, plus sessions you start from the dashboard itself.

It is not another coding agent. It watches the sessions you already run, shows which ones need you, and fully controls only the sessions it launches itself.

## Requirements

- **macOS** (tested on macOS with Apple silicon). Windows and Linux are not supported yet: process detection, Finder/Terminal actions, the folder picker and start-at-login use macOS tools.
- **Node.js 24 or newer** (uses the built-in `node:sqlite` and runs TypeScript directly)
- **Claude Code** installed and signed in (`claude` on your PATH, or set its path in Settings)
- Internet access for the first `npm run build` (fonts are downloaded once)

## Quick start

```bash
npm install
npm run build        # build the dashboard (once, or after UI changes)
npm start            # collector + dashboard on http://127.0.0.1:4317
```

Open http://127.0.0.1:4317. Existing sessions appear right away and update live.

Optional:

```bash
npm run hooks:install              # preview what would change in ~/.claude/settings.json
npm run hooks:install -- --yes     # install (backs up first; your hooks are kept)
npm run setup:macos -- --yes       # run in the background at login (launchd)
npm run scan                       # one-off terminal listing of all sessions
npm test                           # 17 automated scenario tests
```

Undo: `npm run hooks:uninstall -- --yes` · `npm run setup:macos -- --remove`

## Does this cost money?

No. Everything runs locally and the dashboard itself makes no API calls.

- Sessions you start from the dashboard run your installed `claude` CLI, so they count against your Claude plan's normal usage limits (e.g. Max).
- The "Est. API cost" figures are only what the same usage would cost at Anthropic API list prices. They are not a bill.

## How it works

Every Claude Code session leaves three traces, whichever app started it. The collector reads all three:

| Source | What it gives | Delay |
|---|---|---|
| Transcripts `~/.claude/projects/<folder>/<session>.jsonl` (+ `subagents/`) | Prompts, replies, tool calls, file edits, tokens, model, branch, app (`entrypoint`) | ~0.1–0.3 s (macOS file events) |
| Hooks (optional, installed with your approval) | Exact lifecycle: started, working, **needs permission**, turn finished, ended | ~0.07 s |
| Processes (`ps`, `lsof`, Claude Code's `~/.claude/sessions/<pid>.json`) | Is it still running, which app hosts it | every 3 s |

The status engine combines these sources, using the most trustworthy one available. Every status carries its evidence and a confidence level (high, medium or low). A recently changed transcript alone never marks a session active.

```
apps/dashboard              Next.js (static export) · Tailwind · shadcn-style UI · lucide
packages/collector          discovery/ hooks/ transcript-watcher/ process-monitor/ status · Fastify API + WebSocket
packages/orchestrator       session-manager/ runtime-adapters/ command-dispatcher/
packages/database           SQLite (node:sqlite) + Drizzle (sqlite-proxy driver)
packages/shared             types, pricing, redaction, paths
scripts                     install-hooks · uninstall-hooks · setup-macos
```

Diagrams: [docs/architecture.html](docs/architecture.html) (start here), [real-time flow](docs/realtime-sequence.html), [status lifecycle](docs/session-status.html).

## What you can do with each kind of session

| Session | Watch live | Open folder / app | Resume in Terminal | Message · Stop · Restart | Approve permissions |
|---|---|---|---|---|---|
| Cursor / VS Code | ✅ | ✅ | ✅ (after closing it there) | ❌ no supported API | opt-in (Settings) |
| Claude Desktop (Code) | ✅ | ✅ opens Desktop | ✅ (after closing it there) | ❌ no supported API | opt-in (Settings) |
| Terminal | ✅ | ✅ | ✅ | ❌ | opt-in (Settings) |
| **Started from the dashboard** | ✅ | ✅ | ✅ | ✅ | ✅ always |

- **Continue here** resumes a closed session inside the dashboard, with its full history. It is blocked while another app still has the session open, because two writers would fork the conversation.
- Dashboard sessions run `claude -p --input-format stream-json`, Claude Code's supported headless streaming mode. Stopping one only ever signals the process handle the dashboard owns. Processes are never killed by name.

## Security and privacy

- Binds to `127.0.0.1` only. The `Host` header is checked, which blocks DNS rebinding.
- All API routes need a random token stored in `~/.claude-orchestrator/token` (mode 0600). No CORS headers are sent, and cross-origin changes are rejected.
- No uploads and no external services. Data stays in `~/.claude-orchestrator/` (SQLite, mode 0600).
- Claude's private reasoning (`thinking` blocks) is never read into the database or shown. Displayed text is redacted for common secret formats.
- Commands run with `execFile` and argument arrays, never shell strings built from browser input. New-session folders must exist inside your home folder, and `~/.claude` and `~/.ssh` are refused.
- Stop and restart require explicit confirmation. Every control action is written to an audit log, visible under Settings.
- The hook installer previews its changes, backs up `settings.json`, keeps other hooks and settings byte-for-byte, writes atomically and can be undone.

## Known limits

- **Cursor vs VS Code:** both write `entrypoint: claude-vscode`. Running sessions are told apart by the extension path; closed ones only if hooks recorded the app.
- **Claude Design** (in Claude Desktop) is not Claude Code and leaves no local Claude Code records, so it is not shown.
- **`~/.claude/sessions/<pid>.json`** is undocumented Claude Code state. It is read only, verified against the process start time, and never required.
- **Without hooks**, "needs permission" can't be detected exactly; status comes from transcripts and processes.
- **Unanswered approvals in headless sessions are denied.** If a dashboard session's permission request isn't answered before the timeout, Claude Code denies the action (verified).
- **Dashboard sessions stop with the collector.** They are tied to the collector process, and a restart marks them as orphaned.

See [docs/TESTING.md](docs/TESTING.md) for what was verified and how, and [ATTRIBUTION.md](ATTRIBUTION.md) for reused ideas and licenses.

## License

[MIT](LICENSE)
