import { DaytonaSandbox } from "../src/sandbox/daytona.ts";

if ((process.env.DAYTONA_API_KEY ?? "").length === 0) throw new Error("DAYTONA_API_KEY is not set");
const started = Date.now();
const sandbox = await DaytonaSandbox.create({ name: "subq-bot-live-check", autoStopMinutes: 5 });
console.log(`created sandbox ${sandbox.id} in ${Date.now() - started}ms`);
try {
  const uname = await sandbox.exec("uname -a && node --version 2>/dev/null || echo 'node not on PATH'");
  console.log(`exec exit ${uname.exitCode}: ${uname.stdout.trim().slice(0, 200)}`);

  await sandbox.writeFile("/tmp/subq-check.txt", "hello from subq bot\n");
  const read = await sandbox.readFile("/tmp/subq-check.txt");
  console.log(`read back: ${JSON.stringify(read)}`);
  if (!read.includes("hello from subq bot")) throw new Error("file round trip failed");

  const listing = await sandbox.exec("ls -la /tmp/subq-check.txt");
  console.log(`stat exit ${listing.exitCode}: ${listing.stdout.trim()}`);
  console.log("DAYTONA OK");
} finally {
  await sandbox.stop();
  console.log("sandbox deleted");
}
