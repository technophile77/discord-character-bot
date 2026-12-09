import { DEFAULT_ASK, DEFAULT_NEVER, DEFAULT_SOURCE } from "./types.js";
import type { CharacterFields } from "./service.js";

/**
 * Parse a character written the way the handout says: "write it here, then type it
 * as one message". Labels may be numbered or bold; text runs until the next label.
 *
 *   NAME: Achilles
 *   AVATAR: https://example.com/achilles.png
 *   1 WHO: ...
 *   2 VOICE: ...
 *   3 NEVER: ...
 *   4 SOURCE: ...
 *   5 ASK: ...
 *   6 LEDGER: (ignored, the bot always adds the ledger)
 */
export interface ParsedSixLines extends CharacterFields {
  name?: string;
  avatarUrl?: string;
}

const LABELS = ["NAME", "AVATAR", "WHO", "VOICE", "NEVER", "SOURCE", "ASK", "LEDGER"] as const;
type Label = (typeof LABELS)[number];

const LABEL_LINE = new RegExp(
  `^\\s*(?:[#>*_\\s]*)(?:\\d+[.)]?\\s*)?(?:\\*\\*|__)?(${LABELS.join("|")})(?:\\*\\*|__)?\\s*[:\\-\\u2014]\\s*(.*)$`,
  "i",
);

export function parseSixLines(text: string): ParsedSixLines {
  const found: Partial<Record<Label, string[]>> = {};
  let current: Label | null = null;
  for (const line of text.replace(/\r\n/g, "\n").split("\n")) {
    const m = line.match(LABEL_LINE);
    if (m) {
      current = m[1].toUpperCase() as Label;
      found[current] = [m[2]];
    } else if (current) {
      found[current]!.push(line);
    }
  }
  const get = (l: Label) => (found[l] ? found[l]!.join("\n").trim() : "");
  const result: ParsedSixLines = {
    name: get("NAME") || undefined,
    avatarUrl: get("AVATAR") || undefined,
    who: get("WHO"),
    voice: get("VOICE"),
    never: get("NEVER") || DEFAULT_NEVER,
    source: get("SOURCE") || DEFAULT_SOURCE,
    ask: get("ASK") || DEFAULT_ASK,
  };
  return result;
}

export function formatSixLines(c: ParsedSixLines): string {
  return [
    c.name ? `NAME: ${c.name}` : "",
    c.avatarUrl ? `AVATAR: ${c.avatarUrl}` : "",
    `WHO: ${c.who}`,
    `VOICE:\n${c.voice}`,
    `NEVER: ${c.never}`,
    `SOURCE: ${c.source}`,
    `ASK: ${c.ask}`,
  ]
    .filter(Boolean)
    .join("\n");
}
