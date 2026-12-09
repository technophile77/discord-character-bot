#!/usr/bin/env node
import { config as loadEnv } from "dotenv";
import { Store } from "./store.js";
import { CharacterService } from "./service.js";
import { ClaudeCli, sandboxPath } from "./claudeCli.js";
import { CharacterBot } from "./bot.js";
import { log } from "./log.js";
import { readConfig } from "./config.js";
import { Approvals } from "./approvals.js";

loadEnv({ quiet: true });

let cfg;
try {
  cfg = readConfig(process.env);
} catch (err: any) {
  console.error(err.message);
  process.exit(1);
}
if (!cfg.discordToken) {
  console.error("Set DISCORD_TOKEN in .env (see .env.example).");
  process.exit(1);
}

log.configure(cfg.logDir);
const store = new Store(cfg.dataDir);
const runner = new ClaudeCli({
  command: cfg.claudeCommand,
  model: cfg.model,
  effort: cfg.effort,
  sandboxDir: sandboxPath(cfg.dataDir),
  timeoutMs: cfg.timeoutMs,
});
const service = new CharacterService(store, runner, {
  contextLimit: cfg.contextLimit,
  freshSessionLines: cfg.freshSessionLines,
  classifierModel: cfg.classifierModel,
});
const bot = new CharacterBot(service, {
  token: cfg.discordToken,
  historyLimit: cfg.historyLimit,
  devGuildId: cfg.devGuildId,
  ownerId: cfg.ownerId,
  followUp: { window: cfg.followUpMessages, maxAgeMs: cfg.followUpMinutes * 60_000 },
}, Approvals.inDataDir(cfg.dataDir));

log.info("Starting", { dataDir: cfg.dataDir, logDir: cfg.logDir, contextLimit: cfg.contextLimit, model: cfg.model ?? "(CLI default)" });

const shutdown = () => {
  bot.client.destroy().finally(() => process.exit(0));
};
process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);
process.on("unhandledRejection", (err: any) => log.error("Unhandled rejection", { error: String(err?.stack ?? err) }));

bot.start().catch((err) => {
  log.error("Failed to start", { error: String(err?.message ?? err) });
  process.exit(1);
});

