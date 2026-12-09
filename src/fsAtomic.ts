import { promises as fs } from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";

/**
 * Write a file atomically: write a temp file, then rename it over the target.
 * On Windows the rename can fail for a moment (EPERM/EBUSY/EACCES) while an
 * antivirus scanner or the search indexer has the target open, so retry briefly.
 */
export async function writeFileAtomic(file: string, data: string) {
  await fs.mkdir(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.${randomUUID().slice(0, 8)}.tmp`;
  await fs.writeFile(tmp, data);
  for (let attempt = 0; ; attempt++) {
    try {
      await fs.rename(tmp, file);
      return;
    } catch (err: any) {
      const transient = ["EPERM", "EBUSY", "EACCES"].includes(err?.code);
      if (!transient || attempt >= 8) {
        await fs.rm(tmp, { force: true }).catch(() => undefined);
        throw err;
      }
      await new Promise((r) => setTimeout(r, 25 * 2 ** attempt));
    }
  }
}
