# Research: OpenHands SDK

Source: `OpenHands/software-agent-sdk` (MIT), cloned to `%TEMP%\opencode\openhands-sdk` and read fully.
What it is: a modular Python SDK for software-development agents, with a sandboxed workspace and an agent server.

## Architecture
- **Four packages**: `openhands-sdk` (core contracts, agent loop, conversation state, event store, tools base, workspace base, security, context/condenser), `openhands-tools` (terminal, file editor, browser, apply patch, task tracker, delegate, ask user, presets), `openhands-workspace` (Docker, Apptainer, Cloud API, remote runtime API, Kubernetes agent sandbox), `openhands-agent-server` (FastAPI REST + WebSocket service, event service, per-conversation runtimes, OpenAI-compatible gateway). Dependency direction sdk <- tools/workspace <- agent-server.
- **Event-sourced state**: frozen Pydantic events with `parent_id` tree lineage; `EventLog` stores one JSON file per event with a lock and dense index repair; `ConversationState` keeps a movable HEAD (leaf event id) and a lazily maintained `view` of the active branch. `base_state.json` is only a field snapshot; the log is the truth. Replay walks `path_to_root`.
- **Condensation as tombstones**: a `Condensation` event records forgotten event ids, an optional summary and an insertion offset. History stays append-only; "forgetting" is a projection.
- **Workspace contract**: `execute_command`, `file_upload`, `file_download`, `git_changes`, `git_diff`, lifecycle, pause/resume. LocalWorkspace runs host subprocesses; RemoteWorkspace is an httpx client to an agent server with async commands (start, poll events, stop); DockerWorkspace launches an agent-server container, waits for health, verifies the session key is enforced, then speaks HTTP to it.
- **Confirmation as state**: actions carry a security risk; a policy decides whether to confirm; if yes the conversation transitions to WAITING_FOR_CONFIRMATION without executing, and the next run executes or rejects with a durable `UserRejectObservation`. Pending actions are derived from the log.
- **Server**: REST for conversation control, event pages, bash, files, git, settings; a resumable session WebSocket with an envelope protocol (`sync`, `durable(seq, event)`, `transient`, `item_started`, `delta`, `item_aborted`), first-message auth, and backpressure that disconnects slow consumers instead of blocking.

## Patterns we adopt
1. Workspace as a small capability contract, sandbox as a swappable backend (matches our `Sandbox` interface).
2. Async command protocol over a remote workspace: start, poll events, stop. Survives disconnects and gives natural streaming and truncation points.
3. Sandbox launcher owns lifecycle: start, wait for health, verify credentials are enforced, clean up.
4. Confirmation as event-sourced state rather than a blocking prompt, with pending actions derived from the log.
5. Policy objects over booleans (`NeverConfirm`, `AlwaysConfirm`, `ConfirmRisky(threshold, confirm_unknown)`) with an explicit `UNKNOWN` risk that is incomparable, and analyzer errors defaulting to high risk.
6. Two-layer policy: risk confirmation plus hooks that can deny and leave a visible rejection observation.
7. Resumable session socket: durable events with seq cursors vs transient deltas, resume with `after_seq`.
8. Backpressure by disconnecting slow consumers, clients reconnect with a cursor.
9. First-message WebSocket auth, credentials resolved per request.
10. Run admission separate from message persistence: a semaphore for concurrent runs, explicit "retry POST /run" errors, and a per-conversation file lease with TTL.

## Pitfalls
- Autosaving state on every attribute write plus a thread-reentrant (not task-reentrant) lock is a correctness minefield: never hold the lock across an await, and keep mutation behind explicit commands.
- "Run again" as implicit confirmation is dangerous: a new user message while waiting must explicitly reject the pending action first, or it gets silently executed.
- Per-event JSON files need hole repair (seq vs dense index, stand-in error events, HEAD repair), and a raw-event WebSocket can interleave history with live traffic and wedge on slow consumers. Use seq cursors and the envelope protocol.
