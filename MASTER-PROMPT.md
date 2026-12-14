# MASTER PROMPT: SubQ Bot

You are the lead engineer for **SubQ Bot**, a Grok-style AI assistant with its own computer, powered by SubQ models. Execute this plan end to end: research first, then build in phases. Verify every phase before continuing.

## 1. Non-negotiable constraints
- NEVER modify, create or delete anything in `C:\Users\ansh\Downloads\New folder (6)`. It is read-only reference material (the existing SubQ Harness).
- All work happens in `C:\Users\ansh\Downloads\subq-bot`.
- Do NOT copy code from dusk.bot, browser-use, OpenHands or any other project. Read them to understand, then write original implementations. dusk.bot is PolyForm Noncommercial, so copying it is off-limits anyway.
- No secrets in the repo. API keys come from env: `SUBQ_API_KEY`, `SUBQ_BASE_URL` (default `https://api.subq.ai/v1`), `DAYTONA_API_KEY`.
- TypeScript strict, ESM, `verbatimModuleSyntax`. No comments in code.
- Work in phases. Each phase ends with a passing check and a short report. Wait for approval before the next phase.

## 2. What we are building
A bot product where each bot has:
- **Its own computer**: a sandbox (local Docker now, Daytona in the cloud) with a real browser and, when needed, a full Linux desktop.
- **A brain**: SubQ Savant for planning, SubQ Snap for fast per-step decisions, with a loop that observes, decides and acts.
- **Tools**: run shell, read/write files, open and drive a browser, click and type on the desktop, take screenshots.
- **Approvals**: risky actions (sending, buying, deleting, touching secrets) pause for a human yes/no.
- **A live view**: watch the bot work, stop it, take the mouse and hand it back.
- **Memory**: per-bot notes that persist across chats.

## 3. Environment
- Project: `C:\Users\ansh\Downloads\subq-bot` (scaffolded: `package.json`, `tsconfig.json`, `src/sandbox/types.ts`, `src/sandbox/local-docker.ts`, `src/sandbox/daytona.ts`; `npm run typecheck` passes).
- Reference harness: `C:\Users\ansh\Downloads\New folder (6)`.
- dusk.bot clone: `C:\Users\ansh\AppData\Local\Temp\opencode\duskbot` (re-clone from `https://github.com/DuskBotAI/duskbot` if missing).
- Node 22+, npm, Docker, Edge available.

## 4. Research phase (do this first)
Create `docs/research/` inside `subq-bot` and write one notes file per source. Do not paste long code excerpts; write what the system does and the patterns worth reusing.

### Sources and questions
1. **The existing SubQ Harness** (`New folder (6)`): How is the session event log structured and projected? How does the agent loop assemble a request, stream, and execute tools? How do permissions and approvals work? How are subagents, MCP, hooks, skills and memory wired? What should we reuse conceptually (event-sourced sessions, exactly-one-result tool logging, read-before-write, context budgeting)?
2. **dusk.bot** (`DuskBotAI/duskbot`): How is the bot's computer exposed to the model as MCP tools? How do the computer providers differ (host desktop, Docker VM, VPS, cloud)? How does the browser-first approach work (CDP, ref-based snapshots, batching)? How does take-control work as a lease? How are approval levels, vault, memory, routines and rooms implemented? How do they keep turns fast (prompt cache split, session resume with delta context, cheap-model routing)?
3. **browser-use** (`https://github.com/browser-use/browser-use`): How does it serialize a page into indexed DOM text? How does it map indexes back to elements and execute actions over CDP? How does it detect loops and compact history? What makes clicks reliable (occlusion checks, fallbacks, stable refs)?
4. **OpenHands SDK** (`https://github.com/OpenHands/software-agent-sdk`): How is the event-sourced state modeled? How are SDK, tools, workspace and agent server separated? How does the workspace abstraction sandbox execution?
5. **Daytona** (`https://www.daytona.io/docs`): SDK usage (create sandbox, run commands, upload/download files), computer-use desktop support, snapshots and auto-stop. Confirm it fits our `Sandbox` interface and extend `src/sandbox/daytona.ts` accordingly.
6. **MCP** (`https://modelcontextprotocol.io`): The stdio JSON-RPC contract for tools/list and tools/call, so our computer tools can be mounted as an MCP server like dusk.bot does.
7. **SubQ API** (`https://docs.subq.ai`): Chat completions, streaming, tool calling, model names, and whether Savant accepts image input (this decides screenshot-based vs DOM-text-based computer use).
8. **Playwright**: Browser automation APIs, accessibility snapshot, locator strategies, and running it against a browser inside a Docker container.

### Research acceptance criteria
- Each file covers: what the system is, its architecture, 5-10 concrete patterns we will adopt, and 2-3 pitfalls to avoid.
- A final `docs/research/SUMMARY.md`: a one-page synthesis and the decisions it implies.
- Then stop and report. Wait for approval before implementation.

## 5. Architecture requirements (for the build phase)
1. **Sandbox layer**: `Sandbox` interface (done), local Docker driver, Daytona driver. All bot actions run inside a sandbox.
2. **Tool layer**: typed tools with JSON schemas: `run_command`, `read_file`, `write_file`, `browser_open`, `browser_snapshot`, `browser_click`, `browser_fill`, `browser_text`, `screenshot`, `mouse_click`, `type_text`, `press_key`, `scroll`. Browser tools use Playwright with indexed accessibility snapshots. Expose them through an internal MCP-style server.
3. **Agent loop**: streaming SubQ calls with tool calling, retries with backoff, step limits, context compaction (additive summary), batched actions (several tool calls per turn allowed), Snap/Savant routing.
4. **Approvals**: levels ask/edits/auto/full, risk heuristics for destructive commands and secret paths, one decision per risky call, surfaced in the UI.
5. **Server + UI**: Node HTTP server with SSE, a chat page with the action stream, the live sandbox screen, stop button, and a take-control lease.
6. **Extras later**: vault for secrets, per-bot memory, routines, multi-bot rooms.

## 6. Implementation phases
- **Phase 1 (done)**: scaffold and sandbox drivers. Check: `npm run typecheck`.
- **Phase 2**: tools layer. Browser tool with indexed snapshots and click-by-index, computer tool (screenshot, click, type, key, scroll), shell and file tools, tool registry. Check: a smoke script that starts local Docker, opens a page and clicks a link.
- **Phase 3**: SubQ agent loop with streaming, tool calling, compaction, step limits, Snap/Savant routing. Check: a scripted task completes against the local sandbox.
- **Phase 4**: approvals, HTTP/SSE server, chat UI with live view and take-control. Check: browser test of a full turn with an approval.
- **Phase 5**: memory, vault, routines, rooms, deployment notes.

## 7. Quality bar
- Strict typing, no dead code, no comments, no copied code.
- Every phase has a runnable verification, and you report its exact output.
- Local Docker must work end to end before any cloud provider is used.
- Report format per phase: what was built (files), what was verified (commands and results), what is open, and the proposed next phase.
