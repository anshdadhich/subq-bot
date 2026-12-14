# AGENTS.md

Operating notes for agents (including me, SubQ Savant) working on SubQ Bot.

## Non-negotiable safety rules

1. **Never delete, move, rename or overwrite any file outside the working folder.** The working folder is `C:\Users\ansh\Downloads\subq-bot`. Everything outside it is off limits for writes and removals, including `C:\Users\ansh\Downloads\New folder (6)` (read-only reference harness), the dusk.bot clone in `%TEMP%\opencode`, and any other clone used for research.
2. **Never remove anything from this system.** No `rm`/`del`/`rmdir`/`Remove-Item` on system paths, no uninstalling packages, no stopping or deleting Docker containers or images that were not created by this project, no touching the user's files, configs, credentials or installed software.
3. **Inside the working folder, deletion still needs care.** Prefer editing over replacing. Never delete a file you did not create unless the user explicitly asked for it. Never revert or overwrite changes you did not make.
4. If a task seems to require deleting something outside the working folder, stop and ask the user instead.

## What this project is

SubQ Bot: a Grok-style assistant where each bot has its own computer. TypeScript strict ESM on Node 22+, SubQ Savant for planning and SubQ Snap for cheap routing, an event-sourced agent loop, a sandbox layer (`Sandbox` interface with local Docker and Daytona drivers), typed tools for shell, files, browser (Playwright, indexed ARIA snapshots) and desktop, approval levels, an HTTP/SSE server with a chat UI and take-control lease.

## Conventions

- TypeScript strict, ESM, `verbatimModuleSyntax`. Type-only imports use `import type`.
- No comments in code.
- No em dashes. Use a period, comma, colon, or parentheses.
- Learn patterns from the researched projects, write original implementations, never copy code.
- Every phase ends with a passing check (`npm run typecheck` minimum) before it is reported.
- Local Docker must work end to end before Daytona is used.
- API keys come from env only: `SUBQ_API_KEY`, `SUBQ_BASE_URL`, `DAYTONA_API_KEY`. No secrets in the repo.
