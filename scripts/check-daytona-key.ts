const key = process.env.DAYTONA_API_KEY ?? "";
if (key.length === 0) throw new Error("DAYTONA_API_KEY is not set");
const base = "https://api.daytona.com";
const probes: [string, string][] = [
  ["GET", "/"],
  ["GET", "/health"],
  ["GET", "/sandboxes?limit=1"],
  ["GET", "/projects"],
  ["GET", "/organizations"],
  ["GET", "/regions"],
];
for (const [method, path] of probes) {
  try {
    const response = await fetch(base + path, { method, headers: { authorization: `Bearer ${key}` } });
    const body = (await response.text()).slice(0, 200).replace(/\s+/g, " ");
    console.log(`${method} ${path} -> ${response.status} ${body}`);
  } catch (error) {
    console.log(`${method} ${path} -> network error ${error instanceof Error ? error.message : String(error)}`);
  }
}
const noAuth = await fetch(base + "/sandboxes?limit=1");
console.log(`GET /sandboxes without a key -> ${noAuth.status}`);
