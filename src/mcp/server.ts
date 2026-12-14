import { executeTool } from "../tools/execute.ts";
import type { ToolRegistry, ToolResult } from "../tools/types.ts";

export type JsonRpcId = string | number;

export interface JsonRpcRequest {
  jsonrpc: "2.0";
  id?: JsonRpcId;
  method: string;
  params?: unknown;
}

export interface JsonRpcResponse {
  jsonrpc: "2.0";
  id: JsonRpcId | null;
  result?: unknown;
  error?: { code: number; message: string };
}

export const TOOL_CONTENT_LIMIT = 40_000;

export const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const toCallContent = (result: ToolResult): { content: unknown[]; structuredContent?: Record<string, unknown>; isError: boolean } => {
  const content: unknown[] = [{ type: "text", text: result.output.slice(0, TOOL_CONTENT_LIMIT) }];
  if (result.image !== undefined) {
    content.push({ type: "image", data: result.image.data, mimeType: result.image.mimeType });
  }
  return {
    content,
    ...(result.structured !== undefined ? { structuredContent: result.structured } : {}),
    isError: result.isError,
  };
};

export interface McpServerOptions {
  registry: ToolRegistry;
  signal: AbortSignal;
  name?: string;
  version?: string;
}

export class McpToolServer {
  private readonly registry: ToolRegistry;
  private readonly signal: AbortSignal;
  private readonly name: string;
  private readonly version: string;

  constructor(options: McpServerOptions) {
    this.registry = options.registry;
    this.signal = options.signal;
    this.name = options.name ?? "subq-computer";
    this.version = options.version ?? "0.1.0";
  }

  async handle(request: JsonRpcRequest): Promise<JsonRpcResponse | undefined> {
    const id = request.id ?? null;
    switch (request.method) {
      case "initialize": {
        const params = isRecord(request.params) ? request.params : {};
        const requested = typeof params.protocolVersion === "string" ? params.protocolVersion : "2025-06-18";
        return {
          jsonrpc: "2.0",
          id,
          result: {
            protocolVersion: requested,
            capabilities: { tools: {} },
            serverInfo: { name: this.name, version: this.version },
          },
        };
      }
      case "notifications/initialized":
      case "notifications/cancelled":
        return undefined;
      case "ping":
        return { jsonrpc: "2.0", id, result: {} };
      case "tools/list":
        return {
          jsonrpc: "2.0",
          id,
          result: {
            tools: this.registry.describe().map((tool) => ({
              name: tool.name,
              description: tool.description,
              inputSchema: tool.inputSchema,
            })),
          },
        };
      case "tools/call": {
        const params = isRecord(request.params) ? request.params : {};
        const name = typeof params.name === "string" ? params.name : "";
        const args = params.arguments ?? {};
        const result = await executeTool({ registry: this.registry, name, args, ctx: { signal: this.signal } });
        return { jsonrpc: "2.0", id, result: toCallContent(result) };
      }
      default:
        return { jsonrpc: "2.0", id, error: { code: -32601, message: `method not found: ${request.method}` } };
    }
  }
}
