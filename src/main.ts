import { resolve } from "node:path";
import { loadConfig } from "./core/config.ts";
import { BotService, dataPath } from "./bots/service.ts";
import { createBotServer } from "./server/server.ts";
import { MemoryService } from "./memory/service.ts";
import { Vault } from "./vault/vault.ts";
import { RoutineService } from "./routines/service.ts";
import { RoomService } from "./rooms/service.ts";

const config = loadConfig();
const memory = new MemoryService(dataPath(config, "memory"));
const vault = await Vault.open(dataPath(config, "vault.json"), config.vaultPassphrase);
const bots = new BotService({ config, memory });

const routines = new RoutineService({
  path: dataPath(config, "routines.json"),
  runner: async (routine) => {
    const run = await bots.createRun(routine.botId);
    await run.store.append({ type: "routine/triggered", routineId: routine.id, prompt: routine.prompt });
    await run.loop.runTurn(routine.prompt, "routine");
  },
});
await routines.load();
routines.start();

const rooms = new RoomService({
  path: dataPath(config, "rooms.json"),
  execute: async (botId, task) => {
    const run = await bots.createRun(botId);
    const result = await run.loop.runTurn(task, "room");
    return `${result.reason} after ${result.steps} steps`;
  },
});
await rooms.load();

const server = createBotServer({ bots, memory, vault });
server.listen(config.port, config.host, () => {
  console.log(`SubQ Bot listening on http://${config.host}:${config.port}`);
  console.log(`workspace: ${resolve(process.cwd(), config.workspaceRoot)}`);
});

const shutdown = async (): Promise<void> => {
  routines.stop();
  server.close();
  await bots.close();
  process.exit(0);
};

process.on("SIGINT", () => void shutdown());
process.on("SIGTERM", () => void shutdown());
