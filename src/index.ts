#!/usr/bin/env node
import { config as loadEnv } from "dotenv";
import { Store } from "./store.js";
import { CharacterService } from "./service.js";
import { ClaudeCli, sandboxPath } from "./claudeCli.js";
import { CharacterBot } from "./bot.js";
import { log } from "./log.js";
import { readConfig } from "./config.js";
import { Approvals } from "./approvals.js";
import { AlreadyRunningError, botLocks } from "./instanceLock.js";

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

// Only one copy may run: two would double-reply and overwrite each other's ledgers.
const locks = botLocks(cfg.dataDir, cfg.discordToken);
const releaseLocks = () => locks.forEach((l) => l.release());
try {
  for (const lock of locks) {
    lock.acquire();
    lock.onLost = () => {
      log.error("Another copy of the bot took over the lock; stopping this one");
      process.exit(1);
    };
  }
} catch (err: any) {
  releaseLocks();
  if (err instanceof AlreadyRunningError) {
    log.error(err.message);
    process.exit(1);
  }
  throw err;
}
process.on("exit", releaseLocks);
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
  followUp: {
    window: cfg.followUpMessages,
    maxAgeMs: cfg.followUpMinutes * 60_000,
    quietMs: cfg.quietMinutes * 60_000,
    newcomerMs: cfg.newcomerMinutes * 60_000,
    busyMs: 2 * 60_000,
  },
}, Approvals.inDataDir(cfg.dataDir));

log.info("Starting", { dataDir: cfg.dataDir, logDir: cfg.logDir, contextLimit: cfg.contextLimit, model: cfg.model ?? "(CLI default)" });

const shutdown = () => {
  bot.client.destroy().finally(() => {
    releaseLocks();
    process.exit(0);
  });
};
process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);
process.on("SIGHUP", shutdown); // Windows: console window closed
process.on("SIGBREAK", shutdown); // Windows: Ctrl+Break
process.on("unhandledRejection", (err: any) => log.error("Unhandled rejection", { error: String(err?.stack ?? err) }));

bot.start().catch((err) => {
  log.error("Failed to start", { error: String(err?.message ?? err) });
  process.exit(1);
});

