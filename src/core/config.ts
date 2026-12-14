import type { ApprovalLevel } from "../core/events.ts";

export interface AppConfig {
  host: string;
  port: number;
  dataDir: string;
  workspaceRoot: string;
  subq: { apiKey: string; baseUrl: string; plannerModel: string; fastModel: string };
  daytonaApiKey: string;
  sandboxBackend: "local" | "wsl" | "daytona";
  approvalLevel: ApprovalLevel;
  maxSteps: number;
  maxCallsPerTurn: number;
  contextLimitChars: number;
  compactionTriggerRatio: number;
  headlessBrowser: boolean;
  vaultPassphrase: string;
}

const env = (name: string): string | undefined => {
  const value = process.env[name];
  return value !== undefined && value.length > 0 ? value : undefined;
};

export const loadConfig = (overrides: Partial<AppConfig> = {}): AppConfig => {
  const base: AppConfig = {
    host: env("SUBQ_BOT_HOST") ?? "127.0.0.1",
    port: Number(env("SUBQ_BOT_PORT") ?? "8799"),
    dataDir: env("SUBQ_BOT_DATA") ?? ".subq",
    workspaceRoot: env("SUBQ_BOT_WORKSPACE") ?? ".subq/workspace",
    subq: {
      apiKey: env("SUBQ_API_KEY") ?? "",
      baseUrl: env("SUBQ_BASE_URL") ?? "https://api.subq.ai/v1",
      plannerModel: env("SUBQ_PLANNER_MODEL") ?? "subq-savant-latest",
      fastModel: env("SUBQ_FAST_MODEL") ?? "subq-snap-latest",
    },
    daytonaApiKey: env("DAYTONA_API_KEY") ?? "",
    sandboxBackend:
      env("SUBQ_BOT_SANDBOX") === "daytona" ? "daytona" : env("SUBQ_BOT_SANDBOX") === "wsl" ? "wsl" : "local",
    approvalLevel: (env("SUBQ_BOT_APPROVALS") as ApprovalLevel | undefined) ?? "auto",
    maxSteps: Number(env("SUBQ_BOT_MAX_STEPS") ?? "24"),
    maxCallsPerTurn: Number(env("SUBQ_BOT_MAX_CALLS") ?? "48"),
    contextLimitChars: Number(env("SUBQ_BOT_CONTEXT_CHARS") ?? "240000"),
    compactionTriggerRatio: Number(env("SUBQ_BOT_COMPACT_RATIO") ?? "0.75"),
    headlessBrowser: env("SUBQ_BOT_HEADFUL") !== "1",
    vaultPassphrase: env("SUBQ_BOT_VAULT_PASSPHRASE") ?? "",
  };
  return {
    ...base,
    ...overrides,
    subq: { ...base.subq, ...(overrides.subq ?? {}) },
  };
};
