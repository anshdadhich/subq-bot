import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { BrowserSession } from "./browser.ts";
import { createBrowserTools } from "./browser.ts";
import { createComputerTools, PlaywrightComputer } from "./computer.ts";
import { createReadFileTool, createWriteFileTool } from "./fs.ts";
import { createRunCommandTool } from "./shell.ts";
import { ToolRegistry } from "./types.ts";
import type { Sandbox } from "../sandbox/types.ts";

export interface CreateToolRegistryOptions {
  sandbox: Sandbox;
  workspaceRoot: string;
  headlessBrowser?: boolean;
}

export interface ToolRegistryBundle {
  registry: ToolRegistry;
  browser: BrowserSession;
  close(): Promise<void>;
}

const projectRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");
const screenshotDir = resolve(projectRoot, ".subq", "screenshots");

export const createToolRegistry = (options: CreateToolRegistryOptions): ToolRegistryBundle => {
  const registry = new ToolRegistry();
  registry.register(createRunCommandTool(options.sandbox));
  registry.register(createReadFileTool(options.sandbox));
  registry.register(createWriteFileTool(options.sandbox));

  const browser = new BrowserSession({
    headless: options.headlessBrowser ?? true,
    screenshotDir,
  });
  for (const tool of createBrowserTools({ session: browser })) registry.register(tool);

  const computer = new PlaywrightComputer({
    getPage: () => browser.currentPage(),
    screenshotDir,
  });
  for (const tool of createComputerTools(computer)) registry.register(tool);

  return {
    registry,
    browser,
    async close() {
      await browser.close();
      await computer.close();
    },
  };
};
