import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { chromium } from "playwright";
import type { Browser, BrowserContext, Page } from "playwright";
import { pageAction } from "./browser-page.ts";
import type { PageActionInput, PageActionResult } from "./browser-page.ts";
import { fail, ok, optionalNumberField, stringField } from "./types.ts";
import type { ToolDefinition, ToolResult } from "./types.ts";

export interface BrowserSessionOptions {
  headless?: boolean;
  viewport?: { width: number; height: number };
  screenshotDir: string;
  maxSnapshotLines?: number;
}

interface Probe {
  doc: string;
  mutations: number;
  readyState: string;
  url: string;
}

export type BatchStep =
  | { action: "open"; url: string }
  | { action: "click"; ref: string }
  | { action: "fill"; ref: string; value: string }
  | { action: "select"; ref: string; value: string }
  | { action: "press"; key: string }
  | { action: "scroll"; deltaY: number };

const SETTLE_CAP_MS = 3_000;
const SETTLE_QUIET_MS = 200;

export class BrowserSession {
  private browser: Browser | undefined;
  private context: BrowserContext | undefined;
  private page: Page | undefined;
  private readonly headless: boolean;
  private readonly viewport: { width: number; height: number };
  private readonly screenshotDir: string;
  private readonly maxSnapshotLines: number;

  constructor(options: BrowserSessionOptions) {
    this.headless = options.headless ?? true;
    this.viewport = options.viewport ?? { width: 1280, height: 800 };
    this.screenshotDir = options.screenshotDir;
    this.maxSnapshotLines = options.maxSnapshotLines ?? 400;
  }

  async currentPage(): Promise<Page> {
    if (this.page !== undefined && !this.page.isClosed()) return this.page;
    if (this.browser === undefined || !this.browser.isConnected()) {
      this.browser = await chromium.launch({ headless: this.headless });
    }
    if (this.context === undefined) {
      this.context = await this.browser.newContext({ viewport: this.viewport, deviceScaleFactor: 1 });
    }
    this.page = await this.context.newPage();
    return this.page;
  }

  private async act(input: PageActionInput): Promise<PageActionResult> {
    const page = await this.currentPage();
    try {
      return await page.evaluate(pageAction, input);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      if (!message.includes("Execution context was destroyed")) throw error;
      await page.waitForLoadState("domcontentloaded", { timeout: 10_000 }).catch(() => undefined);
      return await page.evaluate(pageAction, input);
    }
  }

  private async probe(): Promise<Probe> {
    const result = await this.act({ kind: "probe" });
    if (result.kind !== "probe") throw new Error("unexpected probe result");
    return result;
  }

  private async settle(before: Probe): Promise<{ why: "quiet" | "cap"; ms: number }> {
    const started = Date.now();
    const cap = before.readyState === "loading" ? Math.max(SETTLE_CAP_MS, 6_000) : SETTLE_CAP_MS;
    let last = before;
    let quietSince = Date.now();
    for (;;) {
      await new Promise((resolve) => setTimeout(resolve, 100));
      const current = await this.probe().catch(() => last);
      const changed = current.doc !== last.doc || current.mutations !== last.mutations || current.url !== last.url;
      if (changed || current.readyState === "loading") quietSince = Date.now();
      last = current;
      const ms = Date.now() - started;
      if (current.readyState !== "loading" && Date.now() - quietSince >= SETTLE_QUIET_MS) return { why: "quiet", ms };
      if (ms >= cap) return { why: "cap", ms };
    }
  }

  private async outcome(before: Probe, settled: { why: string; ms: number }): Promise<string> {
    const after = await this.probe();
    const state = after.readyState === "loading" ? "still loading" : settled.why === "cap" ? "settle hit the cap" : "settled";
    if (after.url !== before.url) return `navigated to ${after.url} (${settled.ms}ms)`;
    if (after.doc !== before.doc || after.mutations !== before.mutations) return `page changed, ${state} (${settled.ms}ms)`;
    return `no change detected, ${state} (${settled.ms}ms)`;
  }

