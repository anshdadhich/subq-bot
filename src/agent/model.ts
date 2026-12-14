import type { JsonSchema } from "../tools/schema.ts";
import type { ModelMessage, ModelToolCall } from "./context.ts";

export interface ToolSpec {
  name: string;
  description: string;
  parameters: JsonSchema;
}

export interface ChatRequest {
  model: string;
  messages: ModelMessage[];
  tools: ToolSpec[];
}

export type ChatChunk =
  | { kind: "text"; delta: string }
  | { kind: "tool"; call: ModelToolCall }
  | { kind: "done"; finishReason: string };

export interface ChatModel {
  readonly id: string;
  stream(request: ChatRequest, signal: AbortSignal): AsyncIterable<ChatChunk>;
}

export interface DecisionRequest {
  question: string;
  options: string[];
}

export interface DecisionModel {
  decide(request: DecisionRequest, signal: AbortSignal): Promise<{ choice: string; confidence: number }>;
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const toWireMessage = (message: ModelMessage): Record<string, unknown> => {
  if (message.role === "tool") {
    return { role: "tool", tool_call_id: message.toolCallId ?? "", content: message.content };
  }
  if (message.role === "assistant" && message.toolCalls !== undefined && message.toolCalls.length > 0) {
    return {
      role: "assistant",
      content: message.content,
      tool_calls: message.toolCalls.map((call) => ({
        id: call.id,
        type: "function",
        function: { name: call.name, arguments: call.arguments },
      })),
    };
  }
  return { role: message.role, content: message.content };
};

interface ToolCallAccumulator {
  id: string;
  name: string;
  arguments: string;
}

export class SubqChatModel implements ChatModel {
  readonly id: string;
  private readonly baseUrl: string;
  private readonly apiKey: string;
  private readonly maxRetries: number;

  constructor(options: { model: string; baseUrl?: string; apiKey?: string; maxRetries?: number }) {
    this.id = options.model;
    this.baseUrl = (options.baseUrl ?? "https://api.subq.ai/v1").replace(/\/$/, "");
    this.apiKey = options.apiKey ?? "";
    this.maxRetries = options.maxRetries ?? 2;
  }

  async *stream(request: ChatRequest, signal: AbortSignal): AsyncIterable<ChatChunk> {
    let attempt = 0;
    for (;;) {
      try {
        yield* this.attempt(request, signal);
        return;
      } catch (error) {
        if (signal.aborted) throw error;
        const retryable = error instanceof HttpError ? error.retryable : false;
        if (!retryable || attempt >= this.maxRetries) throw error;
        attempt += 1;
        await new Promise((resolve) => setTimeout(resolve, 500 * 2 ** attempt));
      }
    }
  }

  private async *attempt(request: ChatRequest, signal: AbortSignal): AsyncIterable<ChatChunk> {
    const body = {
      model: request.model,
      messages: request.messages.map(toWireMessage),
      stream: true,
      ...(request.tools.length > 0
        ? {
            tools: request.tools.map((tool) => ({
              type: "function",
              function: { name: tool.name, description: tool.description, parameters: tool.parameters },
            })),
            tool_choice: "auto",
          }
        : {}),
    };
    const response = await fetch(`${this.baseUrl}/chat/completions`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        accept: "text/event-stream",
        ...(this.apiKey.length > 0 ? { authorization: `Bearer ${this.apiKey}` } : {}),
      },
      body: JSON.stringify(body),
      signal,
    });
    if (!response.ok || response.body === null) {
      const text = await response.text().catch(() => "");
      throw new HttpError(response.status, `SubQ request failed (${response.status}): ${text.slice(0, 500)}`);
    }
    const pending = new Map<number, ToolCallAccumulator>();
    const emitted = new Set<number>();
    const readAll = async (): Promise<string> => await response.text();
    const flushTool = (index: number): ChatChunk | undefined => {
      const call = pending.get(index);
      if (call === undefined || emitted.has(index)) return undefined;
      emitted.add(index);
      return { kind: "tool", call: { id: call.id, name: call.name, arguments: call.arguments } };
    };
    let buffer = "";
    let finishReason = "stop";
    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        const lines = buffer.split("\n");
        buffer = lines.pop() ?? "";
        for (const line of lines) {
          const trimmed = line.trim();
          if (!trimmed.startsWith("data:")) continue;
          const data = trimmed.slice(5).trim();
          if (data === "[DONE]") continue;
          let parsed: unknown;
          try {
            parsed = JSON.parse(data) as unknown;
          } catch {
            throw new Error("malformed stream chunk from SubQ");
          }
          if (!isRecord(parsed)) continue;
          const choices = parsed.choices;
          if (!Array.isArray(choices) || choices.length === 0) continue;
          const choice = choices[0];
          if (!isRecord(choice)) continue;
          if (typeof choice.finish_reason === "string") finishReason = choice.finish_reason;
          const delta = choice.delta;
          if (!isRecord(delta)) continue;
          if (typeof delta.content === "string" && delta.content.length > 0) {
            yield { kind: "text", delta: delta.content };
          }
          const toolCalls = delta.tool_calls;
          if (Array.isArray(toolCalls)) {
            for (const raw of toolCalls) {
              if (!isRecord(raw)) continue;
              const index = typeof raw.index === "number" ? raw.index : 0;
              const existing = pending.get(index) ?? { id: "", name: "", arguments: "" };
              if (typeof raw.id === "string" && raw.id.length > 0) existing.id = raw.id;
              const fn = raw.function;
              if (isRecord(fn)) {
                if (typeof fn.name === "string" && fn.name.length > 0) existing.name += fn.name;
                if (typeof fn.arguments === "string") existing.arguments += fn.arguments;
              }
              pending.set(index, existing);
            }
          }
        }
      }
      void readAll;
      for (const index of [...pending.keys()].sort((a, b) => a - b)) {
        const chunk = flushTool(index);
        if (chunk !== undefined) yield chunk;
      }
      yield { kind: "done", finishReason };
    } finally {
      reader.releaseLock();
    }
  }
}

