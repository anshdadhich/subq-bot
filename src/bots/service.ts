import { mkdir, readdir, stat } from "node:fs/promises";
import { join, resolve } from "node:path";
import { SessionStore } from "../core/store.ts";
import { newId } from "../core/ids.ts";
import type { ApprovalLevel } from "../core/events.ts";
import type { AppConfig } from "../core/config.ts";
import { createSandbox } from "../sandbox/index.ts";
import type { Sandbox } from "../sandbox/types.ts";
import { createToolRegistry } from "../tools/index.ts";
import type { ToolRegistryBundle } from "../tools/index.ts";
import { ApprovalService } from "../agent/approvals.ts";
import { AgentLoop } from "../agent/loop.ts";
import { SubqChatModel, SubqDecisionModel } from "../agent/model.ts";
import { SYSTEM_PROMPT } from "../agent/prompt.ts";
import type { MemoryService } from "../memory/service.ts";
import { TakeControlLease } from "./control.ts";

export interface BotRecord {
  id: string;
  name: string;
  createdAt: string;
}

export interface BotRun {
  bot: BotRecord;
  sessionId: string;
  store: SessionStore;
  loop: AgentLoop;
  approvals: ApprovalService;
  control: TakeControlLease;
  tools: ToolRegistryBundle;
  workspace: string;
  sandbox: Sandbox;
  close(): Promise<void>;
}

export interface BotServiceOptions {
  config: AppConfig;
  memory: MemoryService;
  approvalLevel?: ApprovalLevel;
}

export const dataPath = (config: AppConfig, ...parts: string[]): string => resolve(process.cwd(), config.dataDir, ...parts);

export class BotService {
  private readonly config: AppConfig;
  private readonly memory: MemoryService;
  private readonly runs = new Map<string, BotRun>();
  private readonly approvalLevel: ApprovalLevel;

  constructor(options: BotServiceOptions) {
    this.config = options.config;
    this.memory = options.memory;
    this.approvalLevel = options.approvalLevel ?? options.config.approvalLevel;
  }

  private botDir(id: string): string {
    return dataPath(this.config, "bots", id);
  }

  async ensureBot(id: string, name?: string): Promise<BotRecord> {
    const dir = this.botDir(id);
    await mkdir(dir, { recursive: true });
    return { id, name: name ?? id, createdAt: new Date().toISOString() };
  }

  private async latestSession(botId: string): Promise<string | undefined> {
    try {
      const entries = await readdir(join(this.botDir(botId), "sessions"));
      const sessions = entries.filter((entry) => entry.startsWith("sess_"));
      if (sessions.length === 0) return undefined;
      const stamped = await Promise.all(
        sessions.map(async (entry) => {
          try {
            const info = await stat(join(this.botDir(botId), "sessions", entry, "session.jsonl"));
            return { entry, mtime: info.mtimeMs };
          } catch {
            return { entry, mtime: 0 };
          }
        }),
      );
      stamped.sort((a, b) => b.mtime - a.mtime);
      return stamped[0]?.entry;
    } catch {
      return undefined;
    }
  }

  async listBots(): Promise<BotRecord[]> {
    try {
      const entries = await readdir(dataPath(this.config, "bots"), { withFileTypes: true });
      return entries
        .filter((entry) => entry.isDirectory())
        .map((entry) => ({ id: entry.name, name: entry.name, createdAt: "" }))
        .sort((a, b) => a.id.localeCompare(b.id));
    } catch {
      return [];
    }
  }

  async createRun(botId: string, sessionId?: string): Promise<BotRun> {
    const existing = this.runs.get(botId);
    if (existing !== undefined) return existing;
    const bot = await this.ensureBot(botId);
    const id = sessionId ?? (await this.latestSession(botId)) ?? newId("sess");
    const sessionDir = join(this.botDir(botId), "sessions", id);
    const store = await SessionStore.open(sessionDir);
    if (store.all().length === 0) {
      await store.append({ type: "session/created", botId, title: botId, workspace: sessionDir });
    }
    const workspace = join(sessionDir, "workspace");
    await mkdir(workspace, { recursive: true });
    const sandbox = await createSandbox({
      root: workspace,
      backend: this.config.sandboxBackend,
      daytona: {
        ...(this.config.daytonaApiKey.length > 0 ? { apiKey: this.config.daytonaApiKey } : {}),
      },
    });
    const tools = createToolRegistry({ sandbox, workspaceRoot: workspace, headlessBrowser: this.config.headlessBrowser });
    const approvals = new ApprovalService({ level: this.approvalLevel, store });
    const memoryBlock = await this.memory.promptBlock(botId, botId);
    const systemPrompt = memoryBlock.length > 0 ? `${SYSTEM_PROMPT}\n\n${memoryBlock}` : SYSTEM_PROMPT;
    const loop = new AgentLoop({
      store,
      planner: new SubqChatModel({ model: this.config.subq.plannerModel, baseUrl: this.config.subq.baseUrl, apiKey: this.config.subq.apiKey }),
      fast: new SubqChatModel({ model: this.config.subq.fastModel, baseUrl: this.config.subq.baseUrl, apiKey: this.config.subq.apiKey }),
      router: new SubqDecisionModel({ model: this.config.subq.fastModel, baseUrl: this.config.subq.baseUrl, apiKey: this.config.subq.apiKey }),
      registry: tools.registry,
      approvals,
      systemPrompt,
      maxSteps: this.config.maxSteps,
      maxCallsPerTurn: this.config.maxCallsPerTurn,
      contextLimitChars: this.config.contextLimitChars,
      compactionTriggerRatio: this.config.compactionTriggerRatio,
    });
    const run: BotRun = {
      bot,
      sessionId: id,
      store,
      loop,
      approvals,
      control: new TakeControlLease(),
      tools,
      workspace,
      sandbox,
      async close() {
        await tools.close();
        await sandbox.stop();
      },
    };
    this.runs.set(botId, run);
    return run;
  }

  getRun(botId: string): BotRun | undefined {
    return this.runs.get(botId);
  }

  async close(): Promise<void> {
    for (const run of this.runs.values()) await run.close();
    this.runs.clear();
  }
}
