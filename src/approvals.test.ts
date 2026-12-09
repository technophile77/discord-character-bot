import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { Approvals } from "./approvals";

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(path.join(tmpdir(), "ap-"));
});
afterEach(() => rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }));

it("servers start unapproved and need the owner's approval", async () => {
  const a = Approvals.inDataDir(dir);
  expect(await a.isApproved("1")).toBe(false);
  expect(await a.request("1", "Tavern")).toBe(true);
  expect(await a.request("1", "Tavern")).toBe(false); // only one DM per request
  expect(await a.isApproved("1")).toBe(false);
  await a.approve("1", "owner");
  expect(await a.isApproved("1")).toBe(true);
  expect((await a.list()).pending).toEqual({});
});

it("approvals survive a restart, and revoking turns a server off", async () => {
  await Approvals.inDataDir(dir).approve("2", "owner", "Keep");
  const again = Approvals.inDataDir(dir);
  expect(await again.isApproved("2")).toBe(true);
  expect(await again.deny("2", "owner")).toBe("approved");
  expect(await again.isApproved("2")).toBe(false);
  expect((await again.list()).denied["2"].name).toBe("Keep");
  expect(await again.request("2", "Keep")).toBe(false); // denied servers are left, not asked about again
});

it("forgets a pending request when the server removes the bot", async () => {
  const a = Approvals.inDataDir(dir);
  await a.request("3", "Gone");
  await a.forgetPending("3");
  expect((await a.list()).pending).toEqual({});
});
