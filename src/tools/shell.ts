import type { Sandbox } from "../sandbox/types.ts";
import { ok, optionalNumberField, optionalStringField, stringField } from "./types.ts";
import type { ToolDefinition } from "./types.ts";
import { truncateMiddle } from "./text.ts";

export interface RunCommandInput {
  command: string;
  cwd?: string;
  timeoutMs?: number;
}

export const createRunCommandTool = (sandbox: Sandbox): ToolDefinition<RunCommandInput> => ({
  name: "run_command",
  description:
    "Run a shell command on the bot's computer and return its exit code, stdout and stderr. Use it to inspect the machine, install packages, or run scripts.",
  risk: "high",
  parameters: {
    type: "object",
    properties: {
      command: { type: "string", description: "Shell command to execute." },
      cwd: { type: "string", description: "Working directory, relative to the bot workspace." },
      timeout_ms: { type: "number", description: "Timeout in milliseconds." },
    },
    required: ["command"],
    additionalProperties: false,
  },
  parse(input) {
    const cwd = optionalStringField(input, "cwd");
    const timeoutMs = optionalNumberField(input, "timeout_ms");
    return {
      command: stringField(input, "command"),
      ...(cwd !== undefined ? { cwd } : {}),
      ...(timeoutMs !== undefined ? { timeoutMs } : {}),
    };
  },
  async execute(input) {
    const result = await sandbox.exec(input.command, {
      ...(input.cwd !== undefined ? { cwd: input.cwd } : {}),
      ...(input.timeoutMs !== undefined ? { timeoutMs: input.timeoutMs } : {}),
    });
    const stdout = truncateMiddle(result.stdout);
    const stderr = truncateMiddle(result.stderr);
    const output = [
      `exit code: ${result.exitCode}`,
      stdout.length > 0 ? `stdout:\n${stdout}` : "",
      stderr.length > 0 ? `stderr:\n${stderr}` : "",
    ]
      .filter((part) => part.length > 0)
      .join("\n");
    return ok(output, { exitCode: result.exitCode });
  },
});
