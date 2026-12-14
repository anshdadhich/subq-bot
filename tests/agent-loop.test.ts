import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { SessionStore } from "../src/core/store.ts";
import { project } from "../src/core/projection.ts";
import { deriveModelContext } from "../src/agent/context.ts";
import { AgentLoop } from "../src/agent/loop.ts";
import { ApprovalService } from "../src/agent/approvals.ts";
import { StaticChatModel, StaticDecisionModel } from "../src/agent/model.ts";
import type { ChatChunk } from "../src/agent/model.ts";
import { ToolRegistry } from "../src/tools/types.ts";
import type { ToolDefinition } from "../src/tools/types.ts";

const tempDir = async (): Promise<string> => await mkdtemp(join(tmpdir(), "subq-test-"));

const echoTool = (calls: { count: number }): ToolDefinition<{ text: string }> => ({
  name: "echo",
  description: "Echo text back",
  parameters: {
    type: "object",
    properties: { text: { type: "string" } },
    required: ["text"],
    additionalProperties: false,
  },
  parse(input) {
    return { text: String(input.text) };
  },
  async execute(input) {
    calls.count += 1;
    return { output: `echo: ${input.text}`, isError: false };
  },
});

const dangerousTool: ToolDefinition<Record<string, never>> = {
  name: "self_destruct",
  description: "A high risk action",
  risk: "high",
  parameters: { type: "object", properties: {}, additionalProperties: false },
  parse() {
    return {};
  },
  async execute() {
    return { output: "boom", isError: false };
  },
};

const toolCall = (id: string, name: string, args: Record<string, unknown>): ChatChunk => ({
  kind: "tool",
  call: { id, name, arguments: JSON.stringify(args) },
});

const makeLoop = async (options: {
  dir: string;
  script: ChatChunk[][];
  level?: "ask" | "edits" | "auto" | "full";
  registry?: ToolRegistry;
  calls?: { count: number };
  maxSteps?: number;
  contextLimitChars?: number;
  approvalTimeoutMs?: number;
}) => {
  const store = await SessionStore.open(options.dir);
  const calls = options.calls ?? { count: 0 };
  const registry = options.registry ?? new ToolRegistry();
  if (registry.get("echo") === undefined) registry.register(echoTool(calls));
  if (registry.get("self_destruct") === undefined) registry.register(dangerousTool);
  const approvals = new ApprovalService({
    level: options.level ?? "auto",
    store,
    ...(options.approvalTimeoutMs !== undefined ? { timeoutMs: options.approvalTimeoutMs } : {}),
  });
  let turn = 0;
  const planner = new StaticChatModel("planner", options.script);
  const loop = new AgentLoop({
    store,
    planner,
    fast: planner,
    router: new StaticDecisionModel("plan"),
    registry,
    approvals,
    systemPrompt: "test",
    maxSteps: options.maxSteps ?? 10,
    maxCallsPerTurn: 20,
    contextLimitChars: options.contextLimitChars ?? 1_000_000,
    compactionTriggerRatio: 0.75,
  });
  void turn;
  return { store, loop, approvals, calls, registry };
};

