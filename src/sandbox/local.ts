import { execFile } from "node:child_process";
import { copyFile, mkdir, readFile, stat, writeFile } from "node:fs/promises";
import { dirname, isAbsolute, relative, resolve } from "node:path";
import type { ExecOptions, ExecResult, Sandbox } from "./types.ts";

export interface LocalSandboxOptions {
  root: string;
  timeoutMs?: number;
}

const DEFAULT_TIMEOUT_MS = 120_000;
const MAX_BUFFER = 64 * 1024 * 1024;

const inside = (root: string, target: string): boolean => {
  const rel = relative(root, target);
  return rel === "" || (!rel.startsWith("..") && !isAbsolute(rel));
};

export class LocalSandbox implements Sandbox {
  readonly kind = "local" as const;
  readonly id = "local";
  private readonly root: string;
  private readonly timeoutMs: number;

  constructor(options: LocalSandboxOptions) {
    this.root = resolve(options.root);
    this.timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  }

  private resolvePath(path: string): string {
    const target = resolve(this.root, path);
    if (!inside(this.root, target)) throw new Error(`path escapes the working folder: ${path}`);
    return target;
  }

  async exec(command: string, options: ExecOptions = {}): Promise<ExecResult> {
    const cwd = options.cwd ? this.resolvePath(options.cwd) : this.root;
    const timeout = options.timeoutMs ?? this.timeoutMs;
    return await new Promise((resolvePromise) => {
      const child = execFile(
        command,
        {
          cwd,
          shell: true,
          windowsHide: true,
          timeout,
          maxBuffer: MAX_BUFFER,
          env: { ...process.env, ...(options.env ?? {}) },
        },
        (error, stdout, stderr) => {
          const code =
            error === null
              ? 0
              : typeof error.code === "number"
                ? error.code
                : error.killed
                  ? 124
                  : 1;
          const note = error !== null && error.killed ? `terminated after ${timeout}ms\n` : "";
          resolvePromise({ exitCode: code, stdout, stderr: note + stderr });
        },
      );
      child.stdin?.on("error", () => undefined);
    });
  }

  async readFile(path: string): Promise<string> {
    return await readFile(this.resolvePath(path), "utf8");
  }

  async readFileBase64(path: string): Promise<string> {
    return (await readFile(this.resolvePath(path))).toString("base64");
  }

  async writeFile(path: string, content: string): Promise<void> {
    const target = this.resolvePath(path);
    await mkdir(dirname(target), { recursive: true });
    await writeFile(target, content, "utf8");
  }

  async copyFile(source: string, destination: string): Promise<void> {
    const target = this.resolvePath(destination);
    await mkdir(dirname(target), { recursive: true });
    await copyFile(source, target);
  }

  async stat(path: string): Promise<{ isFile: boolean; size: number }> {
    const info = await stat(this.resolvePath(path));
    return { isFile: info.isFile(), size: info.size };
  }

  rootPath(): string {
    return this.root;
  }

  async stop(): Promise<void> {}
}
