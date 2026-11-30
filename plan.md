# Build: AI Session Orchestrator — Unified Claude Session Command Center

Act as a senior software architect and full-stack engineer. Your task is to build a local-first AI Session Orchestrator for macOS.

## 1. Product Vision

I use Claude Code across multiple environments:

- VS Code / Cursor IDE.
- Multiple project folders.
- Multiple Claude Code sessions inside the same project.
- Claude Desktop's Code tab.
- Multiple simultaneous development workflows.

My problem is that I have to switch between applications, IDE windows, terminals and projects to understand what every Claude session is doing.

I want one centralized dashboard that automatically discovers, monitors, organizes and controls all my existing Claude Code sessions.

**Important:** Do not build another AI coding agent. Build a control center for the AI sessions that already exist.

## 2. Research and Existing Repository Integration

Before implementing anything, inspect these repositories:

1. https://github.com/bruceyxli/claude-code-monitor
2. https://github.com/Stargx/claude-code-dashboard
3. https://github.com/doctly/switchboard
4. https://github.com/smtg-ai/claude-squad

Start with `claude-code-monitor`.

Study its:
- Session discovery mechanism.
- Claude Code hooks.
- Event handling.
- WebSocket architecture.
- Session storage.
- Permission handling.
- Process monitoring.

Do not blindly copy entire repositories.

Reuse compatible components where their licenses permit. Preserve copyright and license notices. Document which components are reused, modified or independently implemented.

Verify that the repositories actually exist, their current APIs, dependencies and licenses before integration. Do not assume that features described in older documentation still work.

## 3. Primary Requirements

### A. Automatic Session Discovery

Automatically discover existing Claude Code sessions from:

`~/.claude/projects/`

Identify:

- Session ID.
- Project name.
- Project directory.
- Transcript location.
- Last activity.
- Session creation time.
- Git branch, when available.
- Application origin, when reliably detectable.
- Running process information, where available.

Requirements:

- Discover sessions across all project folders.
- Identify multiple sessions belonging to the same project.
- Detect sessions started from VS Code.
- Detect sessions started from Cursor.
- Detect sessions started from terminals.
- Detect sessions started from Claude Desktop's Code environment when their records are available.
- Support historical and currently running sessions.
- Automatically detect newly created sessions.
- Avoid duplicate session records.

Use stable session IDs as the primary session identity.

Do not assume that every transcript corresponds to a currently running session.

### B. Claude Code Hook Integration

Use official Claude Code lifecycle hooks.

Relevant events:

- SessionStart
- UserPromptSubmit
- PreToolUse
- PostToolUse
- Stop
- SessionEnd
- Notification
- PermissionRequest, where supported

Configure user-level hooks through:

`~/.claude/settings.json`

Requirements:

- Back up existing configuration before modifying it.
- Never overwrite existing user hooks.
- Merge configurations safely.
- Make installation idempotent.
- Provide an uninstall mechanism.
- Parse hook JSON from stdin.
- Forward structured events to the local collector.
- Handle collector downtime without breaking Claude Code workflows.
- Never block normal Claude Code execution unnecessarily.

Store hook events in a normalized event format.

### C. Live Session Monitoring

Create a real-time monitoring system using WebSockets.

Display:

- User prompts.
- Assistant responses.
- Tool calls.
- Tool names.
- Tool execution status.
- File modifications when observable.
- Errors.
- Permission requests.
- Session lifecycle events.
- Current activity.
- Last activity timestamp.

Read existing JSONL transcripts incrementally.

Handle file rotation, incomplete lines, large files and duplicate events.

Do not expose private reasoning or hidden chain-of-thought. Display user-visible conversation content, tool activity and concise activity summaries only.

### D. Session Status Detection

Support these statuses:

- Running.
- Working.
- Waiting for permission.
- Waiting for user input.
- Idle.
- Completed.
- Failed.
- Disconnected.
- Unknown.

Use lifecycle events, process information and transcript activity together.

Do not infer an active process solely from recent transcript modification.

Use an explicit confidence or evidence field where status cannot be determined reliably.

## 4. Claude Desktop Integration

My Claude Desktop usage is specifically the Code environment.

Integrate Claude Desktop-created Claude Code sessions through the shared Claude Code session discovery and lifecycle mechanisms.

Requirements:

- Discover Desktop-created session transcripts.
- Group them by project.
- Display their activity.
- Identify Desktop as the origin when reliable.
- Avoid depending on undocumented private application APIs.
- Do not assume that Desktop's internal UI controls are exposed through Claude Code hooks.

If a session cannot be controlled through a supported API, clearly indicate that limitation and provide an option to open or resume the session using its supported workflow.

## 5. Session Management and Controls

Create a session management system.

Required actions:

- Open session.
- Resume session.
- Start new session.
- Stop managed session.
- Restart managed session.
- Send an instruction to a managed session.
- View session transcript.
- View session events.
- Approve or reject supported permission requests.
- Group sessions by project.

Important distinction:

Existing IDE/Desktop sessions and sessions launched by our application have different control capabilities.

Do not claim that an existing GUI session can be paused or messaged unless a supported mechanism actually performs that action.

Build a managed runtime using PTY/tmux or another appropriate supported approach for sessions launched by our application.

Never kill arbitrary Claude processes based only on a matching process name.

Implement safe process ownership and control.

## 6. Dashboard UI

Build a premium, minimal, professional developer dashboard.

Design references:

- Linear.
- Vercel.
- Raycast.
- Modern developer observability tools.

Avoid overly bright colors, excessive gradients, unnecessary animations and clutter.

Use dark mode as the primary theme.

### Main Navigation

- Overview
- All Sessions
- Projects
- Activity
- Analytics
- Settings

### Overview Page

