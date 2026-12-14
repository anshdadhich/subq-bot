import { chromium } from "playwright";
import type { Browser, Page } from "playwright";

const base = process.argv[2] ?? "http://127.0.0.1:8901";
const botId = `ui-test-${Date.now()}`;
const step = (name: string, detail = ""): void => console.log(`--- ${name}${detail.length > 0 ? ": " + detail : ""}`);

const browser: Browser = await chromium.launch({ headless: true });
const page: Page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
const failures: string[] = [];
const check = (condition: boolean, name: string): void => {
  if (condition) {
    step(name, "ok");
  } else {
    step(name, "FAILED");
    failures.push(name);
  }
};

try {
  await page.goto(base + "/", { waitUntil: "domcontentloaded" });
  check((await page.title()) === "SubQ Bot", "page loads");

  await page.fill("#bot", botId);
  await page.click("#connect");
  await page.waitForFunction(() => document.getElementById("status")?.textContent === "connected", undefined, { timeout: 15_000 });
  check(true, "connect to bot");

  await page.fill("#prompt", "Use run_command to print the output of `uname -s && node --version`, then say which OS you are on in one sentence.");
  await page.click("#send");
  await page.waitForFunction(() => document.getElementById("status")?.textContent === "working", undefined, { timeout: 15_000 });
  check(true, "turn starts");

  await page.waitForFunction(
    () => {
      const status = document.getElementById("status")?.textContent;
      return status !== "working" && document.querySelectorAll(".msg.assistant").length > 0;
    },
    undefined,
    { timeout: 180_000 },
  );
  const status = await page.textContent("#status");
  check(status === "idle", `turn ends (status: ${status})`);

  const reply = (await page.textContent(".msg.assistant:last-of-type")) ?? "";
  step("assistant reply", reply.replace(/\s+/g, " ").slice(0, 200));
  check(reply.toLowerCase().includes("linux"), "reply mentions Linux");

  const actions = await page.locator(".action").count();
  check(actions >= 2, `action stream shows tool activity (${actions} entries)`);
  const actionText = (await page.textContent("#actions")) ?? "";
  check(actionText.includes("run_command"), "action stream names run_command");
  check(actionText.includes("Linux"), "tool output shows Linux");

  await page.click("#take");
  await page.waitForFunction(() => document.getElementById("release")?.hasAttribute("disabled") === false, undefined, { timeout: 10_000 });
  check(true, "take control");

  const blocked = await fetch(`${base}/api/bots/${encodeURIComponent(botId)}/run`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ prompt: "should be refused" }),
  });
  check(blocked.status === 409, `run refused while a person holds control (${blocked.status})`);

  await page.click("#release");
  await page.waitForFunction(() => document.getElementById("release")?.hasAttribute("disabled") === true, undefined, { timeout: 10_000 });
  const allowed = await fetch(`${base}/api/bots/${encodeURIComponent(botId)}/run`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ prompt: "reply with exactly: back in control" }),
  });
  check(allowed.status === 202, `run accepted after handing back (${allowed.status})`);
  await page.waitForFunction(
    () => [...document.querySelectorAll(".msg.assistant")].some((node) => (node.textContent ?? "").includes("back in control")),
    undefined,
    { timeout: 180_000 },
  );
  check(true, "second turn completes after hand-back");

  await page.fill("#memory-text", "the user tested the UI on WSL");
  await page.click("#memory-form button[type=submit]");
  await page.waitForFunction(
    () => [...document.querySelectorAll("#memory li")].some((node) => (node.textContent ?? "").includes("tested the UI")),
    undefined,
    { timeout: 10_000 },
  );
  check(true, "memory note appears in the UI");
} catch (error) {
  step("crash", error instanceof Error ? error.message : String(error));
  failures.push("crash");
} finally {
  await browser.close();
}

if (failures.length > 0) {
  console.log(`\nUI TEST FAILED: ${failures.join(", ")}`);
  process.exit(1);
}
console.log("\nUI TEST OK");
