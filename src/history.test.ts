import { unseenLines, recentTranscript, splitForDiscord, isOutOfCharacter, isNewer, ChatLine } from "./history";
import { mentionsName, safeWebhookName } from "./bot";

const L = (id: string, authorName: string, content: string, fromCharacter = false): ChatLine => ({ id, authorName, content, fromCharacter });
const lines = [
  L("1", "Dana", "hello"),
  L("2", "Mannie", "Hello.", true),
  L("3", "Lee", "(( brb ))"),
  L("4", "Lee", "hi too"),
  L("5", "Dana", "what of guns?"),
];

it("finds the people's lines the character has not seen", () => {
  expect(unseenLines(lines, "2", 10).map((l) => l.id)).toEqual(["4", "5"]);
  expect(unseenLines(lines, null, 2).map((l) => l.id)).toEqual(["4", "5"]);
  // Marker scrolled out of the window: fall back to comparing ids.
  expect(unseenLines(lines.slice(3), "3", 10).map((l) => l.id)).toEqual(["4", "5"]);
  expect(unseenLines(lines, "5", 10)).toEqual([]);
});

it("builds a transcript for a new session, marking the character's own lines", () => {
  expect(recentTranscript(lines, 3)).toEqual(["Mannie (you): Hello.", "Lee: hi too", "Dana: what of guns?"]);
  expect(isNewer("1180000000000000001", "1180000000000000000")).toBe(true);
});

it("detects out-of-character messages", () => {
  expect(isOutOfCharacter("// ooc")).toBe(true);
  expect(isOutOfCharacter("in character")).toBe(false);
});

it("splits long replies under Discord's limit", () => {
  const parts = splitForDiscord("word ".repeat(1000), 2000);
  expect(parts.length).toBeGreaterThan(1);
  expect(parts.every((p) => p.length <= 2000)).toBe(true);
});

it("matches a character's name or first name", () => {
  expect(mentionsName("hey mannie, you there?", "Mannie O'Kelly")).toBe(true);
  expect(mentionsName("Achilles!", "Achilles")).toBe(true);
  expect(mentionsName("the manniest", "Mannie")).toBe(false);
  expect(safeWebhookName("Discord Dan")).toBe("Disc0rd Dan");
});
