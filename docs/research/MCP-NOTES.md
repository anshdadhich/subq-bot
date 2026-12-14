# Research: MCP (Model Context Protocol)

Source: https://modelcontextprotocol.io/docs/learn/architecture (spec 2026-07-28, read Dec 13 2026).
What it is: an open protocol for exchanging context between an AI host and external tools or data.

## Architecture
- Participants: host (the AI app), one client per server connection, and servers (local via stdio, remote via Streamable HTTP).
- Two layers: the data layer (JSON-RPC 2.0 message semantics) and the transport layer (stdio or Streamable HTTP with optional SSE and bearer/API-key auth).
- Server primitives: tools (executable functions), resources (context data), prompts (templates). Each has list plus read/get/call methods.
- Client primitives: elicitation (servers asking the user for input).
- Stateless protocol: every request carries the protocol version and capabilities in `_meta`; `server/discover` advertises versions, capabilities and identity. Responses can be cached (`ttlMs`, `cacheScope`).
- Tools: `tools/list` returns `{ name, title, description, inputSchema }`; `tools/call` returns `content[]` (text, image, audio, resource_link, embedded resource) plus optional `structuredContent`.
- Change notifications are opt-in through a long-lived `subscriptions/listen` stream.
- Sampling, roots and logging are deprecated in this version.

## Patterns we adopt
1. Expose our computer tools (shell, files, browser, desktop) as one internal MCP server with typed `inputSchema`, so any engine can mount them the same way (the dusk.bot pattern).
2. Namespace tool names (`computer_click`, `browser_snapshot`) and return `structuredContent` for machine-readable results alongside human text.
3. Keep the tool list small and load schemas progressively when it grows.
4. Use stdio transport for local servers inside the sandbox.

## Pitfalls
- Notifications are best effort, so clients must also poll or refresh.
- A stdio server serves a single client; do not share one process across sessions.
- Do not build new features on sampling, roots or logging, they are deprecated.
