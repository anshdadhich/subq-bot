import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { createServer } from "node:http";
import type { Server } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { loadConfig } from "../src/core/config.ts";
import { BotService } from "../src/bots/service.ts";
import { createBotServer } from "../src/server/server.ts";
import { MemoryService } from "../src/memory/service.ts";
import { Vault } from "../src/vault/vault.ts";

interface FakeModelCall {
  messages: { role: string; content: string; tool_call_id?: string }[];
}

const startFakeSubq = async (): Promise<{ server: Server; baseUrl: string; calls: FakeModelCall[] }> => {
  const calls: FakeModelCall[] = [];
  const server = createServer((request, response) => {
    const chunks: Buffer[] = [];
    request.on("data", (chunk: Buffer) => chunks.push(chunk));
    request.on("end", () => {
      const raw = Buffer.concat(chunks).toString("utf8");
      if ((request.url ?? "").includes("systemone")) {
        const body = JSON.parse(raw) as { state?: string; questions?: { name: string; criteria?: { options?: { name: string }[] } }[] };
        calls.push({ messages: [{ role: "user", content: body.state ?? "" }] });
        const options = body.questions?.[0]?.criteria?.options?.map((option) => option.name) ?? [];
        response.writeHead(200, { "content-type": "application/json" });
        response.end(
          JSON.stringify({
            answers: { route: { type: "choice", choice: options[0] ?? "plan", probabilities: {}, confidence: 1 } },
          }),
        );
        return;
      }
      const body = JSON.parse(raw) as FakeModelCall & { stream?: boolean; tools?: unknown[] };
      calls.push(body);
      response.writeHead(200, { "content-type": "text/event-stream" });
      const hasToolResult = (body.messages ?? []).some((message) => message.role === "tool");
      if (body.tools !== undefined && body.tools.length > 0 && !hasToolResult) {
        response.write(
          'data: {"choices":[{"delta":{"tool_calls":[{"index":0,"id":"call_1","function":{"name":"run_command","arguments":"{\\"command\\":\\"echo fake-run\\"}"}}]},"finish_reason":null}]}\n\n',
        );
        response.write('data: {"choices":[{"delta":{},"finish_reason":"tool_calls"}]}\n\n');
      } else {
        response.write('data: {"choices":[{"delta":{"content":"all done"},"finish_reason":null}]}\n\n');
        response.write('data: {"choices":[{"delta":{},"finish_reason":"stop"}]}\n\n');
      }
      response.end("data: [DONE]\n\n");
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (address === null || typeof address === "string") throw new Error("no address");
  return { server, baseUrl: `http://127.0.0.1:${address.port}/v1`, calls };
};

test("server: run a turn end to end, stream events over SSE, take control", async () => {
  const dir = await mkdtemp(join(tmpdir(), "subq-server-"));
  const fake = await startFakeSubq();
  const cwd = process.cwd();
  process.chdir(dir);
  let bots: BotService | undefined;
  let server: Server | undefined;
  try {
    const config = loadConfig({
      dataDir: "data",
      workspaceRoot: "data/workspace",
      approvalLevel: "full",
      subq: { apiKey: "test", baseUrl: fake.baseUrl, plannerModel: "savant", fastModel: "snap" },
    });
    const memory = new MemoryService(join(dir, "data", "memory"));
    const vault = await Vault.open(join(dir, "data", "vault.json"), "pass");
    bots = new BotService({ config, memory });
    server = createBotServer({ bots, memory, vault });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const address = server.address();
    if (address === null || typeof address === "string") throw new Error("no address");
    const base = `http://127.0.0.1:${address.port}`;

    const state = await fetch(`${base}/api/bots/demo/state`).then((response) => response.json());
    assert.equal(state.botId, "demo");
    assert.equal(state.lastSeq, 1);

    const eventsResponse = await fetch(`${base}/api/bots/demo/events?after_seq=1`);
    assert.equal(eventsResponse.headers.get("content-type"), "text/event-stream");
    const reader = eventsResponse.body?.getReader();
    assert.ok(reader !== undefined);
    let buffer = "";

    const accepted = await fetch(`${base}/api/bots/demo/run`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ prompt: "run a command" }),
    });
    assert.equal(accepted.status, 202);

    const deadline = Date.now() + 20_000;
    while (!buffer.includes("turn/ended") && Date.now() < deadline) {
      const chunk = await reader.read();
      if (chunk.done) break;
      buffer += new TextDecoder().decode(chunk.value);
    }
    assert.match(buffer, /tool\/call/);
    assert.match(buffer, /tool\/result/);
    assert.match(buffer, /turn\/ended/);
    assert.match(buffer, /fake-run/);
    await reader.cancel();

    const after = await fetch(`${base}/api/bots/demo/state`).then((response) => response.json());
    assert.equal(after.running, false);
    assert.equal(after.messages.at(-1).text, "all done");

    const take = await fetch(`${base}/api/bots/demo/control/take`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ holder: "person" }),
    }).then((response) => response.json());
    assert.equal(take.holder, "person");
    assert.equal(take.acquired, true);
    assert.equal(take.owned, true);
    assert.equal(typeof take.leaseId, "string");
    const leaseId = take.leaseId as string;

    const secondTake = await fetch(`${base}/api/bots/demo/control/take`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ holder: "person" }),
    }).then((response) => response.json());
    assert.equal(secondTake.acquired, false);
    assert.equal(secondTake.owned, true);

    const stateWhileHeld = await fetch(`${base}/api/bots/demo/state`).then((response) => response.json());
    assert.equal(stateWhileHeld.control.leaseId, undefined);

    const blocked = await fetch(`${base}/api/bots/demo/run`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ prompt: "should be refused" }),
    });
    assert.equal(blocked.status, 409);
    const blockedBody = (await blocked.json()) as { error: string };
    assert.match(blockedBody.error, /holds the controls/);

    const wrongHeartbeat = await fetch(`${base}/api/bots/demo/control/heartbeat`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ leaseId: "not-the-lease" }),
    });
    assert.equal(wrongHeartbeat.status, 409);

    const kept = await fetch(`${base}/api/bots/demo/control/heartbeat`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ leaseId }),
    });
    assert.equal(kept.status, 200);

    const wrongRelease = await fetch(`${base}/api/bots/demo/control/release`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ leaseId: "not-the-lease" }),
    });
    assert.equal(wrongRelease.status, 409);

    const release = await fetch(`${base}/api/bots/demo/control/release`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ leaseId }),
    });
    assert.equal(release.status, 200);

    const stale = await fetch(`${base}/api/bots/demo/control/release`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ leaseId }),
    });
    assert.equal(stale.status, 409);

    const memoryAdded = await fetch(`${base}/api/bots/demo/memory`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ text: "likes tests" }),
    }).then((response) => response.json());
    assert.deepEqual(memoryAdded.notes, ["likes tests"]);

    const html = await fetch(`${base}/`).then((response) => response.text());
    assert.match(html, /SubQ Bot/);
  } finally {
    process.chdir(cwd);
    await bots?.close();
    server?.closeAllConnections();
    server?.close();
    fake.server.closeAllConnections();
    fake.server.close();
    await rm(dir, { recursive: true, force: true });
  }
});