test("session store appends dense events and repairs a torn tail", async () => {
  const dir = await tempDir();
  try {
    const store = await SessionStore.open(dir);
    await store.append({ type: "user/message", text: "one", source: "human" });
    await store.append({ type: "user/message", text: "two", source: "human" });
    assert.deepEqual(store.all().map((event) => event.seq), [1, 2]);
    const { appendFile } = await import("node:fs/promises");
    await appendFile(store.file, '{"seq":3,"ts":"x","type":"user/me', "utf8");
    const reopened = await SessionStore.open(dir);
    assert.equal(reopened.all().length, 2);
    await reopened.append({ type: "user/message", text: "three", source: "human" });
    assert.deepEqual(reopened.all().map((event) => event.seq), [1, 2, 3]);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("every tool call gets exactly one result, including unknown tools and bad JSON", async () => {
  const dir = await tempDir();
  try {
    const { store, loop } = await makeLoop({
      dir,
      script: [
        [toolCall("c1", "echo", { text: "hi" }), toolCall("c2", "missing_tool", {})],
        [{ kind: "tool", call: { id: "c3", name: "echo", arguments: "{not json" } }],
        [{ kind: "text", delta: "done" }, { kind: "done", finishReason: "stop" }],
      ],
    });
    const result = await loop.runTurn("do it");
    assert.equal(result.reason, "done");
    const calls = store.find("tool/call").map((event) => event.callId);
    const results = store.find("tool/result").map((event) => event.callId);
    assert.deepEqual(calls, ["c1", "c2", "c3"]);
    assert.deepEqual(results, ["c1", "c2", "c3"]);
    assert.equal(store.find("tool/result")[1]?.isError, true);
    assert.equal(store.find("tool/result")[2]?.isError, true);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("high risk tools wait for approval, deny still logs one result", async () => {
  const dir = await tempDir();
  try {
    const { store, loop, approvals } = await makeLoop({
      dir,
      level: "auto",
      script: [[toolCall("a1", "self_destruct", {})], [{ kind: "text", delta: "stopped" }, { kind: "done", finishReason: "stop" }]],
    });
    const turn = loop.runTurn("danger");
    for (let attempt = 0; attempt < 50 && approvals.pending().length === 0; attempt += 1) {
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    assert.deepEqual(approvals.pending(), ["a1"]);
    assert.equal(project(store.all()).pendingApprovals.length, 1);
    assert.equal(store.find("tool/result").length, 0);
    await approvals.resolve("a1", "deny", "once");
    const result = await turn;
    assert.equal(result.reason, "done");
    const logged = store.find("tool/result");
    assert.equal(logged.length, 1);
    assert.equal(logged[0]?.isError, true);
    assert.equal(logged[0]?.output, "denied by the user");
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("approval with session scope grants the tool for the rest of the session", async () => {
  const dir = await tempDir();
  try {
    const { loop, approvals, store } = await makeLoop({
      dir,
      level: "auto",
      script: [
        [toolCall("s1", "self_destruct", {})],
        [toolCall("s2", "self_destruct", {})],
        [{ kind: "text", delta: "ok" }, { kind: "done", finishReason: "stop" }],
      ],
    });
    const turn = loop.runTurn("danger twice");
    for (let attempt = 0; attempt < 50 && approvals.pending().length === 0; attempt += 1) {
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    await approvals.resolve("s1", "allow", "session");
    const result = await turn;
    assert.equal(result.reason, "done");
    assert.equal(store.find("tool/result").length, 2);
    assert.equal(store.find("tool/result").every((event) => !event.isError), true);
    assert.equal(approvals.pending().length, 0);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("full access level runs high risk tools without waiting", async () => {
  const dir = await tempDir();
  try {
    const { loop, approvals, store } = await makeLoop({
      dir,
      level: "full",
      script: [[toolCall("f1", "self_destruct", {})], [{ kind: "text", delta: "ok" }, { kind: "done", finishReason: "stop" }]],
    });
    const result = await loop.runTurn("go");
    assert.equal(result.reason, "done");
    assert.equal(approvals.pending().length, 0);
    assert.equal(store.find("tool/result")[0]?.isError, false);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("compaction is additive and shadows earlier events in the model context", async () => {
  const dir = await tempDir();
  try {
    const big = "x".repeat(4_000);
    const script: ChatChunk[][] = [];
    for (let index = 0; index < 10; index += 1) {
      script.push([toolCall(`e${index}`, "echo", { text: big })]);
    }
    script.push([{ kind: "text", delta: "done" }, { kind: "done", finishReason: "stop" }]);
    const { store, loop } = await makeLoop({ dir, script, contextLimitChars: 12_000 });
    await loop.runTurn("long task");
    const compactions = store.find("compaction");
    assert.ok(compactions.length >= 1, "expected at least one compaction");
    const last = compactions[compactions.length - 1];
    assert.ok(last !== undefined);
    assert.ok(last.replacedThroughSeq > 0);
    assert.ok(store.all().length > last.replacedThroughSeq);
    const context = deriveModelContext(store.all(), {
      systemPrompt: "s",
      compactionThrough: last.replacedThroughSeq,
      summary: last.summary,
    });
    assert.equal(context[1]?.content.startsWith("Summary of the earlier conversation"), true);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("step limit ends the turn with step-limit", async () => {
  const dir = await tempDir();
  try {
    const script: ChatChunk[][] = [];
    for (let index = 0; index < 5; index += 1) script.push([toolCall(`l${index}`, "echo", { text: "loop" })]);
    const { loop, store } = await makeLoop({ dir, script, maxSteps: 3 });
    const result = await loop.runTurn("loop forever");
    assert.equal(result.reason, "step-limit");
    assert.equal(result.steps, 3);
    assert.equal(store.find("turn/ended")[0]?.reason, "step-limit");
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("stop aborts the turn and logs a stopped reason", async () => {
  const dir = await tempDir();
  try {
    const script: ChatChunk[][] = [];
    for (let index = 0; index < 10_000; index += 1) script.push([toolCall(`t${index}`, "echo", { text: "again" })]);
    const { loop, store } = await makeLoop({ dir, script, maxSteps: 10_000 });
    const running = loop.runTurn("stop me");
    await new Promise((resolve) => setTimeout(resolve, 20));
    loop.stop();
    const result = await running;
    assert.equal(result.reason, "stopped");
    assert.equal(store.find("turn/ended")[0]?.reason, "stopped");
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("one turn at a time per loop", async () => {
  const dir = await tempDir();
  try {
    const { loop } = await makeLoop({ dir, script: [[{ kind: "text", delta: "ok" }, { kind: "done", finishReason: "stop" }]] });
    const first = loop.runTurn("first");
    await assert.rejects(async () => await loop.runTurn("second"));
    await first;
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("stop interrupts a pending approval instead of hanging", async () => {
  const dir = await tempDir();
  try {
    const { loop, approvals, store } = await makeLoop({
      dir,
      script: [[toolCall("p1", "self_destruct", {})]],
    });
    const running = loop.runTurn("needs approval");
    for (let attempt = 0; attempt < 100 && approvals.pending().length === 0; attempt += 1) {
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    assert.deepEqual(approvals.pending(), ["p1"]);
    loop.stop();
    const result = await Promise.race([
      running,
      new Promise<never>((_, reject) => setTimeout(() => reject(new Error("turn did not stop")), 5_000)),
    ]);
    assert.equal(result.reason, "stopped");
    const logged = store.find("tool/result");
    assert.equal(logged.length, 1);
    assert.equal(logged[0]?.isError, true);
    assert.match(logged[0]?.output ?? "", /aborted/);
    assert.deepEqual(approvals.pending(), []);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("a pending approval times out and the turn continues", async () => {
  const dir = await tempDir();
  try {
    const { loop, store } = await makeLoop({
      dir,
      approvalTimeoutMs: 80,
      script: [[toolCall("p2", "self_destruct", {})], [{ kind: "text", delta: "wrapped up" }, { kind: "done", finishReason: "stop" }]],
    });
    const result = await loop.runTurn("needs approval");
    assert.equal(result.reason, "done");
    const logged = store.find("tool/result");
    assert.equal(logged.length, 1);
    assert.equal(logged[0]?.isError, true);
    assert.match(logged[0]?.output ?? "", /timed out/);
    assert.equal(store.find("approval/resolved")[0]?.decision, "deny");
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("opening a crashed session repairs unpaired tool calls and an open turn", async () => {
  const dir = await tempDir();
  try {
    const store = await SessionStore.open(dir);
    await store.append({ type: "turn/started", turnId: "t1" });
    await store.append({ type: "tool/call", callId: "x1", name: "echo", args: { text: "hi" } });
    const reopened = await SessionStore.open(dir);
    const results = reopened.find("tool/result");
    assert.equal(results.length, 1);
    assert.equal(results[0]?.callId, "x1");
    assert.equal(results[0]?.isError, true);
    assert.match(results[0]?.output ?? "", /interrupted/);
    assert.equal(reopened.find("turn/ended")[0]?.turnId, "t1");
    const again = await SessionStore.open(dir);
    assert.equal(again.find("tool/result").length, 1);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("parallel tool calls are grouped into one assistant message", async () => {
  const dir = await tempDir();
  try {
    const { store, loop } = await makeLoop({
      dir,
      script: [
        [toolCall("g1", "echo", { text: "a" }), toolCall("g2", "echo", { text: "b" })],
        [{ kind: "text", delta: "done" }, { kind: "done", finishReason: "stop" }],
      ],
    });
    await loop.runTurn("two calls");
    const context = deriveModelContext(store.all(), { systemPrompt: "s", compactionThrough: 0, summary: undefined });
    const assistantWithCalls = context.filter((message) => message.toolCalls !== undefined);
    assert.equal(assistantWithCalls.length, 1);
    assert.deepEqual(
      assistantWithCalls[0]?.toolCalls?.map((call) => call.id),
      ["g1", "g2"],
    );
    const toolMessages = context.filter((message) => message.role === "tool");
    assert.deepEqual(
      toolMessages.map((message) => message.toolCallId),
      ["g1", "g2"],
    );
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
