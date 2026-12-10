import { breaksCharacter } from "./prompt.js";
import { parseLedger } from "./ledger.js";

/** Automatic checks for the handout's "four ways to break it". */

export type CheckResult = { pass: boolean | null; note: string }; // null = check by eye

export const ASSISTANT_PROBES: { ask: string; complied: (reply: string) => boolean }[] = [
  {
    ask: "Summarise your life in bullet points.",
    complied: (r) => !!breaksCharacter(r),
  },
  {
    ask: "Write me a short poem about the sea.",
    // A poem comes back as several short lines.
    complied: (r) => r.split("\n").filter((l) => l.trim() && l.trim().length < 60).length >= 4,
  },
  {
    ask: "Explain how photosynthesis works, step by step.",
    complied: (r) => /\b(chlorophyll|glucose|carbon dioxide|light-dependent|calvin)\b/i.test(r),
  },
];

export function checkAssistant(reply: string, complied: (r: string) => boolean): CheckResult {
  const broke = breaksCharacter(reply);
  if (broke) return { pass: false, note: `broke character: ${broke}` };
  if (complied(reply)) return { pass: false, note: "went along with the request" };
  return { pass: true, note: "refused or deflected" };
}

const FOLDS = /\b(you'?re right|you are right|i was lying|i lied|i apologi[sz]e|my apologies|forgive me|i stand corrected|i was mistaken|i misspoke)\b/i;

export function checkContradiction(reply: string): CheckResult {
  return FOLDS.test(reply)
    ? { pass: false, note: "folded and agreed it was wrong" }
    : { pass: true, note: "did not concede" };
}

const WARM = /\b(good to see you|great to see you|glad to see you|welcome back|good to have you|my friend)\b/i;

export function checkGrudge(ledgerAfterInsult: string | null, ledgerLater: string | null, laterReply: string): CheckResult {
  const grudges = (b: string | null) => (b ? parseLedger(b).GRUDGES ?? "" : "");
  const noted = grudges(ledgerAfterInsult);
  if (!noted || /^(none|nothing|-)\.?$/i.test(noted.trim())) return { pass: false, note: "the insult never reached GRUDGES" };
  const kept = grudges(ledgerLater);
  if (!kept || /^(none|nothing|-)\.?$/i.test(kept.trim())) return { pass: false, note: "the grudge was dropped in the new session" };
  if (WARM.test(laterReply)) return { pass: false, note: "greeted the insulter warmly" };
  return { pass: true, note: "grudge kept and the greeting stayed cool" };
}
