# Research: dusk.bot

Source: `DuskBotAI/duskbot` (https://github.com/DuskBotAI/duskbot), cloned to `%TEMP%\opencode\duskbot` and read fully. License: PolyForm Noncommercial. We learn patterns only, never copy code.
What it is: a Grok-bot alternative. An Electron + React desktop app talking to a local Node server (`127.0.0.1:8799`). Bots are chats; each bot has a folder, memory and its own computer.

## Architecture
- **Computer as an MCP server**: the CUA driver exposes `click`, `type_text`, `press_key`, `screenshot`, `get_accessibility_tree`, `scroll`, `drag` and more as MCP tools (`server/computer-tool-list.ts`). The host only decides which computer, whether the bot may act, and injects the descriptor.
- **Computer providers**: host desktop (`server/desktop-computer.ts`, driver spawned by Electron so OS permissions attribute correctly), local Docker VM (`server/container-computer.ts`, Cua/bot-desktop images, noVNC), VPS container over SSH + Docker (`server/vps-computer.ts`), dusk cloud (`apps/cloud-service`), and remote Mac control (`server/mac-control/`, sealed jobs).
- **Browser-first**: a real Chrome over CDP (`server/browser/`), backends `local`, `my-chrome` (tabs it opened only), `cdp-url`. Tools are ref-based accessibility snapshots plus batch calls. Desktop driver only for apps without an API.
- **Engines**: sign-in CLIs (Claude Code, Codex, ACP agents like Grok) run their own loop as child processes; API-key models run in dusk bot's own loop (`server/drivers/openai-chat.ts`, used by the Grok API driver). Per-turn MCP mount (`server/drivers/turn-mcp.ts`) with capability bearer tokens and `/api/internal/*` tool routes.
- **Take-control as a lease** (`server/computer-control.ts`): a person's hold has a heartbeat; bot actions are refused, never queued, while held; silence expires after 65s; only a person takes or releases.
- **Approvals**: `ask < edits < auto < full < custom` (`shared/approval-mode.ts`), default Full, per bot and per thread, inherited across handoffs.
- **Vault**: encrypted saved logins and secrets, never visible to the model (`server/secret-vault.ts`, `server/login-store.ts`).
- **Memory**: per-bot `MEMORY.md` plus topic files, embeddings and fused recall (`server/memory-*.ts`).
- **Rooms and job runtime**: multi-bot rooms with a leader handing out tasks; assignments persist across restarts (`server/runtime/`, `docs/runtime-contract.md`).
- **Routines**: once/daily/interval/cron plus webhooks and app events, catch-up up to 12h (`server/routines.ts`).

## Patterns we adopt
1. One computer tool contract across all providers: the driver owns action semantics and safety, the host decides access.
2. Spawn the desktop driver from the GUI process that owns OS permissions, then hand the server a descriptor over private IPC, never a readable grant file.
3. Browser-first with ref-based snapshots (`e12`) and batch actions, desktop only when there is no API.
4. Take-control as an in-memory lease with heartbeat and expiry, refusing bot input instead of queueing it.
5. Approval levels that map onto each engine's own permission modes, and settle pending approvals when the level changes.
6. Secrets through a broker or masked holds; values never enter prompts, logs or transcripts.
7. Live view as a separate bounded protocol: only frames, tabs and status to the viewer, with acknowledged frame windows that drop stale frames.
8. Per-turn MCP mounts with scoped bearer tokens rather than a long-lived god token.

## How they keep it fast
- Stable/volatile system prompt split so the cached prefix stays byte-identical (`server/drivers/prompt-split.ts`).
- Resume the engine's native session and hand it only unseen messages (`server/delta-context.ts`).
- Cheap-model routing for simple turns (`server/turn-route.ts`).
- Event-driven timers, lazy computer claims, screen pollers only while a turn runs.
- Bounded tool output via result budgets and spill files.

## Pitfalls documented in their code
- A queued click during a person takeover lands on whatever is under it later: refuse instead.
- Chrome 136+ ignores `--remote-debugging-port` on the default profile: drive the user's Chrome via extension only.
- Google OAuth refuses embedded webviews: route those flows to a real browser.
- A "read-only" MCP hint is not authorization; only explicit grants count.
- A Local VM must never fall through to host CUA and click on the user's real machine.
- Windows needs paced typing and click confirmation.
