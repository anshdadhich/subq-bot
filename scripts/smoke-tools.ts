import { spawn } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { createServer } from "node:http";
import type { Server } from "node:http";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { createSandbox } from "../src/sandbox/index.ts";
import { executeTool } from "../src/tools/execute.ts";
import { createToolRegistry } from "../src/tools/index.ts";
import { createLineReader } from "../src/mcp/stdio.ts";

const pages: Record<string, string> = {
  "/": `<h1>SubQ Bot smoke</h1>
<a href="/second">go to second page</a>
<label for="name">Your name</label>
<input id="name" />
<label for="color">Favorite color</label>
<select id="color"><option value="red">Red</option><option value="blue">Blue</option></select>
<button onclick="document.getElementById('out').textContent = document.getElementById('name').value + ' likes ' + document.getElementById('color').value">Say hello</button>
<p id="out"></p>`,
  "/second": `<h1>Second page</h1><p>you clicked through</p><a href="/">back home</a>`,
};

const server: Server = createServer((request, response) => {
  const body = pages[request.url ?? "/"] ?? "<h1>not found</h1>";
  response.writeHead(request.url !== undefined && pages[request.url] !== undefined ? 200 : 404, { "content-type": "text/html" });
  response.end(body);
});
await new Promise<void>((resolvePromise) => server.listen(0, "127.0.0.1", resolvePromise));
const address = server.address();
if (address === null || typeof address === "string") throw new Error("no server address");
const base = `http://127.0.0.1:${address.port}`;

const workspace = await mkdtemp(join(tmpdir(), "subq-smoke-"));
const sandbox = await createSandbox({ root: workspace });
const bundle = createToolRegistry({ sandbox, workspaceRoot: workspace });
const ctx = { signal: new AbortController().signal };

const call = async (name: string, args: Record<string, unknown>) => {
  const result = await executeTool({ registry: bundle.registry, name, args, ctx });
  console.log(`--- ${name} ${result.isError ? "(error)" : ""}`);
  console.log(result.output.split("\n").slice(0, 12).join("\n"));
  return result;
};

const refFor = (snapshotOutput: string, needle: string): string => {
  const line = snapshotOutput.split("\n").find((entry) => entry.includes(needle));
  if (line === undefined) throw new Error(`no snapshot line for ${needle}`);
  const ref = /\[(e\d+)\]/.exec(line)?.[1];
  if (ref === undefined) throw new Error(`no ref in line: ${line}`);
  return ref;
};

try {
  const echo = await call("run_command", { command: "echo hello from the sandbox" });
  if (echo.isError || !echo.output.includes("hello from the sandbox")) throw new Error("run_command failed");

  await call("write_file", { path: "notes/hello.txt", content: "written by the bot" });
  const read = await call("read_file", { path: "notes/hello.txt" });
  if (!read.output.includes("written by the bot")) throw new Error("read_file failed");

  const escaped = await call("read_file", { path: "../../outside.txt" });
  if (!escaped.isError) throw new Error("path escape was not rejected");

  await call("browser_open", { url: base + "/" });
  const snapshot = await call("browser_snapshot", {});
  const linkRef = refFor(snapshot.output, "go to second page");
  const clicked = await call("browser_click", { ref: linkRef });
  if (clicked.isError || !clicked.output.includes("clicked")) throw new Error("browser_click failed");
  if (!clicked.output.includes("navigated")) throw new Error("click did not report navigation");

  const after = await call("browser_snapshot", {});
  if (!after.output.includes("Second page")) throw new Error("navigation did not happen after the click");
  const backRef = refFor(after.output, "back home");
  if (!/e\d+/.test(backRef)) throw new Error("ref missing");

  const secondClick = await call("browser_click", { ref: backRef });
  if (secondClick.isError) throw new Error("second click failed");
  const home = await call("browser_snapshot", {});
  const inputRef = refFor(home.output, "textbox");
  const selectRef = refFor(home.output, "combobox");

  const filled = await call("browser_fill", { ref: inputRef, value: "SubQ" });
  if (filled.isError) throw new Error("browser_fill failed");
  if (!filled.output.includes("typed")) throw new Error("fill did not confirm typing");

  const selected = await call("browser_select", { ref: selectRef, value: "blue" });
  if (selected.isError || !selected.output.includes("blue")) throw new Error("browser_select failed");

  const buttonRef = refFor(home.output, "Say hello");
  const pressed = await call("browser_click", { ref: buttonRef });
  if (pressed.isError) throw new Error("button click failed");
  const resultText = await call("browser_text", {});
  if (!resultText.output.includes("SubQ likes blue")) throw new Error("button handler did not see filled and selected values");

  const stale = await call("browser_click", { ref: "e99999" });
  if (!stale.isError) throw new Error("click on a stale ref was not rejected");

  const batch = await call("browser_batch", {
    steps: [
      { action: "open", url: base + "/" },
      { action: "press", key: "Tab" },
      { action: "scroll", deltaY: 10 },
    ],
  });
  if (batch.isError) throw new Error("browser_batch failed");

  const badBatch = await call("browser_batch", {
    steps: [{ action: "open", url: base + "/" }, { action: "fill", ref: "e1", value: "" }],
  });
  if (!badBatch.isError) throw new Error("batch with an invalid later step was not rejected before running");

  const shot = await call("computer_screenshot", {});
  if (shot.image === undefined) throw new Error("screenshot returned no image");

  const unknown = await call("no_such_tool", {});
  if (!unknown.isError) throw new Error("unknown tool was not rejected");
  const invalid = await call("browser_click", { ref: 12 });
  if (!invalid.isError) throw new Error("invalid arguments were not rejected");

  const mcp = await mcpRoundTrip(workspace);
  console.log(`--- mcp ${mcp}`);
  if (!mcp.includes("hello from mcp")) throw new Error("MCP round trip failed");

  console.log("\nSMOKE OK");
} finally {
  await bundle.close();
  await sandbox.stop();
  await rm(workspace, { recursive: true, force: true });
  server.close();
}

async function mcpRoundTrip(workspace: string): Promise<string> {
  const child = spawn(process.execPath, [resolve(import.meta.dirname, "../src/mcp/main.ts"), workspace], {
    stdio: ["pipe", "pipe", "inherit"],
    windowsHide: true,
  });
  const readLine = createLineReader(child.stdout);
  const send = (message: Record<string, unknown>) => child.stdin.write(JSON.stringify(message) + "\n");
  try {
    send({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "smoke", version: "0" } } });
    await readLine();
    send({ jsonrpc: "2.0", method: "notifications/initialized" });
    send({ jsonrpc: "2.0", id: 2, method: "tools/list" });
    const listed = JSON.parse((await readLine()) ?? "{}") as { result?: { tools?: { name: string }[] } };
    const names = (listed.result?.tools ?? []).map((tool) => tool.name);
    if (!names.includes("browser_click") || !names.includes("browser_batch")) throw new Error("tools/list missing browser tools");
    send({ jsonrpc: "2.0", id: 3, method: "tools/call", params: { name: "run_command", arguments: { command: "echo hello from mcp" } } });
    const called = JSON.parse((await readLine()) ?? "{}") as { result?: { content?: { text?: string }[] } };
    return (called.result?.content?.[0]?.text ?? "").replace(/\n/g, " ");
  } finally {
    child.stdin.end();
    child.kill();
  }
}
