import { promises as fs } from "node:fs";
import path from "node:path";
import { GuildData } from "./types.js";

const SAFE_ID = /^[0-9A-Za-z_-]+$/;

function assertSafe(part: string, what: string): string {
  if (!SAFE_ID.test(part)) throw new Error(`Invalid ${what}: ${part}`);
  return part;
}

/** Turn a display name into a character id: "Achilles, son of Peleus" -> "achilles-son-of-peleus". */
export function slugify(name: string): string {
  const slug = name
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 40);
  return slug || "character";
}

/** Sanitise an uploaded file name to something safe to store on disk. */
export function safeFileName(name: string): string {
  const base = path.basename(name).replace(/[^0-9A-Za-z._-]+/g, "_").replace(/^\.+/, "");
  return (base || "source.txt").slice(0, 80);
}

/**
 * JSON-file store: one file per guild, plus a folder of source texts per character.
 * Writes are atomic (temp file + rename) and serialised per guild.
 */
export class Store {
  private cache = new Map<string, GuildData>();
  private queues = new Map<string, Promise<unknown>>();

  constructor(private dataDir: string) {}

  private guildFile(guildId: string) {
    return path.join(this.dataDir, "guilds", `${assertSafe(guildId, "guild id")}.json`);
  }

  sourceDir(guildId: string, characterId: string) {
    return path.join(
      this.dataDir,
      "sources",
      assertSafe(guildId, "guild id"),
      assertSafe(characterId, "character id"),
    );
  }

  async get(guildId: string): Promise<GuildData> {
    const cached = this.cache.get(guildId);
    if (cached) return cached;
    let data: GuildData;
    try {
      data = JSON.parse(await fs.readFile(this.guildFile(guildId), "utf8"));
    } catch (err: any) {
      if (err?.code !== "ENOENT") throw err;
      data = { characters: {}, channels: {}, ledgers: {}, sessions: {} };
    }
    data.characters ??= {};
    data.channels ??= {};
    data.ledgers ??= {};
    data.sessions ??= {};
    // "Every message" used to be the default; channels that never chose it move to smart.
    for (const a of Object.values(data.channels)) if (a.trigger === "all" && !a.triggerChosen) a.trigger = "smart";
    this.cache.set(guildId, data);
    return data;
  }

  /** Run a read-modify-write on a guild's data, one at a time per guild. */
  update<T>(guildId: string, fn: (data: GuildData) => T | Promise<T>): Promise<T> {
    const prev = this.queues.get(guildId) ?? Promise.resolve();
    const next = prev
      .catch(() => undefined)
      .then(async () => {
        const data = await this.get(guildId);
        const result = await fn(data);
        await this.write(guildId, data);
        return result;
      });
    this.queues.set(guildId, next);
    return next;
  }

  private async write(guildId: string, data: GuildData) {
    const file = this.guildFile(guildId);
    await fs.mkdir(path.dirname(file), { recursive: true });
    const tmp = `${file}.${process.pid}.tmp`;
    await fs.writeFile(tmp, JSON.stringify(data, null, 2));
    await fs.rename(tmp, file);
  }

  /** Write a character's system prompt where the CLI can read it (outside its sandbox). */
  async writePrompt(guildId: string, characterId: string, text: string) {
    const dir = path.join(this.dataDir, "prompts");
    await fs.mkdir(dir, { recursive: true });
    const file = path.join(dir, `${assertSafe(guildId, "guild id")}-${assertSafe(characterId, "character id")}.txt`);
    await fs.writeFile(file, text, "utf8");
    return file;
  }

  /** Write a shared prompt file (not tied to a character). */
  async writeSharedPrompt(name: string, text: string) {
    const dir = path.join(this.dataDir, "prompts");
    await fs.mkdir(dir, { recursive: true });
    const file = path.join(dir, `${assertSafe(name, "prompt name")}.txt`);
    await fs.writeFile(file, text, "utf8");
    return file;
  }

  async saveSource(guildId: string, characterId: string, fileName: string, text: string) {
    const dir = this.sourceDir(guildId, characterId);
    await fs.mkdir(dir, { recursive: true });
    const name = safeFileName(fileName);
    await fs.writeFile(path.join(dir, name), text, "utf8");
    return name;
  }

  async readSources(guildId: string, characterId: string, files: string[]) {
    const dir = this.sourceDir(guildId, characterId);
    const out: { file: string; text: string }[] = [];
    for (const file of files) {
      try {
        out.push({ file, text: await fs.readFile(path.join(dir, safeFileName(file)), "utf8") });
      } catch (err: any) {
        if (err?.code !== "ENOENT") throw err;
      }
    }
    return out;
  }

  async deleteSources(guildId: string, characterId: string) {
    await fs.rm(this.sourceDir(guildId, characterId), { recursive: true, force: true });
  }
}