  async open(url: string): Promise<{ url: string; title: string; outcome: string }> {
    const page = await this.currentPage();
    const before = await this.probe();
    await page.goto(url, { waitUntil: "domcontentloaded", timeout: 30_000 });
    const settled = await this.settle(before);
    return { url: page.url(), title: await page.title(), outcome: await this.outcome(before, settled) };
  }

  async snapshot(): Promise<Extract<PageActionResult, { kind: "snapshot" }>> {
    const result = await this.act({ kind: "snapshot", maxLines: this.maxSnapshotLines });
    if (result.kind !== "snapshot") throw new Error("unexpected snapshot result");
    return result;
  }

  async click(ref: string): Promise<ToolResult> {
    const before = await this.probe();
    const target = await this.act({ kind: "inspect", ref });
    if (target.kind !== "inspect") return fail("unexpected inspect result");
    if (!target.ok) return fail(target.reason);
    if (target.disabled) return fail(`[${ref}] is disabled, nothing was clicked`);
    const page = await this.currentPage();
    await page.mouse.click(target.center.x, target.center.y);
    const settled = await this.settle(before);
    const outcome = await this.outcome(before, settled);
    return ok(`clicked [${ref}] ${target.handle.role} "${target.handle.name}"; ${outcome}`, {
      ref,
      url: page.url(),
      title: await page.title(),
    });
  }

  async fill(ref: string, value: string, append: boolean): Promise<ToolResult> {
    const before = await this.probe();
    const focused = await this.act({ kind: "focus", ref });
    if (focused.kind !== "focus") return fail("unexpected focus result");
    if (!focused.ok) return fail(focused.reason);
    const page = await this.currentPage();
    if (!append) await page.keyboard.press("ControlOrMeta+A");
    if (value.length > 1) await page.keyboard.insertText(value.slice(0, -1));
    if (value.length > 0) await page.keyboard.type(value.slice(-1));
    if (value.length === 0) await page.keyboard.press("Backspace");
    const readBack = await this.act({ kind: "value", ref });
    const actual = readBack.kind === "value" ? readBack.value : "";
    const settled = await this.settle(before);
    const outcome = await this.outcome(before, settled);
    const expected = append || focused.handle.inputType === "password" ? undefined : value;
    const mismatch = expected !== undefined && actual !== expected ? `; WARNING read-back shows "${actual.slice(0, 60)}"` : "";
    const shown = focused.handle.inputType === "password" ? `<${value.length} characters, hidden>` : `"${value.slice(0, 60)}"`;
    return ok(`typed ${shown} into [${ref}] ${focused.handle.role} "${focused.handle.name}"${mismatch}; ${outcome}`, { ref });
  }

  async select(ref: string, value: string): Promise<ToolResult> {
    const result = await this.act({ kind: "select", ref, value });
    if (result.kind !== "select") return fail("unexpected select result");
    if (!result.ok) return fail(result.reason);
    return ok(`selected "${result.value}" in [${ref}] ${result.handle.role} "${result.handle.name}"`, { ref });
  }

  async press(key: string): Promise<ToolResult> {
    const before = await this.probe();
    const page = await this.currentPage();
    await page.keyboard.press(key);
    const settled = await this.settle(before);
    return ok(`pressed ${key}; ${await this.outcome(before, settled)}`);
  }

  async scroll(deltaY: number): Promise<ToolResult> {
    const before = await this.probe();
    const page = await this.currentPage();
    await page.mouse.wheel(0, deltaY);
    const settled = await this.settle(before);
    return ok(`scrolled ${deltaY}px; ${await this.outcome(before, settled)}`);
  }

