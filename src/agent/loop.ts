import type { SessionStore } from "../core/store.ts";
import type { TurnEndReason } from "../core/events.ts";
import { newId } from "../core/ids.ts";
import { redact } from "../core/redact.ts";
import { project } from "../core/projection.ts";
import type { ToolRegistry } from "../tools/types.ts";
import { executeTool } from "../tools/execute.ts";
import { assessCommand, assessPath } from "./risk.ts";
import type { ApprovalService } from "./approvals.ts";
import { deriveModelContext, estimateChars } from "./context.ts";
import type { ModelMessage, ModelToolCall } from "./context.ts";
import type { ChatModel, DecisionModel, ToolSpec } from "./model.ts";

export interface AgentLoopOptions {
  store: SessionStore;
  planner: ChatModel;
  router: DecisionModel;
  fast: ChatModel;
  registry: ToolRegistry;
  approvals: ApprovalService;
  systemPrompt: string;
  maxSteps: number;
  maxCallsPerTurn: number;
  contextLimitChars: number;
  compactionTriggerRatio: number;
}

export interface TurnResult {
  turnId: string;
  reason: TurnEndReason;
  steps: number;
  calls: number;
}

const TOOL_BATCHES_PER_STEP = 8;

const redactArgs = (args: unknown): unknown => {
  if (typeof args === "string") return redact(args);
  if (Array.isArray(args)) return args.map(redactArgs);
  if (typeof args === "object" && args !== null) {
    return Object.fromEntries(Object.entries(args).map(([key, value]) => [key, redactArgs(value)]));
  }
  return args;
};

export class AgentLoop {
  private readonly options: AgentLoopOptions;
  private controller: AbortController | undefined;
  private running = false;

  constructor(options: AgentLoopOptions) {
    this.options = options;
  }

  stop(): void {
    this.controller?.abort();
  }

  isRunning(): boolean {
    return this.running;
  }

  private toolSpecs(): ToolSpec[] {
    return this.options.registry.describe().map((tool) => ({
      name: tool.name,
      description: tool.description,
      parameters: tool.inputSchema,
    }));
  }

  private async route(text: string): Promise<ChatModel> {
    try {
      const decision = await this.options.router.decide(
        {
          question: "Is this request simple enough for a fast model, or does it need careful planning?",
          options: ["fast", "plan"],
        },
        new AbortController().signal,
      );
      const model = decision.choice === "fast" ? this.options.fast : this.options.planner;
      return model.id.length > 0 ? model : this.options.planner;
    } catch {
      return this.options.planner;
    }
  }

  private async compactIfNeeded(): Promise<void> {
    const store = this.options.store;
    const events = store.all();
    const compactions = store.find("compaction");
    const last = compactions[compactions.length - 1];
    const through = last?.replacedThroughSeq ?? 0;
    const summary = last?.summary;
    const messages = deriveModelContext(events, {
      systemPrompt: this.options.systemPrompt,
      compactionThrough: through,
      summary,
    });
    const size = estimateChars(messages);
    if (size < this.options.contextLimitChars * this.options.compactionTriggerRatio) return;
    const cutoffEvent = events[Math.max(0, Math.floor(events.length * 0.7) - 1)];
    if (cutoffEvent === undefined) return;
    const kept = events.filter((event) => event.seq > cutoffEvent.seq && event.seq > through);
    const compacted = events.filter((event) => event.seq <= cutoffEvent.seq && event.seq > through);
    const lines: string[] = [];
    for (const event of compacted) {
      if (event.type === "user/message") lines.push(`user: ${event.text.slice(0, 300)}`);
      if (event.type === "assistant/message") lines.push(`assistant: ${event.text.slice(0, 300)}`);
      if (event.type === "tool/call") lines.push(`tool call: ${event.name} ${JSON.stringify(event.args).slice(0, 200)}`);
      if (event.type === "tool/result") lines.push(`tool result: ${event.output.slice(0, 200)}`);
    }
    const prior = summary !== undefined ? `Earlier summary:\n${summary}\n\n` : "";
    const summaryText = prior + lines.join("\n");
    const shrunk = deriveModelContext(kept, {
      systemPrompt: this.options.systemPrompt,
      compactionThrough: through,
      summary: summaryText,
    });
    if (estimateChars(shrunk) >= size) return;
    await store.append({ type: "compaction", summary: summaryText, replacedThroughSeq: cutoffEvent.seq });
  }

