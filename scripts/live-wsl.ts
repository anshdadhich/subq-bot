import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createSandbox } from "../src/sandbox/index.ts";
import { createToolRegistry } from "../src/tools/index.ts";
import { executeTool } from "../src/tools/execute.ts";

const workspace = await mkdtemp(join(tmpdir(), "subq-wsl-"));
const sandbox = await createSandbox({ root: workspace, backend: "wsl" });
console.log(`sandbox ${sandbox.id} (${sandbox.kind}) rooted at ${workspace}`);
const bundle = createToolRegistry({ sandbox, workspaceRoot: workspace });
const ctx = { signal: new AbortController().signal };
const call = async (name: string, args: Record<string, unknown>) => {
  const result = await executeTool({ registry: bundle.registry, name, args, ctx });
  console.log(`--- ${name} ${result.isError ? "(error)" : ""}`);
  console.log(result.output.split("\n").slice(0, 8).join("\n"));
  return result;
};
try {
  const uname = await call("run_command", { command: "uname -srm && node --version" });
  if (uname.isError || !uname.output.includes("Linux")) throw new Error("WSL exec did not run on Linux");

  await call("write_file", { path: "notes/wsl.txt", content: "written inside WSL\n" });
  const read = await call("read_file", { path: "notes/wsl.txt" });
  if (!read.output.includes("written inside WSL")) throw new Error("WSL file round trip failed");

  const escaped = await call("read_file", { path: "../../outside.txt" });
  if (!escaped.isError) throw new Error("path escape was not rejected");

  const py = await call("run_command", { command: "python3 -c 'print(sum(range(10)))' || echo no-python" });
  if (py.isError) throw new Error("python probe failed to execute");

  console.log("\nWSL OK");
} finally {
  await bundle.close();
  await sandbox.stop();
  for (let attempt = 0; attempt < 5; attempt += 1) {
    try {
      await rm(workspace, { recursive: true, force: true });
      break;
    } catch {
      await new Promise((resolvePromise) => setTimeout(resolvePromise, 300));
    }
  }
}
