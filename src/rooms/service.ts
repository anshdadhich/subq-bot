import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import { newId } from "../core/ids.ts";

export interface RoomAssignment {
  id: string;
  botId: string;
  task: string;
  status: "pending" | "running" | "done" | "failed";
  result?: string;
}

export interface Room {
  id: string;
  name: string;
  leaderBotId: string;
  memberBotIds: string[];
  assignments: RoomAssignment[];
  createdAt: string;
}

export interface RoomExecutor {
  (botId: string, task: string): Promise<string>;
}

export class RoomService {
  private readonly path: string;
  private readonly execute: RoomExecutor;
  private rooms: Room[] = [];

  constructor(options: { path: string; execute: RoomExecutor }) {
    this.path = options.path;
    this.execute = options.execute;
  }

  async load(): Promise<void> {
    try {
      this.rooms = JSON.parse(await readFile(this.path, "utf8")) as Room[];
    } catch {
      this.rooms = [];
    }
  }

  private async persist(): Promise<void> {
    await mkdir(dirname(this.path), { recursive: true });
    await writeFile(this.path, JSON.stringify(this.rooms, null, 2), "utf8");
  }

  list(): Room[] {
    return [...this.rooms];
  }

  get(id: string): Room | undefined {
    return this.rooms.find((room) => room.id === id);
  }

  async create(input: { name: string; leaderBotId: string; memberBotIds: string[] }): Promise<Room> {
    const room: Room = {
      id: newId("room"),
      name: input.name,
      leaderBotId: input.leaderBotId,
      memberBotIds: input.memberBotIds,
      assignments: [],
      createdAt: new Date().toISOString(),
    };
    this.rooms.push(room);
    await this.persist();
    return room;
  }

  async assign(roomId: string, botId: string, task: string): Promise<RoomAssignment> {
    const room = this.get(roomId);
    if (room === undefined) throw new Error(`unknown room: ${roomId}`);
    if (!room.memberBotIds.includes(botId) && room.leaderBotId !== botId) {
      throw new Error(`${botId} is not a member of ${room.name}`);
    }
    const assignment: RoomAssignment = { id: newId("task"), botId, task, status: "pending" };
    room.assignments.push(assignment);
    await this.persist();
    return assignment;
  }

  async runNext(roomId: string): Promise<RoomAssignment | undefined> {
    const room = this.get(roomId);
    if (room === undefined) throw new Error(`unknown room: ${roomId}`);
    const assignment = room.assignments.find((entry) => entry.status === "pending");
    if (assignment === undefined) return undefined;
    assignment.status = "running";
    await this.persist();
    try {
      assignment.result = await this.execute(assignment.botId, assignment.task);
      assignment.status = "done";
    } catch (error) {
      assignment.result = error instanceof Error ? error.message : String(error);
      assignment.status = "failed";
    }
    await this.persist();
    return assignment;
  }
}