export class HttpError extends Error {
  readonly status: number;
  readonly retryable: boolean;

  constructor(status: number, message: string) {
    super(message);
    this.name = "HttpError";
    this.status = status;
    this.retryable = status === 429 || status >= 500;
  }
}

export class SubqDecisionModel implements DecisionModel {
  private readonly model: string;
  private readonly baseUrl: string;
  private readonly apiKey: string;

  constructor(options: { model: string; baseUrl?: string; apiKey?: string }) {
    this.model = options.model;
    this.baseUrl = (options.baseUrl ?? "https://api.subq.ai/v1").replace(/\/$/, "");
    this.apiKey = options.apiKey ?? "";
  }

  async decide(request: DecisionRequest, signal: AbortSignal): Promise<{ choice: string; confidence: number }> {
    if (request.options.length < 2) return { choice: request.options[0] ?? "", confidence: 0 };
    const body = {
      model: this.model,
      state: request.question,
      questions: [
        {
          name: "route",
          type: "choice",
          instructions: "Pick the option that best fits the state.",
          criteria: { options: request.options.map((option) => ({ name: option, description: option })) },
        },
      ],
    };
    const response = await fetch(`${this.baseUrl}/systemone`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        ...(this.apiKey.length > 0 ? { authorization: `Bearer ${this.apiKey}` } : {}),
      },
      body: JSON.stringify(body),
      signal,
    });
    if (!response.ok) {
      const text = await response.text().catch(() => "");
      throw new HttpError(response.status, `SubQ decision failed (${response.status}): ${text.slice(0, 300)}`);
    }
    const parsed = (await response.json()) as { answers?: { route?: { choice?: string; confidence?: number } } };
    const answer = parsed.answers?.route;
    if (answer?.choice === undefined) throw new Error("SubQ decision returned no choice");
    return { choice: answer.choice, confidence: answer.confidence ?? 0 };
  }
}

export class StaticChatModel implements ChatModel {
  readonly id: string;
  private readonly script: ChatChunk[][];
  private turn = 0;

  constructor(id: string, script: ChatChunk[][]) {
    this.id = id;
    this.script = script;
  }

  async *stream(): AsyncIterable<ChatChunk> {
    const chunks = this.script[Math.min(this.turn, this.script.length - 1)] ?? [];
    this.turn += 1;
    for (const chunk of chunks) yield chunk;
  }
}

export class StaticDecisionModel implements DecisionModel {
  private readonly choice: string;

  constructor(choice: string) {
    this.choice = choice;
  }

  async decide(request: DecisionRequest): Promise<{ choice: string; confidence: number }> {
    return { choice: request.options.includes(this.choice) ? this.choice : (request.options[0] ?? ""), confidence: 1 };
  }
}