  async drag(fromRef: string, toRef: string): Promise<ToolResult> {
    const from = await this.act({ kind: "inspect", ref: fromRef });
    if (from.kind !== "inspect" || !from.ok) return fail(from.kind === "inspect" ? from.reason : "unexpected inspect result");
    const to = await this.act({ kind: "inspect", ref: toRef });
    if (to.kind !== "inspect" || !to.ok) return fail(to.kind === "inspect" ? to.reason : "unexpected inspect result");
    const before = await this.probe();
    const page = await this.currentPage();
    await page.mouse.move(from.center.x, from.center.y);
    await page.mouse.down();
    await page.mouse.move(to.center.x, to.center.y, { steps: 12 });
    await page.mouse.up();
    const settled = await this.settle(before);
    return ok(`dragged [${fromRef}] onto [${toRef}]; ${await this.outcome(before, settled)}`);
  }

  async readText(ref: string | undefined): Promise<ToolResult> {
    const result = await this.act(ref !== undefined ? { kind: "text", ref } : { kind: "text" });
    if (result.kind !== "text") return fail("unexpected text result");
    return ok(result.text.length > 0 ? result.text : "the page has no text", ref !== undefined ? { ref } : {});
  }

  async screenshot(): Promise<ToolResult> {
    const page = await this.currentPage();
    await mkdir(this.screenshotDir, { recursive: true });
    const path = join(this.screenshotDir, `browser-${Date.now()}.jpg`);
    const buffer = await page.screenshot({ type: "jpeg", quality: 70 });
    await writeFile(path, buffer);
    return {
      output: `screenshot saved to ${path}`,
      isError: false,
      image: { mimeType: "image/jpeg", data: buffer.toString("base64") },
    };
  }

  validateStep(step: BatchStep): string | undefined {
    if (step.action === "open") return /^https?:\/\//.test(step.url) ? undefined : "open needs an http(s) url";
    if (step.action === "press") return step.key.length > 0 ? undefined : "press needs a key";
    if (step.action === "scroll") return Number.isFinite(step.deltaY) ? undefined : "scroll needs a deltaY";
    if (step.ref.trim().length === 0) return `${step.action} needs a ref like e12`;
    if (step.action === "fill" && step.value.length === 0) return "fill needs a value (use press for clearing)";
    return undefined;
  }

  async runBatch(steps: BatchStep[]): Promise<ToolResult> {
    const lines: string[] = [];
    for (const [index, step] of steps.entries()) {
      let result: ToolResult;
      switch (step.action) {
        case "open": {
          const opened = await this.open(step.url);
          result = ok(`opened ${opened.url} (${opened.title}); ${opened.outcome}`);
          break;
        }
        case "click":
          result = await this.click(step.ref);
          break;
        case "fill":
          result = await this.fill(step.ref, step.value, false);
          break;
        case "select":
          result = await this.select(step.ref, step.value);
          break;
        case "press":
          result = await this.press(step.key);
          break;
        case "scroll":
          result = await this.scroll(step.deltaY);
          break;
      }
      lines.push(`step ${index + 1} ${step.action}: ${result.output}`);
      if (result.isError) {
        const snapshot = await this.snapshot().catch(() => undefined);
        if (snapshot !== undefined) {
          lines.push("page after failure:");
          lines.push(...snapshot.lines.slice(0, 60));
        }
        return { output: lines.join("\n"), isError: true };
      }
    }
    return ok(lines.join("\n"));
  }

  async close(): Promise<void> {
    const browser = this.browser;
    this.browser = undefined;
    this.context = undefined;
    this.page = undefined;
    if (browser === undefined) return;
    const closed = browser.close({ reason: "session closed" }).then(
      () => true,
      () => true,
    );
    await Promise.race([closed, new Promise<boolean>((resolve) => setTimeout(() => resolve(false), 5_000))]);
  }
}

const parseSteps = (input: Record<string, unknown>): BatchStep[] => {
  const raw = input.steps;
  if (!Array.isArray(raw) || raw.length === 0) throw new Error("steps must be a non-empty array");
  return raw.map((entry, index) => {
    if (typeof entry !== "object" || entry === null) throw new Error(`step ${index + 1} must be an object`);
    return entry as BatchStep;
  });
};

export interface BrowserToolOptions {
  session: BrowserSession;
}

