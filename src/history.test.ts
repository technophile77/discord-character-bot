import { toMessages, splitForDiscord, isOutOfCharacter } from "./history";
import { mentionsName, safeWebhookName } from "./bot";

it("maps channel lines to alternating turns that start and end with a person", () => {
  const msgs = toMessages([
    { authorName: "Mannie", content: "earlier reply", fromCharacter: true },
    { authorName: "Dana", content: "hello", fromCharacter: false },
    { authorName: "Lee", content: "(( brb ))", fromCharacter: false },
    { authorName: "Lee", content: "hi too", fromCharacter: false },
    { authorName: "Mannie", content: "Hello.", fromCharacter: true },
    { authorName: "Dana", content: "what of guns?", fromCharacter: false },
  ]);
  expect(msgs).toEqual([
    { role: "user", content: "Dana: hello\nLee: hi too" },
    { role: "assistant", content: "Hello." },
    { role: "user", content: "Dana: what of guns?" },
  ]);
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
