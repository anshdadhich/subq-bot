import { Daytona } from "@daytona/sdk";
import type { Sandbox as DaytonaSandboxHandle } from "@daytona/sdk/v2";
import type { ExecOptions, ExecResult, Sandbox } from "./types.ts";

export interface DaytonaSandboxOptions {
  apiKey?: string;
  image?: string;
  name?: string;
  autoStopMinutes?: number;
  vncResolution?: string;
}

const toSeconds = (timeoutMs: number | undefined): number | undefined =>
  timeoutMs === undefined ? undefined : Math.max(1, Math.ceil(timeoutMs / 1000));

export class DaytonaSandbox implements Sandbox {
  readonly kind = "daytona" as const;
  readonly id: string;
  private readonly handle: DaytonaSandboxHandle;
  private readonly client: Daytona;

  private constructor(client: Daytona, handle: DaytonaSandboxHandle) {
    this.client = client;
    this.handle = handle;
    this.id = handle.id;
  }

  static async create(options: DaytonaSandboxOptions = {}): Promise<DaytonaSandbox> {
    const client = new Daytona(options.apiKey !== undefined ? { apiKey: options.apiKey } : {});
    const handle = await client.v2.create(options.image, {
      ...(options.name !== undefined ? { name: options.name } : {}),
      ...(options.vncResolution !== undefined ? { env: { VNC_RESOLUTION: options.vncResolution } } : {}),
    });
    return new DaytonaSandbox(client, handle);
  }

  async exec(command: string, options: ExecOptions = {}): Promise<ExecResult> {
    const result = await this.handle.process.run(command, {
      ...(options.cwd !== undefined ? { cwd: options.cwd } : {}),
      ...(options.env !== undefined ? { env: options.env } : {}),
      ...(options.timeoutMs !== undefined ? { executionTimeoutSeconds: toSeconds(options.timeoutMs) } : {}),
    });
    return { exitCode: result.exitCode ?? 0, stdout: result.stdout, stderr: result.stderr };
  }

  async readFile(path: string): Promise<string> {
    return await this.handle.fs.readText(path);
  }

  async readFileBase64(path: string): Promise<string> {
    return Buffer.from(await this.handle.fs.readBytes(path)).toString("base64");
  }

  async writeFile(path: string, content: string): Promise<void> {
    await this.handle.fs.writeText(path, content);
  }

  async stop(): Promise<void> {
    try {
      await this.handle.delete();
    } finally {
      await this.client.close();
    }
  }
}
