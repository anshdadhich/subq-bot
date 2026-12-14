import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { Page } from "playwright";
import { fail, ok, numberField, optionalNumberField, stringField } from "./types.ts";
import type { ToolDefinition, ToolResult } from "./types.ts";

export interface Computer {
  readonly kind: string;
  screenshot(): Promise<ToolResult>;
  click(x: number, y: number, button: "left" | "right" | "middle"): Promise<ToolResult>;
  typeText(text: string): Promise<ToolResult>;
  pressKey(key: string): Promise<ToolResult>;
  scroll(deltaX: number, deltaY: number, x?: number, y?: number): Promise<ToolResult>;
  close(): Promise<void>;
}

export interface PlaywrightComputerOptions {
  getPage(): Promise<Page>;
  screenshotDir: string;
}

const KEY_PATTERN = /^[A-Za-z0-9+\-]+$/;

export class PlaywrightComputer implements Computer {
  readonly kind = "playwright";
  private readonly getPage: () => Promise<Page>;
  private readonly screenshotDir: string;

  constructor(options: PlaywrightComputerOptions) {
    this.getPage = options.getPage;
    this.screenshotDir = options.screenshotDir;
  }

  async screenshot(): Promise<ToolResult> {
    const page = await this.getPage();
    await mkdir(this.screenshotDir, { recursive: true });
    const path = join(this.screenshotDir, `screen-${Date.now()}.jpg`);
    const buffer = await page.screenshot({ type: "jpeg", quality: 70 });
    await writeFile(path, buffer);
    const viewport = page.viewportSize();
    const size = viewport !== null ? `${viewport.width}x${viewport.height}` : "unknown size";
    return {
      output: `screenshot saved to ${path} (${size}, coordinates are CSS pixels)`,
      isError: false,
      image: { mimeType: "image/jpeg", data: buffer.toString("base64") },
    };
  }

  async click(x: number, y: number, button: "left" | "right" | "middle"): Promise<ToolResult> {
    const page = await this.getPage();
    const viewport = page.viewportSize();
    if (viewport !== null && (x < 0 || y < 0 || x > viewport.width || y > viewport.height)) {
      return fail(`(${x}, ${y}) is outside the ${viewport.width}x${viewport.height} viewport, nothing was clicked`);
    }
    await page.mouse.click(x, y, { button });
    return ok(`clicked (${x}, ${y}) with the ${button} button`);
  }

  async typeText(text: string): Promise<ToolResult> {
    const page = await this.getPage();
    await page.keyboard.type(text, { delay: 15 });
    return ok(`typed ${text.length} characters`);
  }

  async pressKey(key: string): Promise<ToolResult> {
    if (!KEY_PATTERN.test(key)) return fail(`invalid key: ${key}`);
    const page = await this.getPage();
    await page.keyboard.press(key);
    return ok(`pressed ${key}`);
  }

  async scroll(deltaX: number, deltaY: number, x?: number, y?: number): Promise<ToolResult> {
    const page = await this.getPage();
    if (x !== undefined && y !== undefined) await page.mouse.move(x, y);
    await page.mouse.wheel(deltaX, deltaY);
    return ok(`scrolled by (${deltaX}, ${deltaY})`);
  }

  async close(): Promise<void> {}
}

export const createComputerTools = (computer: Computer): ToolDefinition[] => {
  const screenshotTool: ToolDefinition<Record<string, never>> = {
    name: "computer_screenshot",
    description: "Capture the bot's screen as a JPEG image with its pixel size. Use it before clicking by coordinates.",
    parameters: { type: "object", properties: {}, additionalProperties: false },
    parse() {
      return {};
    },
    async execute() {
      return await computer.screenshot();
    },
  };

  const clickTool: ToolDefinition<{ x: number; y: number; button: "left" | "right" | "middle" }> = {
    name: "computer_click",
    description: "Click at CSS-pixel coordinates on the bot's screen. Prefer browser_click by index when a browser snapshot is available.",
    risk: "medium",
    parameters: {
      type: "object",
      properties: {
        x: { type: "number", description: "X coordinate in CSS pixels." },
        y: { type: "number", description: "Y coordinate in CSS pixels." },
        button: { type: "string", enum: ["left", "right", "middle"], description: "Mouse button, left by default." },
      },
      required: ["x", "y"],
      additionalProperties: false,
    },
    parse(input) {
      const button = input.button;
      if (button !== undefined && button !== "left" && button !== "right" && button !== "middle") {
        throw new Error("button must be left, right or middle");
      }
      return { x: numberField(input, "x"), y: numberField(input, "y"), button: button ?? "left" };
    },
    async execute(input) {
      return await computer.click(input.x, input.y, input.button);
    },
  };

  const typeTool: ToolDefinition<{ text: string }> = {
    name: "computer_type",
    description: "Type text into the focused control on the bot's screen.",
    parameters: {
      type: "object",
      properties: { text: { type: "string", description: "Text to type." } },
      required: ["text"],
      additionalProperties: false,
    },
    parse(input) {
      return { text: stringField(input, "text") };
    },
    async execute(input) {
      return await computer.typeText(input.text);
    },
  };

  const keyTool: ToolDefinition<{ key: string }> = {
    name: "computer_press_key",
    description: "Press a key or chord on the bot's screen, for example Enter, Tab, Escape or Control+A.",
    parameters: {
      type: "object",
      properties: { key: { type: "string", description: "Key or chord like Enter or Control+A." } },
      required: ["key"],
      additionalProperties: false,
    },
    parse(input) {
      return { key: stringField(input, "key") };
    },
    async execute(input) {
      return await computer.pressKey(input.key);
    },
  };

  const scrollTool: ToolDefinition<{ deltaX: number; deltaY: number; x?: number; y?: number }> = {
    name: "computer_scroll",
    description: "Scroll the bot's screen by a pixel delta, optionally at a position.",
    parameters: {
      type: "object",
      properties: {
        deltaX: { type: "number", description: "Horizontal scroll amount." },
        deltaY: { type: "number", description: "Vertical scroll amount, positive scrolls down." },
        x: { type: "number", description: "Optional X position to scroll at." },
        y: { type: "number", description: "Optional Y position to scroll at." },
      },
      required: ["deltaX", "deltaY"],
      additionalProperties: false,
    },
    parse(input) {
      const x = optionalNumberField(input, "x");
      const y = optionalNumberField(input, "y");
      return {
        deltaX: numberField(input, "deltaX"),
        deltaY: numberField(input, "deltaY"),
        ...(x !== undefined ? { x } : {}),
        ...(y !== undefined ? { y } : {}),
      };
    },
    async execute(input) {
      return await computer.scroll(input.deltaX, input.deltaY, input.x, input.y);
    },
  };

  return [screenshotTool, clickTool, typeTool, keyTool, scrollTool];
};
