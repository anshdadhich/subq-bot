# Research: Daytona

Source: https://www.daytona.io/docs (v2.10 docs, read Dec 13 2026).
What it is: elastic infrastructure for running AI-generated code. A sandbox is a full composable computer with its own kernel, filesystem, network stack and allocated vCPU/RAM/disk. Starts in under 90ms, OCI/Docker compatible, runs Python, TypeScript and JavaScript. SDKs for TS, Python, Ruby, Go and Java.

## Architecture and API surface
- TypeScript SDK: `npm install @daytona/sdk@2`. From SDK 2.1.0 methods live in namespaces (`daytona.v2.create()`), with the old v0 namespace kept for migration.
- Auth: `DAYTONA_API_KEY` from app.daytona.io.
- Sandbox tools: file system operations, git operations, LSP, process and code execution, PTY, log streaming, an MCP server, computer use and agent skills.
- Human tools: web terminal, SSH, VNC, preview proxies.
- Configuration: snapshots, warm pools, volumes, regions, declarative builder.
- Computer Use (the part we care about for a Grok-style bot): programmatic desktop control in Linux and Windows sandboxes. It starts Xvfb, xfce4, x11vnc and noVNC.
  - Mouse: click, move, drag, button down/up, scroll, get position.
  - Keyboard: type, press with modifiers, hotkey, key down/up.
  - Accessibility: get the AT-SPI tree, find nodes by role/name/state, focus, invoke, set value.
  - Screenshots: full screen, region, compressed JPEG/PNG with scale and cursor options.
  - Screen recording: start/stop/list/download MP4.
  - Display: configure resolution, get display info and window list.
- Desktop resolution comes from `VNC_RESOLUTION` (default 1024x768, supported 640-7680 by 480-4320) and can only be set when the sandbox is created.

## Patterns we adopt
1. Use Daytona as the cloud driver behind our `Sandbox` interface: exec maps to process execution, read/write to the file system API, and desktop actions to `computerUse`.
2. Prefer the accessibility tree (`find_nodes`, `invoke_node`, `set_node_value`) over pixel coordinates for reliability.
3. Use compressed region screenshots for the model's visual observation to keep payloads small.
4. Set `VNC_RESOLUTION` at creation to match the coordinate space our agent assumes.
5. Use snapshots or warm pools so each bot starts fast.

## Pitfalls
- The resolution is fixed at sandbox creation; restarting display processes or resuming does not change it. An agent that assumes a different screen size will misplace every click.
- Custom images or snapshots need the VNC and desktop packages preinstalled or Computer Use fails.
- Creating a sandbox with custom env vars bypasses pre-warmed pools, so startup is slower.
