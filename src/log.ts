import { appendFileSync, mkdirSync, renameSync, statSync } from "node:fs";
import path from "node:path";

const MAX_BYTES = 5 * 1024 * 1024;

/**
 * Plain append-only log file (one JSON object per line), rotated to `.1` at 5 MB.
 * Also echoed to the console. Lives outside the repo's tracked files (logs/ is gitignored).
 */
export class Logger {
  private file: string | null = null;

  configure(dir: string, name = "character-bot.log") {
    mkdirSync(dir, { recursive: true });
    this.file = path.join(dir, name);
  }

  private write(level: string, message: string, details?: Record<string, unknown>) {
    const entry = { time: new Date().toISOString(), level, message, ...(details ?? {}) };
    const line = JSON.stringify(entry);
    (level === "error" ? console.error : console.log)(`[${entry.time}] ${level.toUpperCase()} ${message}`);
    if (!this.file) return;
    try {
      if ((statSync(this.file, { throwIfNoEntry: false })?.size ?? 0) > MAX_BYTES) {
        renameSync(this.file, `${this.file}.1`);
      }
      appendFileSync(this.file, line + "\n");
    } catch (err) {
      console.error("Could not write log file", err);
    }
  }

  info(message: string, details?: Record<string, unknown>) {
    this.write("info", message, details);
  }
  warn(message: string, details?: Record<string, unknown>) {
    this.write("warn", message, details);
  }
  error(message: string, details?: Record<string, unknown>) {
    this.write("error", message, details);
  }
}

export const log = new Logger();
