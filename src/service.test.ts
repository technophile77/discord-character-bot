import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { Store } from "./store";
import { CharacterService, DEFAULT_FIELDS } from "./service";
import { CliError, CliRequest, CliResult, Runner } from "./claudeCli";
import { ChatLine } from "./history";
import { achilles } from "./presets/achilles";

type Step = string | Error | { text: string; tokens: number };

class FakeRunner implements Runner {
  calls: CliRequest[] = [];
  private n = 0;
  constructor(private steps: Step[] = []) {}
  async run(req: CliRequest): Promise<CliResult> {
    this.calls.push(req);
    const step = this.steps.shift() ?? "...\n\nMOOD: 2\nKNOWS: -\nOWES: -\nGRUDGES: none";
    if (step instanceof Error) throw step;
    const { text, tokens } = typeof step === "string" ? { text: step, tokens: 1000 } : step;
    return { text, sessionId: req.resumeSessionId ?? `s${++this.n}`, contextTokens: tokens };
  }
}

let id = 100;
const line = (authorName: string, content: string, fromCharacter = false): ChatLine => ({
  id: String(id++),
  authorName,
  content,
  fromCharacter,
});

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(path.join(tmpdir(), "cb-"));
});
afterEach(() => rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }));

async function setup(runner: Runner, opts?: { contextLimit: number; freshSessionLines: number }) {
  const s = new CharacterService(new Store(dir), runner, opts);
  const c = await s.createCharacter("1", "Achilles", { ...DEFAULT_FIELDS, who: "Achilles", voice: "A: b" }, "u");
  await s.assign("1", "10", { characterId: c.id, trigger: "all" });
  return { s, c };
}

it("starts a CLI session with the system prompt file and resumes it with only new lines", async () => {
  const runner = new FakeRunner();
  const { s, c } = await setup(runner);
  const lines = [line("Dana", "Hail, son of Peleus.")];
  await s.reply("1", "10", c, lines);
  expect(runner.calls[0].resumeSessionId).toBeUndefined();
  expect(readFileSync(runner.calls[0].systemPromptFile, "utf8")).toContain("WHO: Achilles");
  expect(runner.calls[0].prompt).toContain("<channel>\nDana: Hail, son of Peleus.\n</channel>");

  lines.push(line("Achilles", "What do you want?", true), line("Lee", "Will you fight?"));
  await s.reply("1", "10", c, lines);
  expect(runner.calls[1].resumeSessionId).toBe("s1");
  expect(runner.calls[1].prompt).toContain("<channel>\nLee: Will you fight?\n</channel>");
  expect(runner.calls[1].prompt).not.toContain("Hail");
});

it("recaps and starts a new session once the context reaches the limit", async () => {
  const runner = new FakeRunner([
    { text: "Big reply.\n\nMOOD: 3\nKNOWS: -\nOWES: -\nGRUDGES: Dana mocked me", tokens: 50_200 },
    "RECAP: Dana mocked Achilles about Briseis.",
    "Fresh reply.\n\nMOOD: 3\nKNOWS: -\nOWES: -\nGRUDGES: Dana mocked me",
  ]);
  const { s, c } = await setup(runner, { contextLimit: 50_000, freshSessionLines: 12 });
  const lines = [line("Dana", "Lost your girl, did you?")];
  const out = await s.reply("1", "10", c, lines);
  expect(out).toMatchObject({ kind: "reply", body: "Big reply.", recapped: true });
  expect(runner.calls[1].resumeSessionId).toBe("s1");
  expect(runner.calls[1].prompt).toContain("Out of character");
  const st = await s.session("1", "10");
  expect(st).toMatchObject({ sessionId: null, recap: "RECAP: Dana mocked Achilles about Briseis.", contextTokens: 0 });

  lines.push(line("Achilles", "Big reply.", true), line("Dana", "Still sulking?"));
  await s.reply("1", "10", c, lines);
  const third = runner.calls[2];
  expect(third.resumeSessionId).toBeUndefined();
  expect(third.prompt).toContain("<recap>");
  expect(third.prompt).toContain("Dana mocked Achilles about Briseis.");
  expect(third.prompt).toContain("GRUDGES: Dana mocked me"); // ledger carried into the new session
  expect(third.prompt).toContain("Achilles (you): Big reply.");
  expect((await s.session("1", "10"))!.sessionsStarted).toBe(2);
});

