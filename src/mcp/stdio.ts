import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import type { JsonRpcRequest, JsonRpcResponse } from "./server.ts";

export interface StdioTransport {
  read(): Promise<string | undefined>;
  write(message: JsonRpcResponse): void;
}

export const createLineReader = (source: NodeJS.ReadableStream): (() => Promise<string | undefined>) => {
  let buffer = "";
  let pending: string[] = [];
  let waiter: ((line: string | undefined) => void) | undefined;
  let closed = false;

  source.setEncoding("utf8");
  source.on("data", (chunk: string) => {
    buffer += chunk;
    const parts = buffer.split("\n");
    buffer = parts.pop() ?? "";
    for (const part of parts) {
      const line = part.trim();
      if (line.length === 0) continue;
      if (waiter !== undefined) {
        const resume = waiter;
        waiter = undefined;
        resume(line);
      } else {
        pending.push(line);
      }
    }
  });
  source.on("end", () => {
    closed = true;
    if (waiter !== undefined) {
      const resume = waiter;
      waiter = undefined;
      resume(undefined);
    }
  });

  return async () => {
    const next = pending.shift();
    if (next !== undefined) return next;
    if (closed) return undefined;
    return await new Promise<string | undefined>((resolvePromise) => {
      waiter = resolvePromise;
    });
  };
};

export const parseRequest = (line: string): JsonRpcRequest | undefined => {
  try {
    const value = JSON.parse(line) as unknown;
    if (typeof value !== "object" || value === null) return undefined;
    const record = value as Record<string, unknown>;
    if (record.jsonrpc !== "2.0" || typeof record.method !== "string") return undefined;
    const id = record.id;
    if (id !== undefined && typeof id !== "string" && typeof id !== "number") return undefined;
    return value as JsonRpcRequest;
  } catch {
    return undefined;
  }
};

export const writeMessage = (message: JsonRpcResponse, target: NodeJS.WritableStream = process.stdout): void => {
  target.write(JSON.stringify(message) + "\n");
};

export const readJsonFile = async (path: string): Promise<unknown> =>
  JSON.parse(await readFile(resolve(path), "utf8")) as unknown;
