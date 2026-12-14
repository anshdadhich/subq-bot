import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { TakeControlLease, CONTROL_TTL_MS } from "../src/bots/control.ts";
import { MemoryService } from "../src/memory/service.ts";
import { Vault } from "../src/vault/vault.ts";
import { nextRun, cronMatches, RoutineService } from "../src/routines/service.ts";
import type { Routine } from "../src/routines/service.ts";
import { RoomService } from "../src/rooms/service.ts";
import { project } from "../src/core/projection.ts";
import type { SessionEvent } from "../src/core/events.ts";

const tempDir = async (): Promise<string> => await mkdtemp(join(tmpdir(), "subq-test-"));

test("take-control lease: held blocks the bot, heartbeat keeps it, silence expires it", () => {
  const lease = new TakeControlLease();
  const started = 1_000_000;
  const first = lease.acquire("person", started);
  assert.equal(first.acquired, true);
  assert.equal(first.owned, true);
  assert.ok(first.leaseId !== undefined);
  const leaseId = first.leaseId;
  assert.equal(lease.held(started + 10), true);
  assert.equal(lease.current(started + 10), "person");
  const again = lease.acquire("person", started + 5);
  assert.equal(again.acquired, false);
  assert.equal(again.owned, true);
  const other = lease.acquire("someone-else", started + 6);
  assert.equal(other.owned, false);
  assert.equal(lease.heartbeat(leaseId, started + CONTROL_TTL_MS - 1), true);
  assert.equal(lease.held(started + CONTROL_TTL_MS + 10), true);
  assert.equal(lease.held(started + CONTROL_TTL_MS * 2 + 20), false);
  assert.equal(lease.heartbeat(leaseId, started + CONTROL_TTL_MS * 2 + 30), false);
  assert.equal(lease.release("wrong-lease"), false);
  const renewed = lease.acquire("person", started + CONTROL_TTL_MS * 2 + 40);
  assert.equal(renewed.acquired, true);
  assert.ok(renewed.leaseId !== undefined);
  assert.equal(lease.release(renewed.leaseId), true);
  assert.equal(lease.held(), false);
});

