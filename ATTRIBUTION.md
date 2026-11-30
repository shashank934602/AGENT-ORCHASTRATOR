# Attribution and reuse

All code in this repository was written for this project. No files were copied from the repositories below. Where an idea or approach was adapted, it is noted here and in a comment at the place it is used.

The repositories were inspected on 2026-11-30, by reading their source only (nothing was installed or run).

| Repository | License | Status | Used for |
|---|---|---|---|
| [bruceyxli/claude-code-monitor](https://github.com/bruceyxli/claude-code-monitor) | MIT | Ideas adapted | Marker-based idempotent hook install/uninstall; the forwarder that always exits 0 and polls for a decision. We use `PermissionRequest` instead of intercepting every `PreToolUse`. We fixed its seconds-vs-milliseconds timeout bug, its listening on 0.0.0.0, and its missing backup. |
| [Stargx/claude-code-dashboard](https://github.com/Stargx/claude-code-dashboard) | MIT | Idea adapted | Counting token usage once per `message.id`, because Claude Code repeats `usage` on every content-block line (`packages/collector/src/transcript-watcher/parser.ts`). Folding subagent transcripts into the parent session. |
| [doctly/switchboard](https://github.com/doctly/switchboard) | MIT | Idea adapted | Reading transcripts in chunks without consuming a partial trailing line, and detecting replaced files by inode plus a hash of the first 4 KB (`transcript-watcher/tail.ts`). Assigning `--session-id` up front for launched sessions. |
| [smtg-ai/claude-squad](https://github.com/smtg-ai/claude-squad) | AGPL-3.0 | Studied only, no code | Its tmux and git-worktree approach to managed sessions was reviewed. We use Claude Code's headless stream-json mode instead. No code was used, so the AGPL does not apply to this project. |

MIT notices: the adapted ideas are reimplemented and share no code. If you later copy code from the MIT repositories, include their copyright notice and license text.

## Third-party packages

Installed from npm, each under its own license: Next.js, React, Tailwind CSS, Radix UI, lucide-react, class-variance-authority, clsx, tailwind-merge, Fastify, @fastify/websocket, @fastify/static and Drizzle ORM (sqlite-proxy driver). SQLite is Node's built-in `node:sqlite`. Fonts are Hanken Grotesk and JetBrains Mono (SIL Open Font License), self-hosted by `next/font`.
