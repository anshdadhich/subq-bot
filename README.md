# SubQ Bot

A Grok-style assistant where every bot has its own computer.

The bot runs a SubQ model loop (Savant for planning, Snap for fast decisions) over an event-sourced session log, and acts through typed tools: shell, files, a real browser driven by Playwright, screen control, all exposed as an MCP server. Risky actions go through approval levels, a person can take over the controls at any time, and each bot keeps memory across chats.

## Requirements

- Node.js 22 or newer (developed on Node 24)
- Windows, Linux or macOS. On Windows, WSL is supported as a Linux sandbox.

## Setup

```
npm install
npx playwright install chromium
```

Create a `.env` in the project root (it is gitignored):

```
SUBQ_API_KEY=your-subq-key
DAYTONA_API_KEY=your-daytona-key
```

SubQ keys come from https://console.subq.ai/api-keys, Daytona keys from https://app.daytona.io/dashboard/keys.

## Run

```
npm run dev
```

Then open http://127.0.0.1:8799, enter a bot id, connect and chat.

## Checks

```
npm run typecheck
npm test
npm run smoke
```

## Sandboxes

The bot acts inside a sandbox chosen with `SUBQ_BOT_SANDBOX`:

- `local` (default): the host machine, with file tools confined to the bot workspace.
- `wsl`: a Linux shell inside WSL Ubuntu on Windows.
- `daytona`: a cloud Linux sandbox through the Daytona SDK.

## MCP

`npm run mcp` serves the computer tools over MCP stdio JSON-RPC for any MCP client.

## Layout

- `src/core`: session events, append-only store, projection, config, redaction
- `src/agent`: SubQ client, agent loop, approvals, risk assessment, context
- `src/tools`: shell, files, browser, computer, schema validation, registry
- `src/sandbox`: sandbox contract and local, WSL, Docker, Daytona drivers
- `src/server`: HTTP and SSE server
- `src/mcp`: internal MCP server
- `src/memory`, `src/vault`, `src/routines`, `src/rooms`: the extras
- `web`: the chat UI
- `docs`: target and research notes
