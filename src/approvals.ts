import { promises as fs } from "node:fs";
import path from "node:path";

export interface GuildRecord {
  name: string;
  at: string; // when approved / requested / denied
  by?: string; // user id that approved or denied
}

export interface ApprovalData {
  approved: Record<string, GuildRecord>;
  pending: Record<string, GuildRecord>;
  denied: Record<string, GuildRecord>;
}

/**
 * Which servers the operator has allowed the bot to run on. Kept in
 * DATA_DIR/approvals.json. A server is unapproved until the owner approves it.
 */
export class Approvals {
  private data: ApprovalData | null = null;
  private queue: Promise<unknown> = Promise.resolve();

  constructor(private file: string) {}

  static inDataDir(dataDir: string) {
    return new Approvals(path.join(dataDir, "approvals.json"));
  }

  private async load(): Promise<ApprovalData> {
    if (this.data) return this.data;
    try {
      this.data = JSON.parse(await fs.readFile(this.file, "utf8"));
    } catch (err: any) {
      if (err?.code !== "ENOENT") throw err;
      this.data = { approved: {}, pending: {}, denied: {} };
    }
    this.data!.approved ??= {};
    this.data!.pending ??= {};
    this.data!.denied ??= {};
    return this.data!;
  }

  private change<T>(fn: (d: ApprovalData) => T): Promise<T> {
    const next = this.queue
      .catch(() => undefined)
      .then(async () => {
        const d = await this.load();
        const result = fn(d);
        await fs.mkdir(path.dirname(this.file), { recursive: true });
        const tmp = `${this.file}.${process.pid}.tmp`;
        await fs.writeFile(tmp, JSON.stringify(d, null, 2));
        await fs.rename(tmp, this.file);
        return result;
      });
    this.queue = next;
    return next;
  }

  async isApproved(guildId: string) {
    return !!(await this.load()).approved[guildId];
  }

  async list() {
    return structuredClone(await this.load());
  }

  /** Record a request. Returns false if this server is already pending, approved or denied. */
  async request(guildId: string, name: string) {
    return this.change((d) => {
      if (d.approved[guildId] || d.pending[guildId] || d.denied[guildId]) return false;
      d.pending[guildId] = { name, at: new Date().toISOString() };
      return true;
    });
  }

  async approve(guildId: string, by: string, name?: string) {
    return this.change((d) => {
      const known = d.pending[guildId] ?? d.denied[guildId] ?? d.approved[guildId];
      d.approved[guildId] = { name: name ?? known?.name ?? guildId, at: new Date().toISOString(), by };
      delete d.pending[guildId];
      delete d.denied[guildId];
      return d.approved[guildId];
    });
  }

  /** Deny a pending request or revoke an approval. */
  async deny(guildId: string, by: string, name?: string) {
    return this.change((d) => {
      const known = d.pending[guildId] ?? d.approved[guildId] ?? d.denied[guildId];
      const was = d.approved[guildId] ? "approved" : d.pending[guildId] ? "pending" : "unknown";
      d.denied[guildId] = { name: name ?? known?.name ?? guildId, at: new Date().toISOString(), by };
      delete d.pending[guildId];
      delete d.approved[guildId];
      return was;
    });
  }

  /** The server removed the bot: forget a pending request (approvals and denials are kept). */
  async forgetPending(guildId: string) {
    return this.change((d) => {
      delete d.pending[guildId];
    });
  }
}
