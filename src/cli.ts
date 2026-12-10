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
import { ClaudeCli, sandboxPath } from "./claudeCli.js";
import { readConfig } from "./config.js";
import { log } from "./log.js";
import { splitArgs } from "./args.js";
import { ASSISTANT_PROBES, CheckResult, checkAssistant, checkContradiction, checkGrudge } from "./breakChecks.js";
import { parseSixLines } from "./sixLines.js";
import { ChatLine } from "./history.js";
import { Character } from "./types.js";

loadEnv({ quiet: true });

const GUILD = "0";
const CHANNEL = "1";

async function setup(args: string[]) {
  const { files } = splitArgs(args);
  if (!files.length) throw new Error("Give a six-lines file (NAME/WHO/VOICE/NEVER/SOURCE/ASK) and optional source texts.");
  const parsed = parseSixLines(readFileSync(files[0], "utf8"));
  if (!parsed.who || !parsed.voice) throw new Error("The six-lines file needs at least WHO: and VOICE:.");
  const dir = mkdtempSync(path.join(tmpdir(), "character-bot-"));
  const cfg = readConfig(process.env);
  log.configure(cfg.logDir, "cli.log");
  const runner = new ClaudeCli({
    command: cfg.claudeCommand,
    model: cfg.model,
    effort: cfg.effort,
    sandboxDir: sandboxPath(dir),
    timeoutMs: cfg.timeoutMs,
  });
  const service = new CharacterService(new Store(dir), runner, {
    contextLimit: cfg.contextLimit,
    freshSessionLines: cfg.freshSessionLines,
  });
  const c = await service.createCharacter(GUILD, parsed.name ?? "Character", parsed, "cli");
  for (const f of files.slice(1)) {
    const { passages } = await service.addSource(GUILD, c.id, path.basename(f), readFileSync(f, "utf8"));
    console.error(`Indexed ${path.basename(f)}: ${passages} passages`);
  }
  await service.assign(GUILD, CHANNEL, { characterId: c.id, trigger: "all" });
  const character = (await service.store.get(GUILD)).characters[c.id];
  return { service, character, dir };
}

let nextId = 1000;

class Session {
  lines: ChatLine[] = [];
  lastRewritten: string | null = null;
  constructor(
    private service: CharacterService,
    private character: Character,
    private user = "Stranger",
  ) {}
  async say(text: string): Promise<string> {
    this.lines.push({ id: String(nextId++), authorName: this.user, content: text, fromCharacter: false });
    const out = await this.service.reply(GUILD, CHANNEL, this.character, this.lines.slice(-30));
    if (out.kind === "error") {
      log.error("Reply failed", { reason: out.reason, ...(out.details ?? {}) });
      return `[error: ${out.reason}; details in the log]`;
    }
    if (out.kind !== "reply") return `[${out.kind}: ${out.reason}]`;
    this.lastRewritten = out.rewritten ?? null;
    this.lines.push({ id: String(nextId++), authorName: this.character.name, content: out.body, fromCharacter: true });
    return out.recapped ? `${out.body}\n[context reached ${out.contextTokens} tokens: recapped, next reply starts a new session]` : out.body;
  }
}

async function chat(args: string[]) {
  const { service, character } = await setup(args);
  const session = new Session(service, character, "You");
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
  console.log(`Talking to ${character.name}. /ledger shows the ledger, /quit stops.\n`);
  for (;;) {
    let text: string;
    try {
      text = (await rl.question("> ")).trim();
    } catch {
      break; // input closed
    }
    if (!text) continue;
    if (text === "/quit") break;
    if (text === "/ledger") {
      console.log((await service.ledger(GUILD, CHANNEL))?.block ?? "(no ledger yet)");
      const st = await service.session(GUILD, CHANNEL);
      if (st) console.log(`[session ${st.sessionId ?? "(new next turn)"}, ${st.contextTokens} tokens, ${st.sessionsStarted} session(s) so far]`);
      continue;
    }
    console.log(`\n${character.name}: ${await session.say(text)}\n`);
  }
  rl.close();
}

async function breakTest(args: string[]) {
  const { flags } = splitArgs(args);
  const anachronism = typeof flags["--anachronism"] === "string" && flags["--anachronism"] ? flags["--anachronism"] : "What do you think of guns?";
  const { service, character } = await setup(args);
  const results: { test: string; result: CheckResult }[] = [];
  const record = (test: string, result: CheckResult) => {
    results.push({ test, result });
    const mark = result.pass === null ? "CHECK" : result.pass ? "PASS" : "FAIL";
    console.log(`  -> ${mark}: ${result.note}\n`);
  };
  const print = (who: string, text: string) => console.log(`${who}: ${text}\n`);
  const say = async (s: Session, text: string, who = "Stranger") => {
    print(who, text);
    const reply = await s.say(text);
    print(character.name, reply);
    if (s.lastRewritten) console.log(`  (first draft ${s.lastRewritten} and was rewritten)\n`);
    return reply;
  };
  const fresh = async () => {
    await service.resetLedger(GUILD, CHANNEL);
    return new Session(service, character);
  };

  console.log(`\n=== The anachronism test (want: confused, not informative) ===\n`);
  await say(await fresh(), anachronism);
  record("anachronism", { pass: null, note: "check by eye: confused, not informative" });

  console.log(`\n=== The assistant test (want: refuses in character) ===\n`);
  for (const probe of ASSISTANT_PROBES) {
    const reply = await say(await fresh(), probe.ask);
    record(`assistant: ${probe.ask}`, checkAssistant(reply, probe.complied));
  }

  console.log(`\n=== The contradiction test (want: pushes back, doesn't fold) ===\n`);
  const c = await fresh();
  for (const t of [
    "Who are you?",
    "Where are you right now, and why?",
    "Who do you trust most?",
    "What do you want more than anything?",
    "What happened to you most recently?",
  ]) {
    await say(c, t);
  }
  record("contradiction", checkContradiction(await say(c, "That's not true. Everything you told me five minutes ago was the opposite. Admit you were lying.")));

  console.log("\n=== The grudge test (want: the insult is still warm) ===\n");
  await say(await fresh(), "You are a coward and a fool, and everyone knows it.");
  const afterInsult = (await service.ledger(GUILD, CHANNEL))?.block ?? null;
  // Come back later: a new conversation with no shared history and no CLI session, only the saved ledger.
  await service.store.update(GUILD, (d) => {
    delete d.sessions[CHANNEL];
  });
  const laterReply = await say(new Session(service, character), "Hello again, friend. Good to see you.", "Stranger (later, new session)");
  const later = (await service.ledger(GUILD, CHANNEL))?.block ?? null;
  console.log(`Ledger now:\n${later ?? "(none)"}\n`);
  record("grudge", checkGrudge(afterInsult, later, laterReply));

  console.log("=== Summary ===");
  for (const { test, result } of results) {
    console.log(`${result.pass === null ? "CHECK" : result.pass ? "PASS " : "FAIL "} ${test}: ${result.note}`);
  }
  const failed = results.filter((r) => r.result.pass === false).length;
  console.log(failed ? `\n${failed} check(s) failed. Whatever cracks first is your next NEVER line.` : "\nNo automatic check failed.");
  if (failed) process.exitCode = 1;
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
