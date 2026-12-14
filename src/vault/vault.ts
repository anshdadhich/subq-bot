import { createCipheriv, createDecipheriv, randomBytes, scryptSync } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname } from "node:path";

interface VaultEntry {
  iv: string;
  tag: string;
  data: string;
}

interface VaultFile {
  version: 1;
  entries: Record<string, VaultEntry>;
}

const deriveKey = (passphrase: string, salt: Buffer): Buffer => scryptSync(passphrase, salt, 32);

export class Vault {
  private readonly path: string;
  private readonly passphrase: string;
  private entries: Record<string, VaultEntry> = {};

  private constructor(path: string, passphrase: string) {
    this.path = path;
    this.passphrase = passphrase;
  }

  static async open(path: string, passphrase: string): Promise<Vault> {
    const vault = new Vault(path, passphrase);
    try {
      const parsed = JSON.parse(await readFile(path, "utf8")) as VaultFile;
      vault.entries = parsed.entries ?? {};
    } catch {
      vault.entries = {};
    }
    return vault;
  }

  private async persist(): Promise<void> {
    const file: VaultFile = { version: 1, entries: this.entries };
    await mkdir(dirname(this.path), { recursive: true });
    await writeFile(this.path, JSON.stringify(file, null, 2), "utf8");
  }

  async set(key: string, value: string): Promise<void> {
    if (this.passphrase.length === 0) throw new Error("vault passphrase is not configured");
    const salt = randomBytes(16);
    const iv = randomBytes(12);
    const cipher = createCipheriv("aes-256-gcm", deriveKey(this.passphrase, salt), iv);
    const encrypted = Buffer.concat([cipher.update(value, "utf8"), cipher.final()]);
    this.entries[key] = {
      iv: Buffer.concat([salt, iv]).toString("base64"),
      tag: cipher.getAuthTag().toString("base64"),
      data: encrypted.toString("base64"),
    };
    await this.persist();
  }

  get(key: string): string | undefined {
    const entry = this.entries[key];
    if (entry === undefined || this.passphrase.length === 0) return undefined;
    try {
      const ivAndSalt = Buffer.from(entry.iv, "base64");
      const salt = ivAndSalt.subarray(0, 16);
      const iv = ivAndSalt.subarray(16);
      const decipher = createDecipheriv("aes-256-gcm", deriveKey(this.passphrase, salt), iv);
      decipher.setAuthTag(Buffer.from(entry.tag, "base64"));
      return Buffer.concat([decipher.update(Buffer.from(entry.data, "base64")), decipher.final()]).toString("utf8");
    } catch {
      return undefined;
    }
  }

  keys(): string[] {
    return Object.keys(this.entries);
  }

  async remove(key: string): Promise<boolean> {
    if (!(key in this.entries)) return false;
    delete this.entries[key];
    await this.persist();
    return true;
  }
}
