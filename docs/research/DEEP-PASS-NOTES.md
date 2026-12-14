# Research: deep pass (SubQ Harness, dusk.bot, browser-use, OpenHands)

A second, deeper read of the reference codebases. Read-only. Patterns only, no code copied.

## SubQ Harness (`New folder (6)`)

Architecture: event log as the only truth, everything else derived. `Session` appends immutable, seq-numbered events; model context, UI state and summaries are pure functions of the log.

Patterns adopted in SubQ Bot:

1. Additive compaction by shadowing: a `compaction` event with `replacedThroughSeq` hides a prefix, history is never rewritten.
2. Log the call before dispatch and make one function the sole writer of the result, so exactly-one-result holds by construction.
3. Abort as a race (`raceAbort`), not a cooperative check: a tool that ignores the signal cannot hold the turn.
4. Crash recovery as log repair: torn JSONL tails truncated, unanswered calls get synthetic results.
5. SSE: subscribe before replaying, buffer while replaying, dedupe with a high-water mark; droppable live frames under backpressure.
6. Approvals as deferreds settled deterministically: timeout, abort and no-channel all resolve to denied, never hang.
7. Layered permission policy with a documented order: deny, full, hard danger, ask, allow, grant, read-only, risk heuristics.
8. Per-step tool snapshots so tools cannot change mid-step.
9. Delivery turn at the step limit with tools withheld.
10. Contracts-first composition root.

Pitfalls to avoid:

- `full` mode returns allow before hard-danger checks run, so `rm -rf /` is auto-approved in full. Hard danger must stay ahead of the level shortcut.
- Parsing a context window out of a provider error string and storing it in shared config permanently shrinks the budget for the process.
- Background compaction racing live tool results can omit the step's output from the summary, and `.catch(() => false)` hides it.

## dusk.bot

The computer is an MCP server, and every provider (host desktop, container VM, VPS, cloud) is the same driver behind an MCP stdio bridge. The engine never knows where the desktop runs.

Patterns adopted:

1. Gate at the protocol boundary, serialized on a promise queue so approvals never reorder.
2. Stable, generation-scoped refs: a ref-to-node table with invalidation on navigation, plus new-element markers.
3. Actionability loop before input: scroll, require the geometry to be stable for a frame, hit-test, diagnose the coverer, try a visible sub-point.
4. Pre-validate a whole batch, then execute with a shared deadline, appending a snapshot after failure.
5. Human control as an opaque, expiring, heartbeated lease: idempotent take, owned/acquired in the answer, the lease id never in snapshots.
6. Refuse, never queue, while a person holds the machine, and never perform a call that waited past its window.
7. Secrets as references, not values, with scrubbers registered at every text boundary.
8. Observation dedupe by canonical frame hash.
9. Memory recall with rank fusion and a trust filter.

Pitfalls to avoid:

- A timeout is not an abort: a timed-out call may still be running, so "unknown" must be a first-class state.
- Post-click verification failures look like "nothing happened" and provoke double clicks.
- MCP servers bloat context and duplicate results (text plus structuredContent); budget output at the proxy.

## browser-use

AX-tree-first observation over CDP with a persistent Python REPL.

Patterns adopted:

1. Visibility probe to drop text the AX tree reports but the user cannot see (`opacity:0` banners).
2. Head/tail truncation with an actionable cut marker.
3. Precise pre-flight occlusion errors naming the covering element.
4. Outcome lines: `navigated to`, `page changed`, `no change`, from a document identity token and a mutation counter.
5. Event-based settle: readyState plus mutation quiet window plus in-flight network, long requests exempt.
6. `insertText` for bulk, a real key event for the last character, then read-back verification.
7. Projection-based compaction accepted only if the request actually shrinks.
8. Batched image pruning keyed on prompt-cache stability.
9. Delivery turn at 90% of the budget with tool restriction, plus one repair turn.

Pitfalls to avoid:

- Handles expire on navigation; re-observe instead of caching across steps.
- Settle is a heuristic, not a guarantee; decide from a fresh observation.
- Any history rewrite invalidates the provider prompt cache from that point.
- Coordinates are viewport coordinates; iframe offsets must be accumulated.

## OpenHands SDK

Focused pass over the security, event log, condenser, workspace and secret registry code.

- Confirmation as event-sourced state: risk is an enum with an incomparable UNKNOWN, a policy object decides (`should_confirm(risk)`), the agent enters a waiting state, and pending actions are derived from the log by matching recorded outcomes, never stored as a flag.
- The verdict is logged even when it does not gate, so "why did this action run" is answerable from the log.
- A single append chokepoint stamps the event tree and advances HEAD; replay walks back to the root with cycle protection.
- Torn logs degrade instead of failing: lost parents are bridged, holes are indexed past, HEAD is repaired and persisted, each missing id warns once.
- Condensation is an additive event (forgotten ids plus an optional summary at an offset) applied to a derived view; the log is never rewritten, and the view is cut so pending tool calls are never condensed away.
- Workspace contract: `execute_command`, `file_upload`, `file_download`, `git_changes`, `git_diff`, plus lifecycle and cost accounting. One contract, many backends.
- Secret masking masks the last resolved value of every registered secret (not only exported ones), walks every nested string of the model payload, and buffers the longest secret's tail across stream chunks.
- Policy objects over booleans; two-layer policy (risk confirmation plus hooks that can deny with a visible observation).
- Resumable session socket with durable seq cursors, transient deltas and `after_seq` resume; slow consumers disconnected rather than blocked.
- Run admission separate from persistence: a semaphore plus a per-conversation lease with TTL.

Pitfalls:

- Implicit confirmation is a silent approval path: any code path that leaves an action unanswered approves it on the next step, so a new user message while waiting must explicitly reject pending actions first.
- Per-field masking leaks through overridden content builders; mask the whole payload.
- Ordered enums must not subclass a type whose comparison wins by MRO.
