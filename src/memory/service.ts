import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { redact } from "../core/redact.ts";

const MAX_NOTE_CHARS = 2_000;
const MAX_NOTES = 200;

export class MemoryService {
  private readonly dir: string;

  constructor(dir: string) {
    this.dir = dir;
  }

  private file(botId: string): string {
    return join(this.dir, botId, "MEMORY.md");
  }

  async add(botId: string, text: string): Promise<void> {
    const note = redact(text.trim()).slice(0, MAX_NOTE_CHARS);
    if (note.length === 0) return;
    const existing = await this.list(botId);
    if (existing.includes(note)) return;
    const next = [...existing, note].slice(-MAX_NOTES);
    await mkdir(join(this.dir, botId), { recursive: true });
    await writeFile(this.file(botId), next.map((entry) => `- ${entry}`).join("\n") + "\n", "utf8");
  }

  async remove(botId: string, text: string): Promise<boolean> {
    const existing = await this.list(botId);
    const next = existing.filter((entry) => entry !== text);
    if (next.length === existing.length) return false;
    await writeFile(this.file(botId), next.length > 0 ? next.map((entry) => `- ${entry}`).join("\n") + "\n" : "", "utf8");
    return true;
  }

  async list(botId: string): Promise<string[]> {
    let content = "";
    try {
      content = await readFile(this.file(botId), "utf8");
    } catch {
      return [];
    }
    return content
      .split("\n")
      .map((line) => line.trim())
      .filter((line) => line.startsWith("- "))
      .map((line) => line.slice(2));
  }

  async recall(botId: string, query: string, limit = 5): Promise<string[]> {
    const notes = await this.list(botId);
    const terms = query.toLowerCase().split(/\W+/).filter((term) => term.length > 2);
    const scored = notes
      .map((note) => {
        const lower = note.toLowerCase();
        return { note, score: terms.reduce((total, term) => total + (lower.includes(term) ? 1 : 0), 0) };
      })
      .filter((entry) => entry.score > 0)
      .sort((a, b) => b.score - a.score);
    return scored.slice(0, limit).map((entry) => entry.note);
  }

  async promptBlock(botId: string, query: string): Promise<string> {
    const recalled = await this.recall(botId, query);
    if (recalled.length === 0) return "";
    return ["Relevant memory from earlier chats:", ...recalled.map((note) => `- ${note}`)].join("\n");
  }
}
