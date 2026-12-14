const key = process.env.SUBQ_API_KEY ?? "";
const baseUrl = (process.env.SUBQ_BASE_URL ?? "https://api.subq.ai/v1").replace(/\/$/, "");
const models = await fetch(`${baseUrl}/models`, { headers: { authorization: `Bearer ${key}` } }).then((r) => r.json() as Promise<{ data: { id: string }[] }>);
const ids = models.data.map((model) => model.id);
console.log(`models: ${ids.join(", ")}`);
for (const model of ["subq-savant-latest", "subq-snap-latest", "subq-snap-1.2"]) {
  const response = await fetch(`${baseUrl}/chat/completions`, {
    method: "POST",
    headers: { "content-type": "application/json", authorization: `Bearer ${key}` },
    body: JSON.stringify({ model, messages: [{ role: "user", content: "Say ok." }], max_tokens: 5 }),
  });
  const body = (await response.text()).replace(/\s+/g, " ").slice(0, 220);
  console.log(`${model} -> ${response.status} ${body}`);
}
