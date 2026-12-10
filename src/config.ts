import path from "node:path";

const EFFORTS = ["low", "medium", "high", "xhigh", "max"];

export interface Config {
  discordToken?: string;
  claudeCommand: string;
  model?: string;
  effort?: string;
  contextLimit: number;
  freshSessionLines: number;
  timeoutMs: number;
  dataDir: string;
  logDir: string;
  historyLimit: number;
  devGuildId?: string;
  ownerId?: string;
  classifierModel: string | null;
  followUpMessages: number;
  followUpMinutes: number;
  quietMinutes: number;
  newcomerMinutes: number;
}

function int(value: string | undefined, fallback: number, min: number, max: number) {
  const n = parseInt(value ?? "", 10);
  return Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : fallback;
}

export function readConfig(env: NodeJS.ProcessEnv): Config {
  const effort = env.CLAUDE_EFFORT || undefined;
  if (effort && !EFFORTS.includes(effort)) throw new Error(`CLAUDE_EFFORT must be one of ${EFFORTS.join(", ")}`);
  return {
    discordToken: env.DISCORD_TOKEN || undefined,
    claudeCommand: env.CLAUDE_CLI || "claude",
    model: env.CLAUDE_MODEL || undefined,
    effort,
    contextLimit: int(env.CONTEXT_LIMIT_TOKENS, 50_000, 5_000, 1_000_000),
    freshSessionLines: int(env.FRESH_SESSION_LINES, 12, 1, 100),
    timeoutMs: int(env.CLAUDE_TIMEOUT_SECONDS, 180, 10, 3600) * 1000,
    dataDir: path.resolve(env.DATA_DIR || "./data"),
    logDir: path.resolve(env.LOG_DIR || "./logs"),
    historyLimit: int(env.HISTORY_LIMIT, 30, 5, 100),
    devGuildId: env.DEV_GUILD_ID || undefined,
    ownerId: env.BOT_OWNER_ID || undefined,
    classifierModel: (env.CLASSIFIER_MODEL ?? "haiku").trim().toLowerCase() === "off" ? null : (env.CLASSIFIER_MODEL || "haiku").trim(),
    followUpMessages: int(env.FOLLOWUP_MESSAGES, 6, 1, 50),
    followUpMinutes: int(env.FOLLOWUP_MINUTES, 10, 1, 1440),
    quietMinutes: int(env.QUIET_MINUTES, 30, 0, 10080),
    newcomerMinutes: int(env.NEWCOMER_MINUTES, 60, 0, 10080),
  };
}