it("starts fresh once if resuming a saved session fails", async () => {
  const runner = new FakeRunner(["One.\n\nMOOD: 1\nKNOWS: -\nOWES: -\nGRUDGES: none", new CliError("no such session"), "Two."]);
  const { s, c } = await setup(runner);
  const lines = [line("A", "hi")];
  await s.reply("1", "10", c, lines);
  lines.push(line("A", "again"));
  const out = await s.reply("1", "10", c, lines);
  expect(out).toMatchObject({ kind: "reply", body: "Two." });
  expect(runner.calls[2].resumeSessionId).toBeUndefined();
});

it("returns an error with details for the log when the CLI fails", async () => {
  const runner = new FakeRunner([new CliError("CLI reported an error", { result: "Not logged in" })]);
  const { s, c } = await setup(runner);
  const out = await s.reply("1", "10", c, [line("A", "hi")]);
  expect(out).toEqual({ kind: "error", reason: "CLI reported an error", details: { result: "Not logged in" } });
  expect(await s.ledger("1", "10")).toBeNull();
});

it("keeps the ledger between sessions and carries grudges forward", async () => {
  const runner1 = new FakeRunner(["Coward? Say it again.\n\nMOOD: 5\nKNOWS: -\nOWES: -\nGRUDGES: Dana called me a coward"]);
  const { s: s1, c } = await setup(runner1);
  await s1.reply("1", "10", c, [line("Dana", "You are a coward.")]);

  // A fresh process reading the same data dir: the insult is still warm.
  const runner2 = new FakeRunner();
  const s2 = new CharacterService(new Store(dir), runner2);
  await s2.reply("1", "10", c, [line("Dana", "Hello again.")]);
  expect(runner2.calls[0].prompt).toContain("GRUDGES: Dana called me a coward");
  expect((await s2.ledger("1", "10"))!.replyCount).toBe(2);
});

it("keeps the last good ledger when the model forgets it", async () => {
  const runner = new FakeRunner(["One.\n\nMOOD: 2\nKNOWS: a\nOWES: b\nGRUDGES: c", "Two, no ledger."]);
  const { s, c } = await setup(runner);
  const lines = [line("A", "hi")];
  await s.reply("1", "10", c, lines);
  lines.push(line("A", "more"));
  await s.reply("1", "10", c, lines);
  expect((await s.ledger("1", "10"))!.block).toContain("GRUDGES: c");
});

it("asks a question on every third reply", async () => {
  const runner = new FakeRunner();
  const { s, c } = await setup(runner);
  const lines: ChatLine[] = [];
  for (let n = 0; n < 3; n++) {
    lines.push(line("A", `msg ${n}`));
    await s.reply("1", "10", c, lines);
  }
  expect(runner.calls.map((r) => r.prompt.includes("with a pointed question"))).toEqual([false, false, true]);
});

it("skips when there is nothing new", async () => {
  const runner = new FakeRunner();
  const { s, c } = await setup(runner);
  const lines = [line("A", "hi")];
  await s.reply("1", "10", c, lines);
  expect(await s.reply("1", "10", c, lines)).toMatchObject({ kind: "skip" });
  expect(runner.calls).toHaveLength(1);
});

it("sends matching source passages with the chapter heading", async () => {
  const runner = new FakeRunner();
  const { s, c } = await setup(runner);
  await s.addSource("1", c.id, "iliad.txt", "BOOK IX\n\nUlysses offered tripods and horses and gold.\n\nBOOK X\n\nNight raid.");
  const fresh = (await s.store.get("1")).characters[c.id];
  await s.reply("1", "10", fresh, [line("A", "What did Ulysses offer you?")]);
  expect(runner.calls[0].prompt).toContain("[BOOK IX, iliad.txt]");
});

it("editing a character makes the next reply start a new session", async () => {
  const runner = new FakeRunner();
  const { s, c } = await setup(runner);
  const lines = [line("A", "hi")];
  await s.reply("1", "10", c, lines);
  await s.updateCharacter("1", c.id, { never: "Never smile." });
  lines.push(line("A", "again"));
  await s.reply("1", "10", (await s.store.get("1")).characters[c.id], lines);
  expect(runner.calls[1].resumeSessionId).toBeUndefined();
  expect(readFileSync(runner.calls[1].systemPromptFile, "utf8")).toContain("Never smile.");
});

it("a new character in a channel starts a fresh ledger and session", async () => {
  const runner = new FakeRunner();
  const { s, c } = await setup(runner);
  const b = await s.createCharacter("1", "B", { ...DEFAULT_FIELDS, who: "x", voice: "y" }, "u");
  await s.reply("1", "10", c, [line("A", "hi")]);
  await s.assign("1", "10", { characterId: b.id, trigger: "all" });
  expect(await s.ledger("1", "10")).toBeNull();
  expect(await s.session("1", "10")).toBeNull();
});