Show:

- Total discovered sessions.
- Active sessions.
- Waiting sessions.
- Failed sessions.
- Number of projects.
- Total token consumption, when available.
- Estimated cost, when available.

### All Sessions Page

Create a searchable and filterable session list.

Each session should show:

- Session name or ID.
- Project.
- Application origin.
- Model, when available.
- Current status.
- Current activity.
- Last activity.
- Runtime duration.

Provide actions appropriate to the session's capabilities.

### Projects Page

Group sessions by project folder.

For example:

Project: E-commerce
- Claude Session 01
- Claude Session 02
- Claude Session 03

Project: Admin Dashboard
- Claude Session 04
- Claude Session 05

Project: Research
- Claude Session 06

Allow expanding and collapsing projects.

### Session Detail Page

Provide:

- Session metadata.
- Live activity stream.
- Conversation transcript.
- Tool calls.
- Tool results.
- Errors.
- Execution timeline.
- Token usage.
- Session controls.
- Open project folder.
- Resume session.

### Activity Page

Provide a chronological feed of events from all sessions.

Allow filtering by project, session, event type and date.

### Analytics Page

Display:

- Token usage by session.
- Cost by session.
- Usage by project.
- Execution duration.
- Failed sessions.
- Activity trends.

Only display metrics supported by available source data. Clearly distinguish estimates from measured values.

## 7. Technical Architecture

Use the following stack unless repository inspection reveals a compelling compatibility issue.

Frontend:
- Next.js.
- React.
- TypeScript.
- Tailwind CSS.
- shadcn/ui.
- Lucide icons.

Backend:
- Node.js.
- TypeScript.
- Fastify.
- Socket.IO or native WebSockets.

Storage:
- SQLite.
- Drizzle ORM.

Local integration:
- Claude Code hooks.
- Filesystem watcher.
- Process monitoring.
- PTY integration for managed sessions.
- macOS launchd for background service management.

Architecture:

apps/
  dashboard/

packages/
  collector/
    discovery/
    hooks/
    transcript-watcher/
    process-monitor/

  orchestrator/
    session-manager/
    runtime-adapters/
    command-dispatcher/

  database/

  shared/

scripts/
  install-hooks.ts
  uninstall-hooks.ts
  setup-macos.ts

## 8. Security and Privacy

This is a local-first application.

Requirements:

- Run the collector locally.
- No external server required.
- No automatic transcript uploads.
- Protect local APIs against unauthorized requests.
- Restrict filesystem access.
- Never expose API keys or environment variables in the dashboard.
- Redact secrets from displayed tool output where possible.
- Require explicit permission for destructive operations.
- Use safe command execution.
- Avoid executing arbitrary commands from browser input.
- Make all session controls auditable.

## 9. Implementation Strategy

Implement in milestones.

### Milestone 1: Discovery Engine

Build a standalone scanner.

It should:
- Scan ~/.claude/projects/.
- Identify projects.
- Identify session IDs.
- Read transcript metadata.
- Identify running processes.
- Avoid duplicate sessions.
- Return normalized session records.

Test with multiple sessions in the same folder and different folders.

### Milestone 2: Hook Collector

- Configure Claude Code hooks.
- Capture lifecycle events.
- Send events to local backend.
- Handle collector downtime.
- Verify that normal Claude Code execution is unaffected.

### Milestone 3: Real-Time Dashboard

- Build Next.js UI.
- Connect WebSocket.
- Display discovered sessions.
- Group sessions by project.
- Show live events.
- Add filtering and search.

### Milestone 4: Session Detail and Controls

- View transcripts.
- Open original sessions.
- Resume sessions.
- Launch managed sessions.
- Send instructions to managed sessions.
- Stop managed sessions safely.

### Milestone 5: Analytics and Advanced Orchestration

- Token analytics.
- Cost tracking.
- Session history.
- Project-level analytics.
- Multi-session controls.
- Notifications.
- Permission management.

## 10. Testing Requirements

Create test scenarios for:

1. One project with three concurrent Claude Code sessions.
2. Three different projects with independent sessions.
3. Claude Code launched from VS Code.
4. Claude Code launched from Cursor.
5. Claude Code launched from a terminal.
6. Claude Code launched from Claude Desktop.
7. A completed session.
8. A crashed session.
9. A session waiting for permission.
10. A collector restart while sessions remain open.
11. A newly created session appearing automatically.
12. Duplicate hook events.
13. Missing or corrupted transcript lines.
14. Existing custom hooks in ~/.claude/settings.json.

Never mark a test as passed without actually executing it.

## 11. Working Instructions

Before coding:

1. Inspect the existing working directory.
2. Inspect the referenced repositories.
3. Check current Claude Code documentation.
4. Understand the current session file structure.
5. Produce a short architecture and integration report.
6. Identify compatibility issues.

Then start implementing Milestone 1.

Do not stop after producing a plan.

Build working code, run tests, fix errors and document the results.

Do not overwrite existing user configuration without creating a backup and preserving its contents.

Do not install hooks automatically without explaining what will change and requesting approval.

## 12. Final Acceptance Criteria

The first usable version must satisfy these conditions:

- One local dashboard starts successfully.
- Existing Claude Code sessions are discovered automatically.
- Multiple sessions in one project are shown separately.
- Sessions across multiple project folders are grouped correctly.
- Claude Desktop Code sessions are discovered when their local records are available.
- Session activity updates in near real time.
- Historical sessions are distinguishable from active sessions.
- Session details and transcripts can be inspected.
- The application does not interfere with existing Claude Code workflows.

The final product should feel like a centralized mission control system for all my AI coding sessions.

**Start with repository research and Milestone 1. Implement incrementally. Do not build fake UI data or pretend unsupported controls work.**
