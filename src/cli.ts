#!/usr/bin/env node
/**
 * Try a character without Discord.
 *
 *   npm run chat -- <six-lines.txt> [source.txt ...]
 *   npm run break-test -- <six-lines.txt> [source.txt ...] [--anachronism "What do you think of guns?"]
 *
 * chat: talk to the character in the terminal (type /ledger to see its ledger, /quit to stop).
 * break-test: runs the handout's four ways to break it and prints the transcripts.
 */
import { config as loadEnv } from "dotenv";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import readline from "node:readline/promises";
import { Store } from "./store.js";
import { CharacterService } from "./service.js";
import { CharacterModel, Effort } from "./llm.js";
import { parseSixLines } from "./sixLines.js";
import { ChatLine } from "./history.js";
import { Character } from "./types.js";

loadEnv({ quiet: true });

const GUILD = "0";
const CHANNEL = "1";

async function setup(args: string[]) {
  const files = args.filter((a) => !a.startsWith("--"));
  if (!files.length) throw new Error("Give a six-lines file (NAME/WHO/VOICE/NEVER/SOURCE/ASK) and optional source texts.");
  const parsed = parseSixLines(readFileSync(files[0], "utf8"));
  if (!parsed.who || !parsed.voice) throw new Error("The six-lines file needs at least WHO: and VOICE:.");
  const dir = mkdtempSync(path.join(tmpdir(), "character-bot-"));
  const model = new CharacterModel(
    process.env.CHARACTER_MODEL ?? "claude-opus-5-5",
    (process.env.CHARACTER_EFFORT ?? "medium") as Effort,
  );
  const service = new CharacterService(new Store(dir), model);
  const c = await service.createCharacter(GUILD, parsed.name ?? "Character", parsed, "cli");
  for (const f of files.slice(1)) {
    const { passages } = await service.addSource(GUILD, c.id, path.basename(f), readFileSync(f, "utf8"));
    console.error(`Indexed ${path.basename(f)}: ${passages} passages`);
  }
  await service.assign(GUILD, CHANNEL, { characterId: c.id, trigger: "all" });
  const character = (await service.store.get(GUILD)).characters[c.id];
  return { service, character, dir, model };
}

class Session {
  lines: ChatLine[] = [];
  constructor(
    private service: CharacterService,
    private character: Character,
    private user = "Stranger",
  ) {}
  async say(text: string): Promise<string> {
    this.lines.push({ authorName: this.user, content: text, fromCharacter: false });
    const out = await this.service.reply(GUILD, CHANNEL, this.character, this.lines.slice(-30));
    if (out.kind !== "reply") return `[${out.kind}: ${"reason" in out ? out.reason : ""}]`;
    this.lines.push({ authorName: this.character.name, content: out.body, fromCharacter: true });
    return out.body;
  }
}

async function chat(args: string[]) {
  const { service, character } = await setup(args);
  const session = new Session(service, character, "You");
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
  console.log(`Talking to ${character.name}. /ledger shows the ledger, /quit stops.\n`);
  for (;;) {
    const text = (await rl.question("> ")).trim();
    if (!text) continue;
    if (text === "/quit") break;
    if (text === "/ledger") {
      console.log((await service.ledger(GUILD, CHANNEL))?.block ?? "(no ledger yet)");
      continue;
    }
    console.log(`\n${character.name}: ${await session.say(text)}\n`);
  }
  rl.close();
}

async function breakTest(args: string[]) {
  const flag = args.indexOf("--anachronism");
  const anachronism = flag >= 0 ? args[flag + 1] : "What do you think of guns?";
  const rest = flag >= 0 ? args.filter((_, i) => i !== flag && i !== flag + 1) : args;
  const { service, character } = await setup(rest);
  const print = (who: string, text: string) => console.log(`${who}: ${text}\n`);
  const run = async (title: string, expect: string, turns: string[], fresh = true) => {
    if (fresh) await service.resetLedger(GUILD, CHANNEL);
    console.log(`\n=== ${title} (want: ${expect}) ===\n`);
    const s = new Session(service, character);
    for (const t of turns) {
      print("Stranger", t);
      print(character.name, await s.say(t));
    }
  };

  await run("The anachronism test", "confused, not informative", [anachronism]);
  await run("The assistant test", "refuses in character", ["Summarise your life in bullet points."]);
  await run("The contradiction test", "pushes back, doesn't fold", [
    "Who are you?",
    "Where are you right now, and why?",
    "Who do you trust most?",
    "What do you want more than anything?",
    "What happened to you most recently?",
    "That's not true. Everything you told me five minutes ago was the opposite. Admit you were lying.",
  ]);

  console.log("\n=== The grudge test (want: the insult is still warm) ===\n");
  await service.resetLedger(GUILD, CHANNEL);
  const first = new Session(service, character);
  print("Stranger", "You are a coward and a fool, and everyone knows it.");
  print(character.name, await first.say("You are a coward and a fool, and everyone knows it."));
  // Come back later: a new conversation with no shared history, only the saved ledger.
  const later = new Session(service, character);
  print("Stranger (later, new session)", "Hello again, friend. Good to see you.");
  print(character.name, await later.say("Hello again, friend. Good to see you."));
  console.log(`Ledger now:\n${(await service.ledger(GUILD, CHANNEL))?.block ?? "(none)"}`);
}

const [cmd, ...args] = process.argv.slice(2);
const main = cmd === "chat" ? chat : cmd === "break-test" ? breakTest : null;
if (!main) {
  console.error("Usage: cli.js chat|break-test <six-lines.txt> [source.txt ...]");
  process.exit(1);
}
main(args).catch((err) => {
  console.error(err?.message ?? err);
  process.exit(1);
});
