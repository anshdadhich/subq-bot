import type { JsonSchema } from "./schema.ts";

export type RiskLevel = "low" | "medium" | "high";

export interface ToolContext {
  signal: AbortSignal;
}

export interface ToolResult {
  output: string;
  isError: boolean;
  structured?: Record<string, unknown>;
  image?: { mimeType: string; data: string };
}

export interface ToolDefinition<Input = unknown> {
  name: string;
  description: string;
  parameters: JsonSchema;
  risk?: RiskLevel;
  concurrencySafe?: boolean;
  parse(input: Record<string, unknown>): Input;
  execute(input: Input, ctx: ToolContext): Promise<ToolResult>;
}

export interface ToolDescriptor {
  name: string;
  description: string;
  inputSchema: JsonSchema;
  risk: RiskLevel;
}

export const ok = (output: string, structured?: Record<string, unknown>): ToolResult => ({
  output,
  isError: false,
  ...(structured !== undefined ? { structured } : {}),
});

export const fail = (output: string): ToolResult => ({ output, isError: true });

export const stringField = (input: Record<string, unknown>, key: string): string => {
  const value = input[key];
  if (typeof value !== "string") throw new Error(`${key} must be a string`);
  return value;
};

export const optionalStringField = (input: Record<string, unknown>, key: string): string | undefined => {
  const value = input[key];
  if (value === undefined || value === null) return undefined;
  if (typeof value !== "string") throw new Error(`${key} must be a string`);
  return value;
};

export const optionalNumberField = (input: Record<string, unknown>, key: string): number | undefined => {
  const value = input[key];
  if (value === undefined || value === null) return undefined;
  if (typeof value !== "number" || !Number.isFinite(value)) throw new Error(`${key} must be a number`);
  return value;
};

export const numberField = (input: Record<string, unknown>, key: string): number => {
  const value = optionalNumberField(input, key);
  if (value === undefined) throw new Error(`${key} must be a number`);
  return value;
};

export class ToolRegistry {
  private readonly tools = new Map<string, ToolDefinition>();

  register(tool: ToolDefinition): () => void {
    if (this.tools.has(tool.name)) throw new Error(`tool already registered: ${tool.name}`);
    this.tools.set(tool.name, tool);
    return () => {
      if (this.tools.get(tool.name) === tool) this.tools.delete(tool.name);
    };
  }

  get(name: string): ToolDefinition | undefined {
    return this.tools.get(name);
  }

  list(): ToolDefinition[] {
    return [...this.tools.values()];
  }

  describe(): ToolDescriptor[] {
    return this.list().map((tool) => ({
      name: tool.name,
      description: tool.description,
      inputSchema: tool.parameters,
      risk: tool.risk ?? "low",
    }));
  }
}
