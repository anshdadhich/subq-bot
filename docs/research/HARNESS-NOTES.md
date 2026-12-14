# Research: the existing SubQ Harness

Source: `C:\Users\ansh\Downloads\New folder (6)` (full read, read-only).
What it is: a local agentic coding harness for SubQ models. A TypeScript Node runtime, a CLI, an Electron shell and a React web workspace, speaking the OpenAI-compatible SubQ API.

## Architecture
- **Event-sourced sessions**: one append-only JSONL log per session under `~/.subq/sessions/<project>/<id>/session.jsonl` (`src/core/store.ts`). Events have dense `seq` numbers and a SHA-256 hash chain (`src/core/session.ts`, `src/core/receipts.ts`). Torn tails are truncated and interrupted turns repaired on open.
- **Derived state**: model history (`deriveModelEntries`) and UI state (`ProjectionAccumulator`) are both folds over the log (`src/core/projection.ts`). Compaction is additive: a `compaction` event shadows everything up to `replacedThroughSeq`, never rewriting history.
- **Agent loop** (`src/agent/loop.ts`): assemble request (stable prompt sections, per-step tool snapshot, `context/snapshot` event), stream the model with retries, log `assistant/message`, execute the tool batch, repeat. Step limits end with a summarize call. Context-overflow recovery compacts and retries.
- **Tool pipeline** (`src/tools/execute.ts`): `tool/call` is logged before validation; every path ends in exactly one `tool/result`. Order: parse args, hooks, permission decision, approval wait, execute raced against abort, post-hook, truncate and spill oversized output. Tools never throw.
- **Permissions** (`src/permissions/service.ts`): deny > full access > hard-danger detection > ask rules > allow rules > grants > read-only > shell risk > auto categories > ask.
- **Delegation**: subagents are real child sessions with their own logs, depth 2 and 4 concurrent (`src/agent/subagents.ts`). Background shell jobs stream output into the log (`src/jobs/manager.ts`).
- **Extensibility**: MCP stdio servers with BM25 tool search and progressive disclosure (`src/mcp/manager.ts`), plugins (`src/plugins/host.ts`), lifecycle hooks (`src/hooks/runner.ts`), SKILL.md catalog (`src/skills/registry.ts`), memory files (`src/memory/service.ts`).
- **Interfaces**: `src/server/server.ts` (HTTP + SSE), `web/src` (React 19 workspace), `src/protocol.ts` shared DTOs, `src/core/contracts.ts` service seams.

## Patterns we adopt
1. Append-only event log as the single source of truth, with dense seq and hash chain.
2. Additive compaction: summary shadows a range, history is never rewritten.
3. Exactly one logged result per tool call, on every path, including denied and aborted calls.
4. Log the call before validating arguments, so malformed input is still recorded.
5. Read-before-write with file hash freshness, and atomic multi-edit.
6. Fail-closed permission precedence with hard-danger heuristics and one-shot approval grants.
7. Context-cost engineering: middle truncation with spill files, deferred MCP schemas behind tool search, programmatic tool calling that keeps child traffic out of context, budgeted skill catalogs.
8. Subagents as first-class child sessions, depth and concurrency capped.
8. Stable prompt section ordering and a frozen tool snapshot per step for prefix caching.
10. Incremental projections shared by server and UI.

## Pitfalls to avoid
- `pendingApprovals()` returned `[]` while approvals were pending, a real bug worth not repeating: derive pending state from the log.
- README/config drift: context window, compaction trigger and default permission differed between docs and `src/core/config.ts`. Keep one source of defaults.
- Declared-but-unused events (`session/rewind`) and legacy tool names referenced in projections but never registered. No dead code.
