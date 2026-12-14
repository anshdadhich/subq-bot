import { execFile } from "node:child_process";
import type { ExecOptions, ExecResult, Sandbox } from "./types.ts";

export interface LocalDockerOptions {
  containerName?: string;
  image?: string;
}

interface RawResult {
  code: number;
  stdout: string;
  stderr: string;
}

const run = (args: string[], input?: string): Promise<RawResult> =>
  new Promise((resolve) => {
    const child = execFile("docker", args, { maxBuffer: 64 * 1024 * 1024 }, (error, stdout, stderr) => {
      const code = error ? (typeof error.code === "number" ? error.code : 1) : 0;
      resolve({ code, stdout, stderr });
    });
    if (input !== undefined && child.stdin) {
      child.stdin.write(input);
      child.stdin.end();
    }
  });

const shellQuote = (value: string): string => "'" + value.replace(/'/g, "'\\''") + "'";

export class LocalDockerSandbox implements Sandbox {
  readonly kind = "local-docker" as const;
  readonly id: string;
  private readonly image: string;
  private readonly container: string;

  constructor(options: LocalDockerOptions = {}) {
    this.container = options.containerName ?? "subq-bot-sandbox";
    this.image = options.image ?? "node:22-bookworm";
    this.id = this.container;
  }

  async start(): Promise<void> {
    const inspect = await run(["inspect", "-f", "{{.State.Running}}", this.container]);
    if (inspect.code === 0) {
      if (inspect.stdout.trim() === "true") return;
      const started = await run(["start", this.container]);
      if (started.code !== 0) throw new Error("docker start failed: " + started.stderr);
      return;
    }
    const created = await run(["run", "-d", "--name", this.container, "--init", this.image, "sleep", "infinity"]);
    if (created.code !== 0) throw new Error("docker run failed: " + created.stderr);
  }

  async exec(command: string, options: ExecOptions = {}): Promise<ExecResult> {
    const args = ["exec"];
    if (options.cwd) args.push("-w", options.cwd);
    for (const [key, value] of Object.entries(options.env ?? {})) args.push("-e", key + "=" + value);
    args.push(this.container, "sh", "-c", command);
    const result = await run(args);
    return { exitCode: result.code, stdout: result.stdout, stderr: result.stderr };
  }

  async readFile(path: string): Promise<string> {
    const result = await this.exec("cat " + shellQuote(path));
    if (result.exitCode !== 0) throw new Error("read failed: " + result.stderr);
    return result.stdout;
  }

  async readFileBase64(path: string): Promise<string> {
    const result = await this.exec("base64 -w 0 " + shellQuote(path));
    if (result.exitCode !== 0) throw new Error("read failed: " + result.stderr);
    return result.stdout;
  }

  async writeFile(path: string, content: string): Promise<void> {
    const slash = path.lastIndexOf("/");
    const dir = slash === -1 ? "." : path.slice(0, slash);
    const result = await run(
      ["exec", "-i", this.container, "sh", "-c", "mkdir -p " + shellQuote(dir) + " && cat > " + shellQuote(path)],
      content
    );
    if (result.code !== 0) throw new Error("write failed: " + result.stderr);
  }

  async stop(): Promise<void> {
    await run(["stop", this.container]);
  }
}
