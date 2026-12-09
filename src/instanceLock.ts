import { closeSync, mkdirSync, openSync, readFileSync, renameSync, statSync, unlinkSync, utimesSync, writeSync } from "node:fs";
import { createHash, randomUUID } from "node:crypto";
import os from "node:os";
import path from "node:path";

/**
 * Makes sure only one copy of the bot runs at a time.
 *
 * A lock file is created atomically (exclusive create). The running copy
 * refreshes its timestamp every few seconds. A lock is taken over only when it
 * is stale: its process is gone, or its heartbeat stopped (which also covers a
 * PID that Windows has reused for another program).
 */

export interface LockInfo {
  pid: number;
  host: string;
  startedAt: string;
  id: string;
}

export interface LockOptions {
  heartbeatMs?: number;
  /** A lock whose heartbeat is older than this is stale even if its PID exists. */
  staleMs?: number;
  /** For tests: is this PID running? */
  isAlive?: (pid: number) => boolean;
  now?: () => number;
}

export class AlreadyRunningError extends Error {
  constructor(
    readonly lockFile: string,
    readonly holder: LockInfo | null,
  ) {
    super(
      `Another copy of the bot is already running${holder ? ` (process ${holder.pid} on ${holder.host}, started ${holder.startedAt})` : ""}. ` +
        `Stop it before starting a new one${
          holder && holder.host === os.hostname()
            ? process.platform === "win32"
              ? ` (for example: taskkill /PID ${holder.pid} /F)`
              : ` (for example: kill ${holder.pid})`
            : ""
        }. Lock file: ${lockFile}`,
    );
    this.name = "AlreadyRunningError";
  }
}

export function processIsAlive(pid: number): boolean {
  try {
    process.kill(pid, 0); // signal 0 only checks; works on Windows too
    return true;
  } catch (err: any) {
    return err?.code === "EPERM"; // exists, but belongs to someone else
  }
}

function readLock(file: string): LockInfo | null {
  try {
    return JSON.parse(readFileSync(file, "utf8"));
  } catch {
    return null;
  }
}

export class InstanceLock {
  private timer: NodeJS.Timeout | null = null;
  private held = false;
  readonly info: LockInfo;
  private heartbeatMs: number;
  private staleMs: number;
  private isAlive: (pid: number) => boolean;
  private now: () => number;

  constructor(
    readonly file: string,
    opts: LockOptions = {},
  ) {
    this.heartbeatMs = opts.heartbeatMs ?? 10_000;
    this.staleMs = opts.staleMs ?? 60_000;
    this.isAlive = opts.isAlive ?? processIsAlive;
    this.now = opts.now ?? Date.now;
    this.info = { pid: process.pid, host: os.hostname(), startedAt: new Date().toISOString(), id: randomUUID() };
  }

  /** Take the lock or throw AlreadyRunningError. */
  acquire() {
    mkdirSync(path.dirname(this.file), { recursive: true });
    for (let attempt = 0; attempt < 3; attempt++) {
      if (this.tryCreate()) {
        this.held = true;
        this.timer = setInterval(() => this.beat(), this.heartbeatMs);
        this.timer.unref();
        return;
      }
      const holder = readLock(this.file);
      if (!this.isStale(holder)) throw new AlreadyRunningError(this.file, holder);
      // Move the stale lock aside atomically, so two starters can't both take it over.
      try {
        renameSync(this.file, `${this.file}.stale-${this.info.id}`);
        unlinkSync(`${this.file}.stale-${this.info.id}`);
      } catch {
        /* someone else got there first; try again */
      }
    }
    throw new AlreadyRunningError(this.file, readLock(this.file));
  }

  private tryCreate(): boolean {
    let fd: number;
    try {
      fd = openSync(this.file, "wx");
    } catch (err: any) {
      if (err?.code === "EEXIST") return false;
      throw err;
    }
    try {
      writeSync(fd, JSON.stringify(this.info, null, 2));
    } finally {
      closeSync(fd);
    }
    return true;
  }

  private isStale(holder: LockInfo | null): boolean {
    let mtime: number;
    try {
      mtime = statSync(this.file).mtimeMs;
    } catch {
      return true; // vanished
    }
    const age = this.now() - mtime;
    if (!holder) return age > this.staleMs; // half-written or corrupt: give a starting copy time to finish
    if (holder.host === os.hostname() && !this.isAlive(holder.pid)) return true;
    return age > this.staleMs;
  }

  private beat() {
    if (!this.held) return;
    const current = readLock(this.file);
    if (!current || current.id !== this.info.id) {
      // Our lock was taken (for example, we were frozen longer than staleMs). Stop rather than run twice.
      this.held = false;
      this.onLost?.();
      return;
    }
    const t = new Date(this.now());
    try {
      utimesSync(this.file, t, t);
    } catch {
      /* try again next beat */
    }
  }

  /** Called if another copy took the lock over while this one was still running. */
  onLost?: () => void;

  release() {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    if (!this.held) return;
    this.held = false;
    if (readLock(this.file)?.id === this.info.id) {
      try {
        unlinkSync(this.file);
      } catch {
        /* already gone */
      }
    }
  }
}

/**
 * The bot holds two locks: one for its data folder (so ledgers and sessions are
 * never written by two copies) and one per bot token in the user's home folder
 * (so two copies with different data folders still can't both answer on Discord).
 */
export function botLocks(dataDir: string, token: string, opts?: LockOptions): InstanceLock[] {
  const tokenHash = createHash("sha256").update(token).digest("hex").slice(0, 16);
  return [
    new InstanceLock(path.join(dataDir, "bot.lock"), opts),
    new InstanceLock(path.join(os.homedir(), ".discord-character-bot", `bot-${tokenHash}.lock`), opts),
  ];
}
