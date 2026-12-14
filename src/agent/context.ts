import type { SessionEvent } from "../core/events.ts";

export interface ModelToolCall {
  id: string;
  name: string;
  arguments: string;
}

export interface ModelMessage {
  role: "system" | "user" | "assistant" | "tool";
  content: string;
  toolCalls?: ModelToolCall[];
  toolCallId?: string;
}

export interface DeriveOptions {
  systemPrompt: string;
  compactionThrough: number;
  summary: string | undefined;
  maxToolOutputChars?: number;
}

const TOOL_OUTPUT_DEFAULT = 8_000;

export const deriveModelContext = (events: SessionEvent[], options: DeriveOptions): ModelMessage[] => {
  const messages: ModelMessage[] = [];
  if (options.summary !== undefined) {
    messages.push({ role: "user", content: `Summary of the earlier conversation:\n${options.summary}` });
  }
  const limit = options.maxToolOutputChars ?? TOOL_OUTPUT_DEFAULT;
  const visible = events.filter((event) => event.seq > options.compactionThrough);
  let index = 0;
  while (index < visible.length) {
    const event = visible[index];
    if (event === undefined) break;
    if (event.type === "user/message") {
      messages.push({ role: "user", content: event.text });
      index += 1;
      continue;
    }
    if (event.type === "assistant/message") {
      messages.push({ role: "assistant", content: event.text });
      index += 1;
      continue;
    }
    if (event.type === "tool/call" || event.type === "tool/result") {
      const calls: ModelToolCall[] = [];
      const results = new Map<string, { output: string; isError: boolean }>();
      while (index < visible.length) {
        const entry = visible[index];
        if (entry === undefined || (entry.type !== "tool/call" && entry.type !== "tool/result")) break;
        if (entry.type === "tool/call") calls.push({ id: entry.callId, name: entry.name, arguments: JSON.stringify(entry.args) });
        else results.set(entry.callId, { output: entry.output, isError: entry.isError });
        index += 1;
      }
      if (calls.length > 0) messages.push({ role: "assistant", content: "", toolCalls: calls });
      for (const call of calls) {
        const result = results.get(call.id);
        const output = result?.output ?? "interrupted: no result was recorded for this call";
        const clipped = output.length > limit ? output.slice(0, limit) + "\n... truncated" : output;
        messages.push({
          role: "tool",
          content: (result === undefined || result.isError ? "ERROR: " : "") + clipped,
          toolCallId: call.id,
        });
      }
      continue;
    }
    index += 1;
  }
  return [{ role: "system", content: options.systemPrompt }, ...messages];
};

export const estimateChars = (messages: ModelMessage[]): number =>
  messages.reduce((total, message) => total + message.content.length + JSON.stringify(message.toolCalls ?? []).length, 0);
