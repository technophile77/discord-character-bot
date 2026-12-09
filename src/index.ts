#!/usr/bin/env node
import { config as loadEnv } from "dotenv";
import path from "node:path";
import { Store } from "./store.js";
import { CharacterService } from "./service.js";
import { CharacterModel, Effort } from "./llm.js";
import { CharacterBot } from "./bot.js";

loadEnv({ quiet: true });

const token = process.env.DISCORD_TOKEN;
if (!token) {
  console.error("Set DISCORD_TOKEN (see .env.example).");
  process.exit(1);
}

const EFFORTS: Effort[] = ["low", "medium", "high", "xhigh", "max"];
const effort = (process.env.CHARACTER_EFFORT ?? "medium") as Effort;
if (!EFFORTS.includes(effort)) {
  console.error(`CHARACTER_EFFORT must be one of ${EFFORTS.join(", ")}`);
  process.exit(1);
}

const store = new Store(path.resolve(process.env.DATA_DIR ?? "./data"));
const model = new CharacterModel(process.env.CHARACTER_MODEL ?? "claude-opus-5-5", effort);
const service = new CharacterService(store, model);
const bot = new CharacterBot(service, {
  token,
  historyLimit: Math.min(100, Math.max(5, parseInt(process.env.HISTORY_LIMIT ?? "30", 10) || 30)),
  devGuildId: process.env.DEV_GUILD_ID || undefined,
});

const shutdown = () => {
  bot.client.destroy().finally(() => process.exit(0));
};
process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);

bot.start().catch((err) => {
  console.error("Failed to start:", err?.message ?? err);
  process.exit(1);
});
