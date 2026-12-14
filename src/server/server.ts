import { createServer } from "node:http";
import type { IncomingMessage, Server, ServerResponse } from "node:http";
import { readFile } from "node:fs/promises";
import { join, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import type { ApprovalDecision, ApprovalScope, SessionEvent } from "../core/events.ts";
import { project } from "../core/projection.ts";
import type { BotRun, BotService } from "../bots/service.ts";
import { CONTROL_TTL_MS } from "../bots/control.ts";
import type { MemoryService } from "../memory/service.ts";
import type { Vault } from "../vault/vault.ts";
import { registerSecret } from "../core/redact.ts";

const WEB_DIR = fileURLToPath(new URL("../../web", import.meta.url));

const CONTENT_TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".svg": "image/svg+xml",
};

export interface ServerDeps {
  bots: BotService;
  memory: MemoryService;
  vault: Vault;
}

const json = (response: ServerResponse, status: number, body: unknown): void => {
  response.writeHead(status, { "content-type": "application/json; charset=utf-8" });
  response.end(JSON.stringify(body));
};

const readBody = async (request: IncomingMessage): Promise<unknown> => {
  const chunks: Buffer[] = [];
  for await (const chunk of request) chunks.push(chunk as Buffer);
  const text = Buffer.concat(chunks).toString("utf8");
  if (text.trim().length === 0) return {};
  try {
    return JSON.parse(text) as unknown;
  } catch {
    throw new Error("invalid JSON body");
  }
};

const asRecord = (value: unknown): Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : {};

const asString = (value: unknown): string | undefined => (typeof value === "string" && value.length > 0 ? value : undefined);

const sseWrite = (response: ServerResponse, event: SessionEvent): boolean =>
  response.write(`event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`);

