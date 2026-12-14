# Target: SubQ Bot

## One sentence

A personal agent product where every bot has its own computer, and the person stays in charge: the bot acts through typed tools, risky actions wait for a human yes, the person can watch, stop, or take the mouse at any moment, and every bot remembers its own past.

## What "done" means

- **Its own computer.** A sandbox behind one contract with swappable backends (host local on Windows today, containers or cloud later), where shell, files, a real browser and a desktop are all actions inside that computer, never on the person's machine by accident.
- **A brain.** SubQ Savant plans, SubQ Snap makes cheap per-step decisions, in an observe-decide-act loop over an event-sourced session log.
- **Browser-first.** The browser is the primary computer surface: accessibility-first observation with stable refs, actions validated immediately before they run (visible, enabled, in viewport, not covered), event-based settling instead of sleeps, and an honest outcome line after every action.
- **Safe by construction.** Fail-closed tool pipeline, exactly one logged result per call, approvals with explicit risk levels and unknown-is-risky, secrets never in prompts, logs or transcripts.
- **Live view and take-control.** The person can watch the stream, stop a turn, and take the controls as an expiring lease; the bot is refused, never queued, while a person holds them.
- **Memory.** Per-bot notes that survive across chats, redacted before they are stored.
- **Extras.** Vault, routines, rooms.

## Non-negotiables

- Never delete or modify anything outside the working folder.
- No Docker in this environment; the host-local sandbox is the default.
- TypeScript strict ESM, no comments in code, no copied code, no secrets in the repo.
- Every phase ends with a passing check before it is reported.

## Current state and known gaps

Built and verified: sandbox, tools (shell, files, browser, computer, MCP server), agent loop with compaction and step limits, approvals, HTTP/SSE server, chat UI, take-control lease, memory, vault, routines, rooms. 18 tests pass, tools smoke passes, server boots.

Gaps against the target, in priority order:

1. Browser refs are positional indexes that renumber on every snapshot; they should be stable per element with new-element markers.
2. No event-based settling and no outcome line (`navigated to` / `page changed` / `no change`) after actions.
3. Occlusion is detected but not diagnosed or retried at another point; typing is not verified; no select or drag.
4. No batch actions with pre-validation.
5. No delivery turn near the step budget.
6. Take-control lease is a plain holder string, not an opaque id with owned/acquired semantics.
7. Tool output is logged unmasked; held secrets need masking at the boundary.
8. Desktop is the browser page's screen, not a real desktop sandbox.
