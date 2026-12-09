/**
 * The ledger block from the handout. The character ends every reply with it;
 * the bot strips it from the posted message and keeps it as the channel's save file.
 */

export const LEDGER_FIELDS = ["MOOD", "KNOWS", "OWES", "GRUDGES"] as const;

export const EMPTY_LEDGER = [
  "MOOD: 2",
  "KNOWS: nothing yet",
  "OWES: nothing",
  "GRUDGES: none",
].join("\n");

export interface SplitReply {
  body: string;
  ledger: string | null;
}

/**
 * Split a model reply into the in-character text and the trailing ledger block.
 * The ledger starts at the last line that begins with "MOOD:" (optionally
 * wrapped in a code fence or bold markers) and must contain GRUDGES.
 */
export function splitReply(reply: string): SplitReply {
  const lines = reply.replace(/\r\n/g, "\n").split("\n");
  let start = -1;
  for (let i = lines.length - 1; i >= 0; i--) {
    if (/^\W{0,4}MOOD\W{0,4}:/i.test(lines[i].trim())) {
      start = i;
      break;
    }
  }
  if (start < 0) return { body: reply.trim(), ledger: null };
  // Include an opening fence or a "LEDGER" label directly above.
  let cut = start;
  while (cut > 0 && /^(```\w*|\W{0,4}LEDGER\W{0,4}:?\W{0,4}|---+)$/i.test(lines[cut - 1].trim())) cut--;
  const ledgerLines = lines
    .slice(start)
    .map((l) => l.replace(/\*\*/g, "").trim())
    .filter((l) => l && !/^```/.test(l) && !/^---+$/.test(l));
  const ledger = ledgerLines.join("\n");
  if (!/^GRUDGES\s*:/im.test(ledger)) return { body: reply.trim(), ledger: null };
  const body = lines.slice(0, cut).join("\n").trim();
  return { body, ledger };
}

export function parseLedger(block: string): Record<string, string> {
  const out: Record<string, string> = {};
  let current: string | null = null;
  for (const line of block.split("\n")) {
    const m = line.match(/^\s*(MOOD|KNOWS|OWES|GRUDGES)\s*:\s*(.*)$/i);
    if (m) {
      current = m[1].toUpperCase();
      out[current] = m[2].trim();
    } else if (current && line.trim()) {
      out[current] += `\n${line.trim()}`;
    }
  }
  return out;
}

export function moodOf(block: string): number | null {
  const n = parseInt(parseLedger(block).MOOD ?? "", 10);
  return Number.isFinite(n) && n >= 1 && n <= 5 ? n : null;
}
