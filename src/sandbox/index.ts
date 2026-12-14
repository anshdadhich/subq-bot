import { LocalSandbox } from "./local.ts";
import { DaytonaSandbox } from "./daytona.ts";
import { WslSandbox } from "./wsl.ts";
import type { Sandbox } from "./types.ts";

export type SandboxBackend = "local" | "wsl" | "daytona";

export interface CreateSandboxOptions {
  root: string;
  backend?: SandboxBackend;
  wsl?: {
    distro?: string;
    user?: string;
  };
  daytona?: {
    apiKey?: string;
    image?: string;
    name?: string;
    vncResolution?: string;
  };
}

export const createSandbox = async (options: CreateSandboxOptions): Promise<Sandbox> => {
  if (options.backend === "daytona") {
    return await DaytonaSandbox.create(options.daytona ?? {});
  }
  if (options.backend === "wsl") {
    return new WslSandbox({
      root: options.root,
      ...(options.wsl?.distro !== undefined ? { distro: options.wsl.distro } : {}),
      ...(options.wsl?.user !== undefined ? { user: options.wsl.user } : {}),
    });
  }
  return new LocalSandbox({ root: options.root });
};
