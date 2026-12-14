# Research Summary: SubQ Bot

Eight sources read: our SubQ Harness, dusk.bot, browser-use, OpenHands SDK, Daytona, the SubQ API, MCP and Playwright. Details per source in the sibling notes files.

## The shape we are building
A Grok-style assistant bot where each bot has its own computer. The spine is ours (event-sourced sessions, an agent loop, a fail-closed tool pipeline). The computer layer follows dusk.bot (computer exposed as MCP tools, a browser first and a desktop second, take-control as a lease, approval levels, a vault). The sandbox and server contracts follow OpenHands (a small workspace interface with swappable backends, confirmation as event-sourced state, a resumable event socket). Browser reliability follows browser-use (accessibility-tree handles, validate-before-act, event-based settling).

## Decisions
- **Language and runtime**: TypeScript strict ESM on Node 22+, matching our harness and the SubQ SDK surface.
- **Sandbox**: one `Sandbox` interface. Local Docker for free development, Daytona for cloud (set `VNC_RESOLUTION` at creation, use the accessibility tree before pixel clicks).
- **Browser**: Playwright. Observation is an ARIA snapshot with durable handles plus a compact JPEG screenshot. Actions are validated immediately (visible, enabled, in viewport, not occluded) and the page is re-snapshotted after navigation. Batch several actions per model turn.
- **Desktop**: screenshot plus mouse and keyboard tools, driven inside the sandbox. Expose the same tools through an internal MCP server.
- **Model**: SubQ Savant for planning, SubQ Snap for cheap routing and per-step decisions. Chat Completions with streaming. Strict JSON schemas for every tool. `tool_choice` is only auto or none, so prompts must make the tool attractive. Assemble streamed tool calls by index and cap rounds and calls per turn.
- **Loop**: event-sourced like our harness. Every tool call logged before validation with exactly one result. Additive compaction as a projected checkpoint that is rejected if it does not shrink the request. Step limits with a delivery turn near the budget.
- **Approvals**: risk -> policy (with an explicit UNKNOWN that fails closed) -> WAITING state -> durable allow/reject observation. Hooks are a second policy layer.
- **Streaming**: durable events with seq cursors, transient deltas keyed by item, resume with `after_seq`, and backpressure by disconnecting slow consumers rather than blocking.
- **Secrets**: broker or masked holds, never in prompts, logs or transcripts.

## Rules carried into implementation
- Never modify `C:\Users\ansh\Downloads\New folder (6)`. All work in `C:\Users\ansh\Downloads\subq-bot`.
- Learn from the researched projects, write original code, never copy.
- Every phase ends with a passing check (`npm run typecheck` minimum) before it is reported.
- Local Docker must work end to end before Daytona is used.

## Next step
Phase 2: the tools layer (browser tool with indexed snapshots and click-by-index, computer tool with screenshot/click/type/key/scroll, shell and file tools, the tool registry), verified with a smoke script against local Docker.
