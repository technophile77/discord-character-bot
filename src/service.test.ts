import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { Store } from "./store";
import { CharacterService, DEFAULT_FIELDS } from "./service";
import type { ReplyRequest, ReplyResult } from "./llm";
import { achilles } from "./presets/achilles";

class FakeModel {
  calls: ReplyRequest[] = [];
  constructor(private replies: string[]) {}
  async reply(req: ReplyRequest): Promise<ReplyResult> {
    this.calls.push(req);
    return { ok: true, text: this.replies.shift() ?? "..." };
  }
}

const systemText = (r: ReplyRequest) => r.system.map((b) => b.text).join("\n\n");

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(path.join(tmpdir(), "cb-"));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

it("keeps the ledger between sessions and carries grudges forward", async () => {
  const ledger1 = "MOOD: 5\nKNOWS: nothing\nOWES: nothing\nGRUDGES: Dana called me a coward";
  const model1 = new FakeModel([`Coward? Say it again.\n\n${ledger1}`]);
  const s1 = new CharacterService(new Store(dir), model1);
  const c = await s1.createCharacter("1", "Achilles", { ...DEFAULT_FIELDS, who: "Achilles", voice: "A: b" }, "u");
  await s1.assign("1", "10", { characterId: c.id, trigger: "all" });
  const out = await s1.reply("1", "10", c, [{ authorName: "Dana", content: "You are a coward.", fromCharacter: false }]);
  expect(out).toMatchObject({ kind: "reply", body: "Coward? Say it again." });

  // A fresh process reading the same data dir: the insult is still warm.
  const model2 = new FakeModel(["Hm.\n\nMOOD: 4\nKNOWS: nothing\nOWES: nothing\nGRUDGES: Dana called me a coward"]);
  const s2 = new CharacterService(new Store(dir), model2);
  await s2.reply("1", "10", c, [{ authorName: "Dana", content: "Hello again.", fromCharacter: false }]);
  expect(systemText(model2.calls[0])).toContain("GRUDGES: Dana called me a coward");
  expect((await s2.ledger("1", "10"))!.replyCount).toBe(2);
});

it("keeps the last good ledger when the model forgets it", async () => {
  const model = new FakeModel(["One.\n\nMOOD: 2\nKNOWS: a\nOWES: b\nGRUDGES: c", "Two, no ledger."]);
  const s = new CharacterService(new Store(dir), model);
  const c = await s.createCharacter("1", "X", { ...DEFAULT_FIELDS, who: "x", voice: "y" }, "u");
  const line = [{ authorName: "A", content: "hi", fromCharacter: false }];
  await s.reply("1", "5", c, line);
  await s.reply("1", "5", c, line);
  expect((await s.ledger("1", "5"))!.block).toContain("GRUDGES: c");
});

it("asks a question on every third reply", async () => {
  const model = new FakeModel([]);
  const s = new CharacterService(new Store(dir), model);
  const c = await s.createCharacter("1", "X", { ...DEFAULT_FIELDS, who: "x", voice: "y" }, "u");
  const line = [{ authorName: "A", content: "hi", fromCharacter: false }];
  for (let n = 0; n < 3; n++) await s.reply("1", "5", c, line);
  const asks = model.calls.map((r) => systemText(r).includes("should end (before the ledger) with a pointed question"));
  expect(asks).toEqual([false, false, true]);
});

it("sends matching source passages with the chapter heading", async () => {
  const model = new FakeModel([]);
  const s = new CharacterService(new Store(dir), model);
  const c = await s.createCharacter("1", "Achilles", { ...DEFAULT_FIELDS, who: "x", voice: "y" }, "u");
  await s.addSource("1", c.id, "iliad.txt", "BOOK IX\n\nUlysses offered tripods and horses and gold.\n\nBOOK X\n\nNight raid.");
  const fresh = (await s.store.get("1")).characters[c.id];
  await s.reply("1", "5", fresh, [{ authorName: "A", content: "What did Ulysses offer you?", fromCharacter: false }]);
  expect(systemText(model.calls[0])).toContain("[BOOK IX, iliad.txt]");
});

it("a new character in a channel starts a fresh ledger", async () => {
  const model = new FakeModel(["a\n\nMOOD: 1\nKNOWS: k\nOWES: o\nGRUDGES: g"]);
  const s = new CharacterService(new Store(dir), model);
  const a = await s.createCharacter("1", "A", { ...DEFAULT_FIELDS, who: "x", voice: "y" }, "u");
  const b = await s.createCharacter("1", "B", { ...DEFAULT_FIELDS, who: "x", voice: "y" }, "u");
  await s.assign("1", "5", { characterId: a.id, trigger: "all" });
  await s.reply("1", "5", a, [{ authorName: "A", content: "hi", fromCharacter: false }]);
  await s.assign("1", "5", { characterId: b.id, trigger: "all" });
  expect(await s.ledger("1", "5")).toBeNull();
});

it("threads inherit the parent channel's character", async () => {
  const s = new CharacterService(new Store(dir), new FakeModel([]));
  const a = await s.createCharacter("1", "A", { ...DEFAULT_FIELDS, who: "x", voice: "y" }, "u");
  await s.assign("1", "parent", { characterId: a.id, trigger: "mention" });
  const found = await s.assignmentFor("1", "thread", "parent");
  expect(found?.character.id).toBe(a.id);
  expect(found?.assignedChannelId).toBe("parent");
});

it("installs the Achilles preset and verifies VOICE lines against the source", async () => {
  const s = new CharacterService(new Store(dir), new FakeModel([]));
  const good = "BOOK I\n\n" + achilles.quotations.join("\n");
  const r = await s.installPreset("1", "achilles", "u", async () => good);
  expect(r.missingQuotations).toEqual([]);
  expect((await s.store.get("1")).characters.achilles.sourceFiles).toEqual(["iliad-butler.txt"]);

  const r2 = await s.installPreset("1", "achilles", "u", async () => "BOOK I\n\nsomething else");
  expect(r2.missingQuotations).toHaveLength(4);
  expect(r2.character.id).toBe("achilles-2");
});

it("rejects unsafe ids on disk", async () => {
  const s = new CharacterService(new Store(dir), new FakeModel([]));
  await expect(s.store.get("../etc")).rejects.toThrow("Invalid guild id");
});
