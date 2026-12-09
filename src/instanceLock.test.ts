import { mkdtempSync, rmSync, writeFileSync, utimesSync, existsSync, readFileSync } from "node:fs";
import { tmpdir, hostname } from "node:os";
import path from "node:path";
import { InstanceLock, AlreadyRunningError, botLocks } from "./instanceLock";

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(path.join(tmpdir(), "lock-"));
});
afterEach(() => rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }));

it("lets only one copy hold the lock", () => {
  const file = path.join(dir, "bot.lock");
  const a = new InstanceLock(file);
  a.acquire();
  const b = new InstanceLock(file);
  expect(() => b.acquire()).toThrow(AlreadyRunningError);
  expect(() => b.acquire()).toThrow(/already running \(process \d+/);
  a.release();
  expect(existsSync(file)).toBe(false);
  b.acquire(); // free again after a clean shutdown
  b.release();
});

it("takes over a lock left by a copy that crashed", () => {
  const file = path.join(dir, "bot.lock");
  writeFileSync(file, JSON.stringify({ pid: 999999, host: hostname(), startedAt: "x", id: "dead" }));
  const lock = new InstanceLock(file, { isAlive: () => false });
  lock.acquire();
  expect(JSON.parse(readFileSync(file, "utf8")).id).toBe(lock.info.id);
  lock.release();
});

it("takes over when the holder's heartbeat stopped even if its PID was reused", () => {
  const file = path.join(dir, "bot.lock");
  writeFileSync(file, JSON.stringify({ pid: 4, host: hostname(), startedAt: "x", id: "old" }));
  const old = new Date(Date.now() - 5 * 60_000);
  utimesSync(file, old, old);
  const lock = new InstanceLock(file, { isAlive: () => true, staleMs: 60_000 });
  lock.acquire();
  lock.release();
});

it("refuses while the holder is alive and its heartbeat is fresh", () => {
  const file = path.join(dir, "bot.lock");
  writeFileSync(file, JSON.stringify({ pid: 4, host: hostname(), startedAt: "x", id: "live" }));
  const lock = new InstanceLock(file, { isAlive: () => true });
  expect(() => lock.acquire()).toThrow(AlreadyRunningError);
  expect(JSON.parse(readFileSync(file, "utf8")).id).toBe("live"); // untouched
});

it("does not remove another copy's lock on release", () => {
  const file = path.join(dir, "bot.lock");
  const a = new InstanceLock(file);
  a.acquire();
  writeFileSync(file, JSON.stringify({ pid: 4, host: hostname(), startedAt: "x", id: "other" }));
  a.release();
  expect(existsSync(file)).toBe(true);
});

it("locks both the data folder and the bot token", () => {
  const [data, token] = botLocks(dir, "secret-token");
  expect(data.file).toBe(path.join(dir, "bot.lock"));
  expect(token.file).toMatch(/bot-[0-9a-f]{16}\.lock$/);
  expect(token.file).not.toContain("secret-token");
});
