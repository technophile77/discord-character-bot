import { parseSixLines, formatSixLines } from "./sixLines";
import { DEFAULT_ASK } from "./types";

it("parses the handout layout, numbered and multi-line", () => {
  const p = parseSixLines(
    [
      "NAME: Achilles",
      "1 WHO: Achilles, son of Peleus.",
      "Proud, wounded, blunt.",
      "2. VOICE: A: one",
      "B: two",
      "**NEVER**: No lists.",
      "SOURCE - The Iliad.",
      "6 LEDGER: ignored",
    ].join("\n"),
  );
  expect(p.name).toBe("Achilles");
  expect(p.who).toBe("Achilles, son of Peleus.\nProud, wounded, blunt.");
  expect(p.voice).toBe("A: one\nB: two");
  expect(p.never).toBe("No lists.");
  expect(p.source).toBe("The Iliad.");
  expect(p.ask).toBe(DEFAULT_ASK);
  expect(parseSixLines(formatSixLines(p))).toEqual(p);
});
