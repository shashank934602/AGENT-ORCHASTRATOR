# Test results

Environment: macOS (Darwin 27.2), Node 26.7.0, Claude Code 2.1.332, run on 2026-11-30.

A scenario is only marked as passing here if it was actually executed.

## Automated suite (`npm test`)

17 tests, **17 passed**. They run against fake `~/.claude` trees in a temp folder and never touch real data.

| # | Plan scenario | Test | Result |
|---|---|---|---|
| 1 | One project, three concurrent sessions | three records, same project | ✅ |
| 2 | Three projects, independent sessions | grouped per folder | ✅ |
| 3–6 | VS Code / Cursor / terminal / Desktop origin | entrypoint + hook app hint | ✅ |
| 7 | Completed session | clean finish → completed (low); SessionEnd hook → completed (high) | ✅ |
| 8 | Crashed session | hook pid gone mid-turn → failed; API error → failed | ✅ |
| 9 | Waiting for permission | permission hook → waiting; clears when the transcript moves on | ✅ |
| 10 | Collector restart with open sessions | cursors resume, no duplicate events, spooled hooks replayed | ✅ |
| 11 | New session appears automatically | surfaced by the file watcher in ~155 ms | ✅ |
| 12 | Duplicate hook events | stored once (replay + double registration) | ✅ |
| 13 | Missing / corrupted lines | corrupt lines skipped and counted, partial line waits, rotation re-reads | ✅ |
| 14 | Existing custom hooks in settings.json | kept, idempotent, uninstall restores the exact original, mode preserved, invalid JSON aborts | ✅ |
| – | Privacy and accounting | thinking never stored, usage once per message id, subagents roll up, file-edit events | ✅ |
| – | Security | Host check, token, cross-origin POST, bootstrap from other sites, no CORS, workdir outside home, cannot stop a session it doesn't own | ✅ |
| – | Redaction, process classification, pricing | unit tests | ✅ |

## Live verification on this Mac

| Check | Result |
|---|---|
| Scanner on real data | 59 sessions, 19 projects, 1.9 GB of transcripts in 3.3 s; incremental restart in ~0.1 s |
| Real Cursor sessions detected as live | pid 13172 and pid 1507 matched via the session registry with start-time check; app = Cursor (extension path) |
| Real-time push | this session's own tool call reached the WebSocket 0.2 s after it was written |
| Hooks delivered (per-run `--settings`, user settings untouched) | SessionStart, PermissionRequest, Stop, SessionEnd arrived; status went Working → Waiting for permission → Waiting for input → Completed |
| Unanswered PermissionRequest in a headless session | **Denied**: the tool did not run. That's why dashboard sessions always route approvals to the dashboard. |
| Headless session accepts follow-up messages | ✅ two turns in one process, `--session-id` honored |
| End-to-end dashboard session (API) | start → permission shown → approved via the dashboard → file created → second message (31–63 ms request) → stop refused without confirmation → stop with confirmation (exit 0) → **Completed (high)**; audit log complete |
| Hook forwarder latency | ~70 ms per event including Node startup; nothing spooled |
| `claude -p` exit time | ~0.85 s for stdin EOF, SIGINT and SIGTERM |

## Found and fixed during testing

- New sessions briefly showed **Failed** before the 3 s process poll saw them. Fix: a hook-reported pid triggers an immediate re-poll, with a grace rule.
- **Waiting for permission** didn't clear until the turn ended. Fix: it clears when the transcript progresses after the prompt.
- A session stopped from the dashboard showed **Disconnected / SDK**. Fix: managed exit state → Completed or Failed, origin = Dashboard.
- `<task-notification>` system text appeared as a "prompt". It is now stripped, and the parser version bump re-indexes old transcripts.
- Installers would have written Homebrew's versioned Node path (`…/Cellar/node/26.7.0/…`), which breaks on upgrade. Now uses `/opt/homebrew/bin/node`.
- Node 26's built-in `fetch` stalled for up to ~27 s on reused connections, even against a plain Node server; Python's client against our server was always 1–4 ms. Our server is unaffected. The hook forwarder now uses `node:http`.

## Installed and verified on this Mac (after approval)

| Check | Result |
|---|---|
| `npm run hooks:install -- --yes` against the real `~/.claude/settings.json` | ✅ preview shown, backup written, 9 async hooks added, nothing else changed |
| Hooks in an already-open Cursor session | ✅ events arrived without restarting it; status confidence rose from medium to high; nothing spooled |
| `npm run setup:macos -- --yes` (launchd) | ✅ service running, survives closing the chat; log at `~/.claude-orchestrator/logs/collector.log` |
| Fresh clone from GitHub on the same Mac (separate port and data folder) | ✅ `npm ci`, 17/17 tests, build, server started, all 67 sessions found, dashboard HTTP 200 |

## Not verified yet

- The dashboard UI was checked with headless-Chrome screenshots and through its API; clicking through every control in a browser has not been done.
- The remote-approval toggle for **interactive** Cursor or VS Code sessions: what Claude Code does when the hook doesn't answer in an interactive session wasn't tested.
- A Claude Desktop session while it is running (only historical Desktop sessions were seen).
- Windows and Linux: not supported yet (see README → Requirements).
