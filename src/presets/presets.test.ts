import { readFile } from "node:fs/promises";
import { PRESETS, SOURCES_DIR } from "./index";
import { appearsIn, normaliseForMatch } from "../retrieval";

const bundled = Object.values(PRESETS).filter((p) => p.sources.every((s) => "file" in s));

it("bundles four public-domain characters", () => {
  expect(bundled.map((p) => p.id).sort()).toEqual(["carmilla", "dracula", "holmes", "poe"]);
});

describe.each(bundled.map((p) => [p.name, p] as const))("%s", (_name, p) => {
  it("finds every VOICE quotation word for word in the bundled text", async () => {
    const texts = await Promise.all(
      p.sources.map(async (s) => ({ text: await readFile(new URL((s as { file: string }).file, SOURCES_DIR), "utf8") })),
    );
    for (const q of p.quotations) expect([q, appearsIn(q, texts)]).toEqual([q, true]);
  });

  it("quotes only checked lines in VOICE", () => {
    const voice = normaliseForMatch(p.voice);
    for (const q of p.quotations) expect(voice).toContain(normaliseForMatch(q));
  });

  it("keeps the Project Gutenberg license text out of the bundled files", async () => {
    for (const s of p.sources) {
      const text = await readFile(new URL((s as { file: string }).file, SOURCES_DIR), "utf8");
      expect(/gutenberg/i.test(text)).toBe(false);
    }
  });
});
