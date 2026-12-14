import { loadConfig } from "../src/core/config.ts";
import { BotService } from "../src/bots/service.ts";
import { MemoryService } from "../src/memory/service.ts";

const backend = process.argv[2] === "wsl" ? "wsl" : "local";
const config = loadConfig({ approvalLevel: "full", dataDir: `.subq/live-${backend}`, sandboxBackend: backend });
if (config.subq.apiKey.length === 0) throw new Error("SUBQ_API_KEY is not set");
const memory = new MemoryService(`.subq/live-${backend}/memory`);
const bots = new BotService({ config, memory });
const run = await bots.createRun("live-check");
console.log(`backend ${backend}, sandbox ${run.sandbox.id} (${run.sandbox.kind}), session ${run.sessionId}`);
const result = await run.loop.runTurn(
  "Use run_command to run `uname -s` and `node --version`, then reply with a one-line summary of the operating system and node version.",
);
console.log(`turn ended: ${result.reason} after ${result.steps} steps and ${result.calls} tool calls`);
for (const event of run.store.all()) {
  if (event.type === "assistant/message") console.log(`assistant: ${event.text.slice(0, 300)}`);
  if (event.type === "tool/call") console.log(`call ${event.name}: ${JSON.stringify(event.args).slice(0, 160)}`);
  if (event.type === "tool/result") console.log(`result (${event.isError ? "error" : "ok"}): ${event.output.replace(/\n/g, " ").slice(0, 220)}`);
  if (event.type === "session/error") console.log(`error ${event.code}: ${event.message}`);
}
await bots.close();
