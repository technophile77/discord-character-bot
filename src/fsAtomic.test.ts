import { mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { writeFileAtomic } from "./fsAtomic";

it("writes atomically and leaves no temp files behind, even when writes overlap", async () => {
  const dir = mkdtempSync(path.join(tmpdir(), "atomic-"));
  const file = path.join(dir, "x.json");
  await Promise.all(Array.from({ length: 20 }, (_, n) => writeFileAtomic(file, JSON.stringify({ n }))));
  expect(typeof JSON.parse(readFileSync(file, "utf8")).n).toBe("number");
  expect(readdirSync(dir)).toEqual(["x.json"]);
  rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
});