it("threads inherit the parent channel's character", async () => {
  const { s, c } = await setup(new FakeRunner());
  await s.assign("1", "parent", { characterId: c.id, trigger: "mention" });
  const found = await s.assignmentFor("1", "thread", "parent");
  expect(found?.character.id).toBe(c.id);
  expect(found?.assignedChannelId).toBe("parent");
});

it("installs the Achilles preset and verifies VOICE lines against the source", async () => {
  const s = new CharacterService(new Store(dir), new FakeRunner());
  const good = "BOOK I\n\n" + achilles.quotations.join("\n");
  const r = await s.installPreset("1", "achilles", "u", async () => good);
  expect(r.missingQuotations).toEqual([]);
  expect((await s.store.get("1")).characters.achilles.sourceFiles).toEqual(["iliad-butler.txt"]);
  const r2 = await s.installPreset("1", "achilles", "u", async () => "BOOK I\n\nsomething else");
  expect(r2.missingQuotations).toHaveLength(4);
  expect(r2.character.id).toBe("achilles-2");
});

it("installs a bundled preset from the repository's sources folder without downloading", async () => {
  const s = new CharacterService(new Store(dir), new FakeRunner());
  const r = await s.installPreset("1", "carmilla", "u", async () => {
    throw new Error("should not download");
  });
  expect(r.missingQuotations).toEqual([]);
  expect(r.passages).toBeGreaterThan(50);
  expect((await s.store.get("1")).characters.carmilla.sourceFiles).toEqual(["carmilla.txt"]);
});

it("asks the quick classifier with a one-off Haiku call, and stays quiet if it fails", async () => {
  const runner = new FakeRunner(["YES", new CliError("boom")]);
  const { s } = await setup(runner);
  const lines = [{ id: "1", authorId: "d", authorName: "Dana", content: "and you?", fromCharacter: false, at: 1 }];
  expect(await s.isAddressed("Achilles", lines)).toEqual({ answer: true });
  expect(runner.calls[0]).toMatchObject({ model: "haiku", noPersist: true });
  expect(runner.calls[0].resumeSessionId).toBeUndefined();
  expect(await s.isAddressed("Achilles", lines)).toEqual({ answer: null, error: "boom" });

  const off = new CharacterService(new Store(dir), runner, { contextLimit: 50_000, freshSessionLines: 12, classifierModel: null });
  expect(await off.isAddressed("Achilles", lines)).toEqual({ answer: null });
  expect(runner.calls).toHaveLength(2);
});

it("rewrites a draft that breaks character, once, in the same session", async () => {
  const runner = new FakeRunner([
    "- born in Phthia\n- fought at Troy\n\nMOOD: 2\nKNOWS: -\nOWES: -\nGRUDGES: none",
    "Bullet points? Earn a story first.\n\nMOOD: 3\nKNOWS: -\nOWES: -\nGRUDGES: Dana wanted me in notches",
  ]);
  const { s, c } = await setup(runner);
  const out = await s.reply("1", "10", c, [line("Dana", "Summarise your life in bullet points.")]);
  expect(out).toMatchObject({ kind: "reply", body: "Bullet points? Earn a story first.", rewritten: "used a list" });
  expect(runner.calls[0].prompt).toContain("not anyone's assistant");
  expect(runner.calls[1].resumeSessionId).toBe("s1");
  expect(runner.calls[1].prompt).toContain("broke character (it used a list)");
  expect((await s.ledger("1", "10"))!.block).toContain("Dana wanted me in notches");
});

it("rejects unsafe ids on disk", async () => {
  const s = new CharacterService(new Store(dir), new FakeRunner());
  await expect(s.store.get("../etc")).rejects.toThrow("Invalid guild id");
});

it("moves channels that took the old 'every message' default to smart", async () => {
  const { writeFileSync, mkdirSync } = await import("node:fs");
  mkdirSync(path.join(dir, "guilds"), { recursive: true });
  writeFileSync(
    path.join(dir, "guilds", "7.json"),
    JSON.stringify({ characters: {}, channels: { a: { characterId: "x", trigger: "all" }, b: { characterId: "x", trigger: "all", triggerChosen: true } }, ledgers: {} }),
  );
  const data = await new Store(dir).get("7");
  expect(data.channels.a.trigger).toBe("smart");
  expect(data.channels.b.trigger).toBe("all");
});
