/**
 * A character, built from the six-line template:
 * WHO, VOICE, NEVER, SOURCE, ASK, LEDGER.
 * LEDGER is not configurable: the bot always appends the same ledger rules.
 */
export interface Character {
  id: string; // slug, unique per guild
  name: string; // display name used on the webhook
  avatarUrl?: string;
  who: string; // name, role, exact moment in the story, three voice adjectives
  voice: string; // two sample exchanges, real lines from the source where possible
  never: string; // hard limits
  source: string; // how to use the source text (work, translation, chapter naming)
  ask: string; // question cadence
  sourceFiles: string[]; // file names stored under the character's source folder
  createdBy: string;
  updatedAt: string;
}

/**
 * all: every message. mention: only when named, @mentioned or replied to.
 * smart: like mention, plus follow-ups to the character's own recent conversation.
 */
export type TriggerMode = "all" | "mention" | "smart";

export interface ChannelAssignment {
  characterId: string;
  trigger: TriggerMode;
  /** The admin picked the trigger explicitly (rather than taking the default). */
  triggerChosen?: boolean;
}

/** The ledger is the save file between sessions, kept per channel. */
export interface LedgerState {
  characterId: string;
  block: string; // the MOOD/KNOWS/OWES/GRUDGES block exactly as last written
  replyCount: number; // drives the "one reply in three ends with a question" rule
  updatedAt: string;
}

/**
 * The Claude CLI session that holds a channel's conversation. When it grows past
 * the context limit it is recapped and a new session starts from the recap.
 */
export interface SessionState {
  characterId: string;
  sessionId: string | null;
  contextTokens: number;
  recap: string | null;
  lastMessageId: string | null; // newest channel message already sent to the session
  sessionsStarted: number;
  updatedAt: string;
}

export interface GuildData {
  characters: Record<string, Character>;
  channels: Record<string, ChannelAssignment>;
  ledgers: Record<string, LedgerState>;
  sessions: Record<string, SessionState>;
}

export const DEFAULT_NEVER =
  "No anachronisms, no AI talk, no lists, no offers of help, 2-5 sentences.";
export const DEFAULT_SOURCE =
  "Ground it in the text, name the chapter, refuse to invent quotations.";
export const DEFAULT_ASK =
  "One reply in three ends with a question at me. Never asks what I'd like.";