test("memory notes persist, dedupe, recall and remove", async () => {
  const dir = await tempDir();
  try {
    const memory = new MemoryService(dir);
    await memory.add("bot1", "The user prefers TypeScript");
    await memory.add("bot1", "The deploy target is Daytona");
    await memory.add("bot1", "The user prefers TypeScript");
    assert.deepEqual(await memory.list("bot1"), ["The user prefers TypeScript", "The deploy target is Daytona"]);
    assert.deepEqual((await memory.recall("bot1", "typescript")).slice(0, 1), ["The user prefers TypeScript"]);
    assert.match(await memory.promptBlock("bot1", "deploy"), /Daytona/);
    assert.equal(await memory.remove("bot1", "The deploy target is Daytona"), true);
    assert.deepEqual(await memory.list("bot1"), ["The user prefers TypeScript"]);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("vault encrypts values at rest and round-trips with the passphrase", async () => {
  const dir = await tempDir();
  try {
    const path = join(dir, "vault.json");
    const vault = await Vault.open(path, "correct horse");
    await vault.set("github", "ghp_secret_value");
    const raw = await (await import("node:fs/promises")).readFile(path, "utf8");
    assert.equal(raw.includes("ghp_secret_value"), false);
    const reopened = await Vault.open(path, "correct horse");
    assert.equal(reopened.get("github"), "ghp_secret_value");
    const wrong = await Vault.open(path, "wrong passphrase");
    assert.equal(wrong.get("github"), undefined);
    assert.deepEqual(reopened.keys(), ["github"]);
    assert.equal(await reopened.remove("github"), true);
    assert.deepEqual(reopened.keys(), []);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("vault refuses to store without a passphrase", async () => {
  const dir = await tempDir();
  try {
    const vault = await Vault.open(join(dir, "vault.json"), "");
    await assert.rejects(async () => await vault.set("k", "v"));
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("cron matching and next run times", () => {
  const date = new Date(2026, 11, 13, 9, 30, 0);
  assert.equal(cronMatches("30 9 * * *", date), true);
  assert.equal(cronMatches("0 9 * * *", date), false);
  const next = nextRun({ kind: "daily", hour: 9, minute: 30 }, date);
  assert.equal(next.getDate(), 14);
  const interval = nextRun({ kind: "interval", everyMs: 60_000 }, date);
  assert.equal(interval.getTime() - date.getTime(), 60_000);
});

test("routines fire when due, reschedule, and persist", async () => {
  const dir = await tempDir();
  try {
    const path = join(dir, "routines.json");
    const fired: string[] = [];
    const service = new RoutineService({ path, runner: async (routine) => fired.push(routine.prompt) });
    await service.load();
    const routine = await service.add({ botId: "b1", prompt: "daily check", schedule: { kind: "interval", everyMs: 60_000 } });
    await service.tick(new Date(Date.parse(routine.nextRunAt) - 1_000));
    assert.deepEqual(fired, []);
    await service.tick(new Date(Date.parse(routine.nextRunAt) + 1_000));
    assert.deepEqual(fired, ["daily check"]);
    const reloaded = new RoutineService({ path, runner: async () => undefined });
    await reloaded.load();
    assert.equal(reloaded.list().length, 1);
    assert.ok((reloaded.list()[0] as Routine).lastRunAt !== undefined);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("a slow routine tick does not overlap the next one", async () => {
  const dir = await tempDir();
  try {
    let running = 0;
    let maxRunning = 0;
    let started = 0;
    let release: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const service = new RoutineService({
      path: join(dir, "routines.json"),
      runner: async () => {
        started += 1;
        running += 1;
        maxRunning = Math.max(maxRunning, running);
        await gate;
        running -= 1;
      },
    });
    await service.load();
    await service.add({ botId: "b1", prompt: "slow one", schedule: { kind: "interval", everyMs: 1_000 } });
    service.start(10);
    await new Promise((resolve) => setTimeout(resolve, 1_200));
    release();
    service.stop();
    await new Promise((resolve) => setTimeout(resolve, 50));
    assert.equal(started, 1);
    assert.equal(maxRunning, 1);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("rooms assign tasks only to members and run them in order", async () => {
  const dir = await tempDir();
  try {
    const executed: string[] = [];
    const rooms = new RoomService({
      path: join(dir, "rooms.json"),
      execute: async (botId, task) => {
        executed.push(`${botId}:${task}`);
        return "ok";
      },
    });
    await rooms.load();
    const room = await rooms.create({ name: "build", leaderBotId: "lead", memberBotIds: ["a", "b"] });
    await assert.rejects(async () => await rooms.assign(room.id, "stranger", "task"));
    await rooms.assign(room.id, "a", "first");
    await rooms.assign(room.id, "b", "second");
    const one = await rooms.runNext(room.id);
    const two = await rooms.runNext(room.id);
    assert.equal(one?.status, "done");
    assert.equal(two?.status, "done");
    assert.deepEqual(executed, ["a:first", "b:second"]);
    assert.equal(await rooms.runNext(room.id), undefined);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("projection derives messages, results, pending approvals and control holder", () => {
  const events: SessionEvent[] = [
    { seq: 1, ts: "t", type: "session/created", botId: "b", title: "b", workspace: "w" },
    { seq: 2, ts: "t", type: "user/message", text: "hi", source: "human" },
    { seq: 3, ts: "t", type: "assistant/message", text: "working", model: "m", callIds: ["c1"] },
    { seq: 4, ts: "t", type: "tool/call", callId: "c1", name: "echo", args: { text: "x" } },
    { seq: 5, ts: "t", type: "approval/requested", callId: "c1", name: "echo", reason: "risky", risk: "high" },
    { seq: 6, ts: "t", type: "control/taken", holder: "person" },
  ];
  const view = project(events);
  assert.deepEqual(view.messages, [
    { role: "human", text: "hi" },
    { role: "assistant", text: "working" },
  ]);
  assert.equal(view.pendingApprovals.length, 1);
  assert.equal(view.toolCalls[0]?.result, undefined);
  assert.equal(view.controlHolder, "person");
});
