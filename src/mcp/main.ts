import { createSandbox } from "../sandbox/index.ts";
import { createLineReader, parseRequest, writeMessage } from "./stdio.ts";
import { McpToolServer } from "./server.ts";
import { createToolRegistry } from "../tools/index.ts";

const workspace = process.argv[2] ?? process.cwd();
const backend = process.env.SUBQ_BOT_SANDBOX === "daytona" ? "daytona" : "local";
const sandbox = await createSandbox({ root: workspace, backend });
const controller = new AbortController();
const server = new McpToolServer({ registry: createToolRegistry({ sandbox, workspaceRoot: workspace }).registry, signal: controller.signal });
const read = createLineReader(process.stdin);

const shutdown = async (): Promise<void> => {
  controller.abort();
  await sandbox.stop();
  process.exit(0);
};

process.on("SIGINT", () => void shutdown());
process.on("SIGTERM", () => void shutdown());

for (;;) {
  const line = await read();
  if (line === undefined) break;
  const request = parseRequest(line);
  if (request === undefined) {
    writeMessage({ jsonrpc: "2.0", id: null, error: { code: -32700, message: "parse error" } });
    continue;
  }
  const response = await server.handle(request);
  if (response !== undefined) writeMessage(response);
}
await shutdown();
