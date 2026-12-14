import { validateArguments } from "./schema.ts";
import type { ToolContext, ToolRegistry, ToolResult } from "./types.ts";

export interface ExecuteToolOptions {
  registry: ToolRegistry;
  name: string;
  args: unknown;
  ctx: ToolContext;
}

export const executeTool = async (options: ExecuteToolOptions): Promise<ToolResult> => {
  const tool = options.registry.get(options.name);
  if (tool === undefined) {
    return { output: `unknown tool: ${options.name}`, isError: true };
  }
  const validated = validateArguments(tool.parameters, options.args);
  if (!validated.ok) {
    return { output: `invalid arguments for ${options.name}:\n${validated.errors.join("\n")}`, isError: true };
  }
  let parsed: unknown;
  try {
    parsed = tool.parse(validated.value);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return { output: `invalid arguments for ${options.name}: ${message}`, isError: true };
  }
  try {
    return await tool.execute(parsed, options.ctx);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return { output: `${options.name} failed: ${message}`, isError: true };
  }
};
