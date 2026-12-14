import { execFile } from "node:child_process";
import { resolve } from "node:path";
import type { ExecOptions, ExecResult, Sandbox } from "./types.ts";

export interface WslSandboxOptions {
  root: string;
  distro?: string;
  user?: string;
  timeoutMs?: number;
}

const DEFAULT_TIMEOUT_MS = 120_000;
const MAX_BUFFER = 64 * 1024 * 1024;

export const toWslPath = (windowsPath: string): string => {
  const absolute = resolve(windowsPath);
  const match = /^([A-Za-z]):[\\/](.*)$/.exec(absolute);
  if (match === null) return absolute.replace(/\\/g, "/");
  const drive = (match[1] ?? "c").toLowerCase();
  const rest = (match[2] ?? "").replace(/\\/g, "/");
  return `/mnt/${drive}/${rest}`;
};

export class WslSandbox implements Sandbox {
  readonly kind = "local" as const;
  readonly id: string;
  private readonly windowsRoot: string;
  private readonly root: string;
  private readonly distro: string;
  private readonly user: string | undefined;
  private readonly timeoutMs: number;

  constructor(options: WslSandboxOptions) {
    this.windowsRoot = resolve(options.root);
    this.root = toWslPath(options.root);
    this.distro = options.distro ?? "Ubuntu";
    this.user = options.user;
    this.timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    this.id = `wsl:${this.distro}`;
  }

  private resolvePath(path: string): string {
    const base = this.root.endsWith("/") ? this.root : this.root + "/";
    const target = path.startsWith("/") ? path : base + path.replace(/\\/g, "/");
    if (target !== this.root && !target.startsWith(base)) throw new Error(`path escapes the working folder: ${path}`);
    return target;
  }

  private async run(command: string, cwd: string, env: Record<string, string> | undefined, timeout: number): Promise<ExecResult> {
    const args = ["-d", this.distro];
    if (this.user !== undefined) args.push("-u", this.user);
    args.push("--", "bash", "-lc", command);
    return await new Promise((resolvePromise) => {
      execFile(
        "wsl",
        args,
        {
          cwd: this.windowsRoot,
          windowsHide: true,
          timeout,
          maxBuffer: MAX_BUFFER,
          env: { ...process.env, ...(env ?? {}) },
        },
        (error, stdout, stderr) => {
          const code = error === null ? 0 : typeof error.code === "number" ? error.code : error.killed ? 124 : 1;
          const note = error !== null && error.killed ? `terminated after ${timeout}ms\n` : "";
          resolvePromise({ exitCode: code, stdout, stderr: note + stderr });
        },
      );
    });
  }

  async exec(command: string, options: ExecOptions = {}): Promise<ExecResult> {
    const cwd = options.cwd !== undefined ? this.resolvePath(options.cwd) : this.root;
    const wrapped = `cd ${shellQuote(cwd)} && ${command}`;
    return await this.run(wrapped, this.windowsRoot, options.env, options.timeoutMs ?? this.timeoutMs);
  }

  async readFile(path: string): Promise<string> {
    const result = await this.exec(`cat ${shellQuote(this.resolvePath(path))}`);
    if (result.exitCode !== 0) throw new Error(`read failed: ${result.stderr}`);
    return result.stdout;
  }

  async readFileBase64(path: string): Promise<string> {
    const result = await this.exec(`base64 -w 0 ${shellQuote(this.resolvePath(path))}`);
    if (result.exitCode !== 0) throw new Error(`read failed: ${result.stderr}`);
    return result.stdout;
  }

  async writeFile(path: string, content: string): Promise<void> {
    const target = this.resolvePath(path);
    const dir = target.slice(0, target.lastIndexOf("/")) || "/";
    const encoded = Buffer.from(content, "utf8").toString("base64");
    const result = await this.exec(
      `mkdir -p ${shellQuote(dir)} && printf %s ${shellQuote(encoded)} | base64 -d > ${shellQuote(target)}`,
    );
    if (result.exitCode !== 0) throw new Error(`write failed: ${result.stderr}`);
  }

  async stop(): Promise<void> {}
}

const shellQuote = (value: string): string => "'" + value.replace(/'/g, "'\\''") + "'";