export const createBrowserTools = (options: BrowserToolOptions): ToolDefinition[] => {
  const session = options.session;

  const openTool: ToolDefinition<{ url: string }> = {
    name: "browser_open",
    description: "Open a URL in the bot's browser. Starts a fresh browser page if none is open.",
    parameters: {
      type: "object",
      properties: { url: { type: "string", description: "Absolute http(s) URL to open." } },
      required: ["url"],
      additionalProperties: false,
    },
    parse(value) {
      const url = stringField(value, "url");
      if (!/^https?:\/\//.test(url)) throw new Error("url must start with http:// or https://");
      return { url };
    },
    async execute(value) {
      const page = await session.open(value.url);
      return ok(`opened ${page.url} (${page.title}); ${page.outcome}`);
    },
  };

  const snapshotTool: ToolDefinition<Record<string, never>> = {
    name: "browser_snapshot",
    description:
      "List the visible interactive elements of the current page with stable refs like e12. Refs persist across snapshots while the element lives, and a * marks elements new since the last snapshot. Use refs with browser_click, browser_fill, browser_select and browser_text. Take a new snapshot after navigation.",
    parameters: { type: "object", properties: {}, additionalProperties: false },
    parse() {
      return {};
    },
    async execute() {
      const snapshot = await session.snapshot();
      const header = [
        `url: ${snapshot.url}`,
        `title: ${snapshot.title}`,
        `${snapshot.refs.length} interactive elements${snapshot.truncated ? ", truncated" : ""}`,
      ];
      return ok([...header, ...snapshot.lines].join("\n"), { url: snapshot.url, count: snapshot.refs.length });
    },
  };

  const clickTool: ToolDefinition<{ ref: string }> = {
    name: "browser_click",
    description:
      "Click the element with the given ref from the latest snapshot. Validates visibility, viewport position and occlusion first; if the element is covered, nothing is clicked and the covering element is named. Reports whether the page navigated, changed, or did not change.",
    parameters: {
      type: "object",
      properties: { ref: { type: "string", description: "Element ref from the latest snapshot, like e12." } },
      required: ["ref"],
      additionalProperties: false,
    },
    parse(value) {
      return { ref: stringField(value, "ref") };
    },
    async execute(value) {
      return await session.click(value.ref);
    },
  };

  const fillTool: ToolDefinition<{ ref: string; value: string; append: boolean }> = {
    name: "browser_fill",
    description:
      "Type into the editable element with the given ref. Replaces the value by default (set append to keep it), reads the value back, and warns when the read-back does not match.",
    parameters: {
      type: "object",
      properties: {
        ref: { type: "string", description: "Element ref from the latest snapshot." },
        value: { type: "string", description: "Text to enter." },
        append: { type: "boolean", description: "Append instead of replacing." },
      },
      required: ["ref", "value"],
      additionalProperties: false,
    },
    parse(value) {
      return { ref: stringField(value, "ref"), value: stringField(value, "value"), append: value.append === true };
    },
    async execute(value) {
      return await session.fill(value.ref, value.value, value.append);
    },
  };

  const selectTool: ToolDefinition<{ ref: string; value: string }> = {
    name: "browser_select",
    description: "Choose an option in a select element by ref, matching by value or visible label.",
    parameters: {
      type: "object",
      properties: {
        ref: { type: "string", description: "Select element ref from the latest snapshot." },
        value: { type: "string", description: "Option value or label." },
      },
      required: ["ref", "value"],
      additionalProperties: false,
    },
    parse(value) {
      return { ref: stringField(value, "ref"), value: stringField(value, "value") };
    },
    async execute(value) {
      return await session.select(value.ref, value.value);
    },
  };

  const pressTool: ToolDefinition<{ key: string }> = {
    name: "browser_press",
    description: "Press a key or chord in the page, for example Enter, Tab, Escape or Control+A.",
    parameters: {
      type: "object",
      properties: { key: { type: "string", description: "Key or chord." } },
      required: ["key"],
      additionalProperties: false,
    },
    parse(value) {
      return { key: stringField(value, "key") };
    },
    async execute(value) {
      return await session.press(value.key);
    },
  };

  const scrollTool: ToolDefinition<{ deltaY: number }> = {
    name: "browser_scroll",
    description: "Scroll the page vertically by a pixel delta, positive scrolls down.",
    parameters: {
      type: "object",
      properties: { deltaY: { type: "number", description: "Pixels to scroll." } },
      required: ["deltaY"],
      additionalProperties: false,
    },
    parse(value) {
      const deltaY = optionalNumberField(value, "deltaY");
      if (deltaY === undefined) throw new Error("deltaY must be a number");
      return { deltaY };
    },
    async execute(value) {
      return await session.scroll(value.deltaY);
    },
  };

  const dragTool: ToolDefinition<{ from: string; to: string }> = {
    name: "browser_drag",
    description: "Drag the element with ref from onto the element with ref to, for example into a drop zone.",
    risk: "medium",
    parameters: {
      type: "object",
      properties: {
        from: { type: "string", description: "Source element ref." },
        to: { type: "string", description: "Target element ref." },
      },
      required: ["from", "to"],
      additionalProperties: false,
    },
    parse(value) {
      return { from: stringField(value, "from"), to: stringField(value, "to") };
    },
    async execute(value) {
      return await session.drag(value.from, value.to);
    },
  };

  const textTool: ToolDefinition<{ ref?: string }> = {
    name: "browser_text",
    description: "Read text from the current page. With a ref, returns that element's text; without, the whole page text.",
    parameters: {
      type: "object",
      properties: { ref: { type: "string", description: "Optional element ref from the latest snapshot." } },
      additionalProperties: false,
    },
    parse(value) {
      const ref = value.ref;
      if (ref !== undefined && typeof ref !== "string") throw new Error("ref must be a string");
      return ref !== undefined ? { ref } : {};
    },
    async execute(value) {
      return await session.readText(value.ref);
    },
  };

  const batchTool: ToolDefinition<{ steps: BatchStep[] }> = {
    name: "browser_batch",
    description:
      "Run several browser steps in one call. Every step is validated before the first one runs, so a typo in a later step does not leave a form half filled. Stops at the first failure and returns the page snapshot after it. Steps: {action:'open',url}, {action:'click',ref}, {action:'fill',ref,value}, {action:'select',ref,value}, {action:'press',key}, {action:'scroll',deltaY}.",
    risk: "medium",
    parameters: {
      type: "object",
      properties: {
        steps: {
          type: "array",
          description: "Ordered steps.",
          items: { type: "object", additionalProperties: true },
          minItems: 1,
          maxItems: 20,
        },
      },
      required: ["steps"],
      additionalProperties: false,
    },
    parse(value) {
      const steps = parseSteps(value);
      for (const [index, step] of steps.entries()) {
        const problem = session.validateStep(step);
        if (problem !== undefined) throw new Error(`step ${index + 1}: ${problem}`);
      }
      return { steps };
    },
    async execute(value) {
      return await session.runBatch(value.steps);
    },
  };

  const screenshotTool: ToolDefinition<Record<string, never>> = {
    name: "screenshot",
    description: "Capture the current browser page as a JPEG image and return it alongside a saved file path.",
    parameters: { type: "object", properties: {}, additionalProperties: false },
    parse() {
      return {};
    },
    async execute() {
      return await session.screenshot();
    },
  };

  const closeTool: ToolDefinition<Record<string, never>> = {
    name: "browser_close",
    description: "Close the bot's browser and release its resources.",
    parameters: { type: "object", properties: {}, additionalProperties: false },
    parse() {
      return {};
    },
    async execute() {
      await session.close();
      return ok("browser closed");
    },
  };

  return [
    openTool,
    snapshotTool,
    clickTool,
    fillTool,
    selectTool,
    pressTool,
    scrollTool,
    dragTool,
    textTool,
    batchTool,
    screenshotTool,
    closeTool,
  ];
};
