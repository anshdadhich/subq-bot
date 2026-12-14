export interface ExecOptions {
  cwd?: string;
  timeoutMs?: number;
  env?: Record<string, string>;
}

export interface ExecResult {
  exitCode: number;
  stdout: string;
  stderr: string;
}

export interface Sandbox {
  readonly id: string;
  readonly kind: "local" | "local-docker" | "daytona";
  exec(command: string, options?: ExecOptions): Promise<ExecResult>;
  readFile(path: string): Promise<string>;
  readFileBase64(path: string): Promise<string>;
  writeFile(path: string, content: string): Promise<void>;
  stop(): Promise<void>;
}
