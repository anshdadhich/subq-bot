import type { Sandbox } from "../sandbox/types.ts";
import { ok, stringField } from "./types.ts";
import type { ToolDefinition } from "./types.ts";
import { truncateMiddle } from "./text.ts";

export interface ReadFileInput {
  path: string;
}

export interface WriteFileInput {
  path: string;
  content: string;
}

export const createReadFileTool = (sandbox: Sandbox): ToolDefinition<ReadFileInput> => ({
  name: "read_file",
  description: "Read a text file from the bot's computer. Paths are relative to the bot workspace.",
  parameters: {
    type: "object",
    properties: {
      path: { type: "string", description: "File path relative to the workspace root." },
    },
    required: ["path"],
    additionalProperties: false,
  },
  parse(input) {
    return { path: stringField(input, "path") };
  },
  async execute(input) {
    const content = await sandbox.readFile(input.path);
    return ok(truncateMiddle(content), { path: input.path, bytes: content.length });
  },
});

export const createWriteFileTool = (sandbox: Sandbox): ToolDefinition<WriteFileInput> => ({
  name: "write_file",
  description: "Create or overwrite a text file on the bot's computer. Parent directories are created automatically.",
  risk: "medium",
  parameters: {
    type: "object",
    properties: {
      path: { type: "string", description: "File path relative to the workspace root." },
      content: { type: "string", description: "Full file content to write." },
    },
    required: ["path", "content"],
    additionalProperties: false,
  },
  parse(input) {
    return { path: stringField(input, "path"), content: stringField(input, "content") };
  },
  async execute(input) {
    await sandbox.writeFile(input.path, input.content);
    return ok(`wrote ${input.content.length} characters to ${input.path}`, { path: input.path });
  },
});