export const createBotServer = (deps: ServerDeps): Server => {
  const { bots, memory, vault } = deps;
  const sseClients = new Map<string, Set<ServerResponse>>();

  const sessionState = (run: BotRun): Record<string, unknown> => {
    const view = project(run.store.all());
    return {
      botId: run.bot.id,
      sessionId: run.sessionId,
      workspace: run.workspace,
      lastSeq: run.store.lastSeq,
      messages: view.messages,
      toolCalls: view.toolCalls,
      pendingApprovals: view.pendingApprovals,
      activeTurn: view.activeTurn,
      control: (() => {
        const { leaseId, ...state } = run.control.state();
        void leaseId;
        return state;
      })(),
      controlTtlMs: CONTROL_TTL_MS,
      running: run.loop.isRunning(),
    };
  };

  const handle = async (request: IncomingMessage, response: ServerResponse): Promise<void> => {
    const url = new URL(request.url ?? "/", "http://localhost");
    const path = url.pathname;
    const method = request.method ?? "GET";

    if (path === "/api/health") {
      json(response, 200, { ok: true });
      return;
    }

    if (path === "/api/bots" && method === "GET") {
      json(response, 200, { bots: await bots.listBots() });
      return;
    }

    const botMatch = /^\/api\/bots\/([^/]+)\/(.+)$/.exec(path);
    if (botMatch !== null) {
      const botId = decodeURIComponent(botMatch[1] ?? "");
      const action = botMatch[2] ?? "";
      const known = new Set([
        "state",
        "image",
        "events",
        "run",
        "stop",
        "approve",
        "control/take",
        "control/heartbeat",
        "control/release",
        "memory",
        "vault",
      ]);
      if (!known.has(action)) {
        json(response, 404, { error: `no route for ${method} ${path}` });
        return;
      }
      const run = await bots.createRun(botId);

      if (action === "state" && method === "GET") {
        json(response, 200, sessionState(run));
        return;
      }

      if (action === "image" && method === "GET") {
        const requested = url.searchParams.get("path");
        if (requested === null) {
          json(response, 400, { error: "path is required" });
          return;
        }
        const imageDir = join(run.store.dir, "images");
        const file = resolve(requested);
        if (!file.startsWith(imageDir + sep)) {
          json(response, 403, { error: "only images from this session can be read" });
          return;
        }
        try {
          const content = await readFile(file);
          const ext = file.slice(file.lastIndexOf(".")).toLowerCase();
          response.writeHead(200, {
            "content-type": ext === ".png" ? "image/png" : "image/jpeg",
            "cache-control": "no-store",
          });
          response.end(content);
        } catch {
          json(response, 404, { error: "image not found" });
        }
        return;
      }

      if (action === "events" && method === "GET") {
        const after = Number(url.searchParams.get("after_seq") ?? "0");
        response.writeHead(200, {
          "content-type": "text/event-stream",
          "cache-control": "no-cache",
          connection: "keep-alive",
        });
        response.flushHeaders();
        for (const event of run.store.after(Number.isFinite(after) ? after : 0)) sseWrite(response, event);
        const set = sseClients.get(botId) ?? new Set<ServerResponse>();
        set.add(response);
        sseClients.set(botId, set);
        const unsubscribe = run.store.subscribe((event) => {
          if (!set.has(response)) return;
          if (response.destroyed || response.writableEnded) {
            set.delete(response);
            return;
          }
          sseWrite(response, event);
        });
        request.on("close", () => {
          set.delete(response);
          unsubscribe();
        });
        return;
      }

      if (action === "run" && method === "POST") {
        const body = asRecord(await readBody(request));
        const prompt = asString(body.prompt);
        if (prompt === undefined) {
          json(response, 400, { error: "prompt is required" });
          return;
        }
        if (run.loop.isRunning()) {
          json(response, 409, { error: "a turn is already running, retry POST /run when it finishes" });
          return;
        }
        if (run.control.held()) {
          json(response, 409, { error: `a person holds the controls (${run.control.current()}), release them first` });
          return;
        }
        void run.loop.runTurn(prompt).catch(() => undefined);
        json(response, 202, { accepted: true, turnStarted: true });
        return;
      }

      if (action === "stop" && method === "POST") {
        run.loop.stop();
        json(response, 200, { stopping: true });
        return;
      }

      if (action === "approve" && method === "POST") {
        const body = asRecord(await readBody(request));
        const callId = asString(body.callId);
        const decision = body.decision === "deny" ? "deny" : "allow";
        const scope = body.scope === "session" || body.scope === "always" ? body.scope : "once";
        if (callId === undefined) {
          json(response, 400, { error: "callId is required" });
          return;
        }
        const resolved = await run.approvals.resolve(callId, decision as ApprovalDecision, scope as ApprovalScope);
        json(response, resolved ? 200 : 404, resolved ? { resolved: true } : { error: "no pending approval for that call" });
        return;
      }

      if (action === "control/take" && method === "POST") {
        const body = asRecord(await readBody(request));
        const holder = asString(body.holder) ?? "person";
        const result = run.control.acquire(holder);
        if (result.acquired) await run.store.append({ type: "control/taken", holder });
        const { leaseId, ...state } = result.state;
        json(response, result.owned ? 200 : 409, {
          ...state,
          acquired: result.acquired,
          owned: result.owned,
          ...(result.owned && leaseId !== undefined ? { leaseId } : {}),
        });
        return;
      }

      if (action === "control/heartbeat" && method === "POST") {
        const body = asRecord(await readBody(request));
        const leaseId = asString(body.leaseId);
        const kept = leaseId !== undefined && run.control.heartbeat(leaseId);
        const { leaseId: current, ...state } = run.control.state();
        json(response, kept ? 200 : 409, { ...state, kept, ...(kept && current !== undefined ? { leaseId: current } : {}) });
        return;
      }

      if (action === "control/release" && method === "POST") {
        const body = asRecord(await readBody(request));
        const leaseId = asString(body.leaseId);
        const holder = run.control.state().holder ?? "person";
        const released = leaseId !== undefined && run.control.release(leaseId);
        if (released) await run.store.append({ type: "control/released", holder });
        const { leaseId: current, ...state } = run.control.state();
        json(response, released ? 200 : 409, { ...state, released, ...(current !== undefined ? { leaseId: current } : {}) });
        return;
      }

      if (action === "memory" && method === "GET") {
        json(response, 200, { notes: await memory.list(botId) });
        return;
      }

      if (action === "memory" && method === "POST") {
        const body = asRecord(await readBody(request));
        const text = asString(body.text);
        if (text === undefined) {
          json(response, 400, { error: "text is required" });
          return;
        }
        await memory.add(botId, text);
        json(response, 200, { notes: await memory.list(botId) });
        return;
      }

      if (action === "vault" && method === "GET") {
        json(response, 200, { keys: vault.keys() });
        return;
      }

      if (action === "vault" && method === "POST") {
        const body = asRecord(await readBody(request));
        const key = asString(body.key);
        const value = asString(body.value);
        if (key === undefined || value === undefined) {
          json(response, 400, { error: "key and value are required" });
          return;
        }
        try {
          await vault.set(key, value);
          registerSecret(value);
          json(response, 200, { keys: vault.keys() });
        } catch (error) {
          json(response, 400, { error: error instanceof Error ? error.message : String(error) });
        }
        return;
      }
    }

    if (method === "GET") {
      const relative = path === "/" ? "index.html" : path.replace(/^\//, "");
      if (!relative.includes("..")) {
        try {
          const file = await readFile(join(WEB_DIR, relative));
          const ext = relative.slice(relative.lastIndexOf("."));
          response.writeHead(200, { "content-type": CONTENT_TYPES[ext] ?? "application/octet-stream" });
          response.end(file);
          return;
        } catch {
          response.writeHead(404);
          response.end("not found");
          return;
        }
      }
    }

    json(response, 404, { error: `no route for ${method} ${path}` });
  };

  return createServer((request, response) => {
    handle(request, response).catch((error: unknown) => {
      if (!response.headersSent) {
        json(response, 500, { error: error instanceof Error ? error.message : String(error) });
      } else {
        response.end();
      }
    });
  });
};
