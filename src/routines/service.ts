import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import { newId } from "../core/ids.ts";

export type RoutineSchedule =
  | { kind: "once"; at: string }
  | { kind: "interval"; everyMs: number }
  | { kind: "daily"; hour: number; minute: number }
  | { kind: "cron"; expression: string };

export interface Routine {
  id: string;
  botId: string;
  prompt: string;
  schedule: RoutineSchedule;
  enabled: boolean;
  lastRunAt?: string;
  nextRunAt: string;
}

export interface RoutineRunner {
  (routine: Routine): Promise<void>;
}

const parseCronField = (field: string, min: number, max: number): number[] => {
  const values = new Set<number>();
  for (const part of field.split(",")) {
    if (part === "*") {
      for (let value = min; value <= max; value += 1) values.add(value);
      continue;
    }
    const step = /^(\*|\d+)\/(\d+)$/.exec(part);
    if (step !== null) {
      const start = step[1] === "*" ? min : Number(step[1]);
      const size = Number(step[2]);
      for (let value = start; value <= max; value += size) values.add(value);
      continue;
    }
    const range = /^(\d+)-(\d+)$/.exec(part);
    if (range !== null) {
      for (let value = Number(range[1]); value <= Number(range[2]); value += 1) values.add(value);
      continue;
    }
    const single = Number(part);
    if (Number.isInteger(single)) values.add(single);
  }
  return [...values].sort((a, b) => a - b);
};

export const cronMatches = (expression: string, date: Date): boolean => {
  const fields = expression.trim().split(/\s+/);
  if (fields.length !== 5) return false;
  const [minute, hour, day, month, weekday] = fields as [string, string, string, string, string];
  return (
    parseCronField(minute, 0, 59).includes(date.getMinutes()) &&
    parseCronField(hour, 0, 23).includes(date.getHours()) &&
    parseCronField(day, 1, 31).includes(date.getDate()) &&
    parseCronField(month, 1, 12).includes(date.getMonth() + 1) &&
    parseCronField(weekday, 0, 6).includes(date.getDay())
  );
};

export const nextRun = (schedule: RoutineSchedule, from: Date): Date => {
  switch (schedule.kind) {
    case "once":
      return new Date(schedule.at);
    case "interval":
      return new Date(from.getTime() + schedule.everyMs);
    case "daily": {
      const next = new Date(from);
      next.setHours(schedule.hour, schedule.minute, 0, 0);
      if (next.getTime() <= from.getTime()) next.setDate(next.getDate() + 1);
      return next;
    }
    case "cron": {
      const probe = new Date(from.getTime() + 60_000);
      probe.setSeconds(0, 0);
      for (let step = 0; step < 60 * 24 * 8; step += 1) {
        if (cronMatches(schedule.expression, probe)) return probe;
        probe.setMinutes(probe.getMinutes() + 1);
      }
      return new Date(from.getTime() + 60_000);
    }
  }
};

export class RoutineService {
  private readonly path: string;
  private readonly runner: RoutineRunner;
  private routines: Routine[] = [];
  private timer: NodeJS.Timeout | undefined;
  private ticking = false;
  private readonly catchUpMs = 12 * 60 * 60 * 1000;

  constructor(options: { path: string; runner: RoutineRunner }) {
    this.path = options.path;
    this.runner = options.runner;
  }

  async load(): Promise<void> {
    try {
      const parsed = JSON.parse(await readFile(this.path, "utf8")) as Routine[];
      this.routines = parsed;
    } catch {
      this.routines = [];
    }
  }

  private async persist(): Promise<void> {
    await mkdir(dirname(this.path), { recursive: true });
    await writeFile(this.path, JSON.stringify(this.routines, null, 2), "utf8");
  }

  list(): Routine[] {
    return [...this.routines];
  }

  async add(input: { botId: string; prompt: string; schedule: RoutineSchedule }): Promise<Routine> {
    const now = new Date();
    const routine: Routine = {
      id: newId("routine"),
      botId: input.botId,
      prompt: input.prompt,
      schedule: input.schedule,
      enabled: true,
      nextRunAt: nextRun(input.schedule, now).toISOString(),
    };
    this.routines.push(routine);
    await this.persist();
    return routine;
  }

  async remove(id: string): Promise<boolean> {
    const before = this.routines.length;
    this.routines = this.routines.filter((routine) => routine.id !== id);
    if (this.routines.length === before) return false;
    await this.persist();
    return true;
  }

  start(intervalMs = 30_000): void {
    if (this.timer !== undefined) return;
    this.timer = setInterval(() => {
      if (this.ticking) return;
      this.ticking = true;
      void this.tick()
        .catch(() => undefined)
        .finally(() => {
          this.ticking = false;
        });
    }, intervalMs);
  }

  stop(): void {
    if (this.timer !== undefined) clearInterval(this.timer);
    this.timer = undefined;
  }

  async tick(now = new Date()): Promise<void> {
    for (const routine of this.routines) {
      if (!routine.enabled) continue;
      const due = new Date(routine.nextRunAt);
      if (due.getTime() > now.getTime()) continue;
      if (now.getTime() - due.getTime() > this.catchUpMs && routine.schedule.kind !== "once") {
        routine.nextRunAt = nextRun(routine.schedule, now).toISOString();
        continue;
      }
      routine.lastRunAt = now.toISOString();
      routine.nextRunAt = nextRun(routine.schedule, now).toISOString();
      if (routine.schedule.kind === "once") routine.enabled = false;
      await this.persist();
      try {
        await this.runner(routine);
      } catch {
        continue;
      }
    }
  }
}