  async runTurn(prompt: string, source: "human" | "routine" | "room" = "human"): Promise<TurnResult> {
    if (this.running) throw new Error("a turn is already running");
    this.running = true;
    const controller = new AbortController();
    this.controller = controller;
    const store = this.options.store;
    const turnId = newId("turn");
    let steps = 0;
    let calls = 0;
    let reason: TurnEndReason = "done";
    await store.append({ type: "user/message", text: redact(prompt), source });
    await store.append({ type: "turn/started", turnId });
    try {
      const model = await this.route(prompt);
      for (;;) {
        if (controller.signal.aborted) {
          reason = "stopped";
          break;
        }
        if (steps >= this.options.maxSteps) {
          reason = "step-limit";
          break;
        }
        await this.compactIfNeeded();
        const events = store.all();
        const compactions = store.find("compaction");
        const last = compactions[compactions.length - 1];
        const delivering = steps + 1 >= Math.max(1, Math.ceil(this.options.maxSteps * 0.9));
        const baseMessages = deriveModelContext(events, {
          systemPrompt: this.options.systemPrompt,
          compactionThrough: last?.replacedThroughSeq ?? 0,
          summary: last?.summary,
        });
        const messages: ModelMessage[] = delivering
          ? [
              ...baseMessages,
              {
                role: "user",
                content:
                  "You are near your step budget. Wrap up now: do not start new work, summarize what you did, what worked and what is still open, and what the user should know.",
              },
            ]
          : baseMessages;
        let text = "";
        const toolCalls: ModelToolCall[] = [];
        const tools = delivering ? [] : this.toolSpecs();
        for await (const chunk of model.stream({ model: model.id, messages, tools }, controller.signal)) {
          if (chunk.kind === "text") text += chunk.delta;
          if (chunk.kind === "tool") toolCalls.push(chunk.call);
        }
        steps += 1;
        await store.append({ type: "assistant/message", text: redact(text), model: model.id, callIds: toolCalls.map((call) => call.id) });
        if (toolCalls.length === 0) break;
        for (const call of toolCalls) {
          if (calls >= this.options.maxCallsPerTurn) {
            reason = "step-limit";
            break;
          }
          calls += 1;
          await this.runToolCall(call, controller);
        }
        if (reason === "step-limit") break;
      }
    } catch (error) {
      if (controller.signal.aborted) {
        reason = "stopped";
      } else {
        reason = "error";
        const message = error instanceof Error ? error.message : String(error);
        await store.append({ type: "session/error", code: "turn-failed", message });
      }
    } finally {
      this.running = false;
      this.controller = undefined;
      await store.append({ type: "turn/ended", turnId, reason }).catch(() => undefined);
    }
    return { turnId, reason, steps, calls };
  }

  private async runToolCall(call: ModelToolCall, controller: AbortController): Promise<void> {
    const store = this.options.store;
    let args: unknown = {};
    let parseError: string | undefined;
    try {
      args = JSON.parse(call.arguments.length > 0 ? call.arguments : "{}") as unknown;
    } catch {
      parseError = "arguments are not valid JSON";
    }
    await store.append({ type: "tool/call", callId: call.id, name: call.name, args: redactArgs(args) });
    if (parseError !== undefined) {
      await store.append({ type: "tool/result", callId: call.id, name: call.name, output: parseError, isError: true });
      return;
    }
    const risk = this.assess(call.name, args);
    const policy = this.options.approvals.policy({ callId: call.id, name: call.name, risk: risk.level, reason: risk.reason });
    if (policy.kind === "wait") {
      const decision = await this.options.approvals.requestApproval({
        callId: call.id,
        name: call.name,
        risk: risk.level,
        reason: risk.reason,
        signal: controller.signal,
      });
      if (decision.decision === "deny") {
        await store.append({ type: "tool/result", callId: call.id, name: call.name, output: "denied by the user", isError: true });
        return;
      }
      if (decision.decision === "aborted") {
        await store.append({ type: "tool/result", callId: call.id, name: call.name, output: "approval aborted, the turn was stopped", isError: true });
        return;
      }
      if (decision.decision === "timeout") {
        await store.append({ type: "tool/result", callId: call.id, name: call.name, output: "approval timed out with no answer", isError: true });
        return;
      }
    }
    if (controller.signal.aborted) {
      await store.append({ type: "tool/result", callId: call.id, name: call.name, output: "aborted before execution", isError: true });
      return;
    }
    const result = await executeTool({ registry: this.options.registry, name: call.name, args, ctx: { signal: controller.signal } });
    const imagePath = result.image !== undefined ? await this.persistImage(call.id, result.image) : undefined;
    await store.append({
      type: "tool/result",
      callId: call.id,
      name: call.name,
      output: redact(result.output),
      isError: result.isError,
      ...(imagePath !== undefined ? { imagePath } : {}),
    });
  }

  private async persistImage(callId: string, image: { mimeType: string; data: string }): Promise<string | undefined> {
    try {
      const { mkdir, writeFile } = await import("node:fs/promises");
      const { join, resolve } = await import("node:path");
      const dir = resolve(this.options.store.dir, "images");
      await mkdir(dir, { recursive: true });
      const ext = image.mimeType === "image/png" ? "png" : "jpg";
      const path = join(dir, `${callId}.${ext}`);
      await writeFile(path, Buffer.from(image.data, "base64"));
      return path;
    } catch {
      return undefined;
    }
  }

  private assess(name: string, args: unknown): { level: "low" | "medium" | "high"; reason: string } {
    const record = typeof args === "object" && args !== null ? (args as Record<string, unknown>) : {};
    if (name === "run_command" && typeof record.command === "string") {
      const risk = assessCommand(record.command);
      return { level: risk.level, reason: risk.reasons.join(", ") || "runs a shell command" };
    }
    if ((name === "write_file" || name === "read_file") && typeof record.path === "string") {
      const risk = assessPath(record.path, name === "write_file");
      return { level: risk.level, reason: risk.reasons.join(", ") || name };
    }
    const tool = this.options.registry.get(name);
    return { level: tool?.risk ?? "low", reason: `${name} is ${tool?.risk ?? "low"} risk` };
  }

  static maxBatches(): number {
    return TOOL_BATCHES_PER_STEP;
  }
}

export const pendingApprovalsFromStore = (store: SessionStore): { callId: string; name: string }[] =>
  project(store.all()).pendingApprovals.map((pending) => ({ callId: pending.callId, name: pending.name }));

export type { ModelMessage };
