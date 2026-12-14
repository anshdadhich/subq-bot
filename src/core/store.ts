import { appendFile, mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { SessionEvent, SessionEventData } from "./events.ts";

export class SessionStore {
  readonly dir: string;
  readonly file: string;
  private events: SessionEvent[] = [];
  private tail: Promise<void> = Promise.resolve();
  private readonly listeners = new Set<(event: SessionEvent) => void>();

  private constructor(dir: string) {
    this.dir = dir;
    this.file = join(dir, "session.jsonl");
  }

  static async open(dir: string): Promise<SessionStore> {
    const store = new SessionStore(dir);
    await mkdir(dir, { recursive: true });
    let content = "";
    try {
      content = await readFile(store.file, "utf8");
    } catch {
      content = "";
    }
    const lines = content.split("\n").filter((line) => line.trim().length > 0);
    const parsed: SessionEvent[] = [];
    let good = 0;
    for (const line of lines) {
      try {
        const event = JSON.parse(line) as SessionEvent;
        if (typeof event.seq !== "number") break;
        parsed.push(event);
        good += 1;
      } catch {
        break;
      }
    }
    if (good < lines.length) {
      await writeFile(store.file, parsed.map((event) => JSON.stringify(event)).join("\n") + "\n", "utf8");
    }
    parsed.forEach((event, index) => {
      if (event.seq !== index + 1) {
        throw new Error(`session log is not dense: expected seq ${index + 1}, found ${event.seq}`);
      }
    });
    store.events = parsed;
    await store.repair();
    return store;
  }

  async repair(): Promise<number> {
    const answered = new Set(this.events.filter((event) => event.type === "tool/result").map((event) => event.callId));
    const orphaned = this.events.filter(
      (event): event is Extract<SessionEvent, { type: "tool/call" }> => event.type === "tool/call" && !answered.has(event.callId),
    );
    const openTurn = [...this.events].reverse().find((event) => event.type === "turn/started");
    const closed = openTurn !== undefined && this.events.some((event) => event.type === "turn/ended" && event.turnId === openTurn.turnId);
    for (const call of orphaned) {
      await this.append({
        type: "tool/result",
        callId: call.callId,
        name: call.name,
        output: "interrupted: the session stopped before this call finished",
        isError: true,
      });
    }
    if (openTurn !== undefined && !closed) {
      await this.append({ type: "turn/ended", turnId: openTurn.turnId, reason: "error" });
    }
    return orphaned.length;
  }

  get lastSeq(): number {
    const last = this.events[this.events.length - 1];
    return last === undefined ? 0 : last.seq;
  }

  all(): SessionEvent[] {
    return [...this.events];
  }

  after(seq: number): SessionEvent[] {
    return this.events.filter((event) => event.seq > seq);
  }

  find<T extends SessionEvent["type"]>(type: T): Extract<SessionEvent, { type: T }>[] {
    return this.events.filter((event): event is Extract<SessionEvent, { type: T }> => event.type === type);
  }

  subscribe(listener: (event: SessionEvent) => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  async append(data: SessionEventData): Promise<SessionEvent> {
    const result = this.tail.then(async () => {
      const event = { seq: this.lastSeq + 1, ts: new Date().toISOString(), ...data } as SessionEvent;
      await appendFile(this.file, JSON.stringify(event) + "\n", "utf8");
      this.events.push(event);
      return event;
    });
    this.tail = result.then(
      () => undefined,
      () => undefined,
    );
    return await result.then((event) => {
      for (const listener of this.listeners) listener(event);
      return event;
    });
  }
}
