import { Store, slugify } from "./store.js";
import { Character, ChannelAssignment, DEFAULT_ASK, DEFAULT_NEVER, DEFAULT_SOURCE } from "./types.js";
import { SourceIndex, appearsIn } from "./retrieval.js";
import { ChatLine, formatLine, recentTranscript, retrievalQuery, unseenLines } from "./history.js";
import { RECAP_PROMPT, breaksCharacter, characterPrompt, looksLikeTask, rewritePrompt, shouldAsk, turnPrompt } from "./prompt.js";
import { splitReply } from "./ledger.js";
import { CliError, CliResult, Runner } from "./claudeCli.js";
import { AddressLine, CLASSIFIER_SYSTEM_PROMPT, classifierPrompt, parseYesNo } from "./addressing.js";
import { PRESETS, PresetId, loadPresetSource } from "./presets/index.js";

export interface CharacterFields {
  who: string;
  voice: string;
  never: string;
  source: string;
  ask: string;
}

export type ReplyOutcome =
  | {
      kind: "reply";
      character: Character;
      body: string;
      ledger: string | null;
      contextTokens: number;
      recapped: boolean;
      /** Set when the first draft broke character and was rewritten. */
      rewritten?: string | null;
    }
  | { kind: "skip"; reason: string }
  | { kind: "error"; reason: string; details?: Record<string, unknown> };

export interface ServiceOptions {
  /** Model for the quick "is this for the character?" check; null turns the check off. */
  classifierModel?: string | null;
  /** Start a new CLI session (from a recap) once a channel's context reaches this many tokens. */
  contextLimit: number;
  /** How many recent channel lines to show a brand-new session. */
  freshSessionLines: number;
}

export const DEFAULT_SERVICE_OPTIONS: ServiceOptions = { contextLimit: 50_000, freshSessionLines: 12, classifierModel: "haiku" };

/** Everything the bot does that is not Discord glue, so it can be tested without Discord. */
export class CharacterService {
  private indexes = new Map<string, SourceIndex>();

  constructor(
    readonly store: Store,
    private runner: Runner,
    private opts: ServiceOptions = DEFAULT_SERVICE_OPTIONS,
  ) {}

  // ---- characters ---------------------------------------------------------

  async createCharacter(guildId: string, name: string, fields: CharacterFields, userId: string, avatarUrl?: string) {
    return this.store.update(guildId, (data) => {
      let id = slugify(name);
      for (let n = 2; data.characters[id]; n++) id = `${slugify(name)}-${n}`;
      const c: Character = {
        id,
        name: name.trim().slice(0, 80),
        avatarUrl,
        ...fields,
        sourceFiles: [],
        createdBy: userId,
        updatedAt: new Date().toISOString(),
      };
      data.characters[id] = c;
      return c;
    });
  }

  async updateCharacter(guildId: string, id: string, patch: Partial<Omit<Character, "id" | "sourceFiles">>) {
    return this.store.update(guildId, (data) => {
      const c = data.characters[id];
      if (!c) throw new Error(`No character with id "${id}".`);
      Object.assign(c, patch, { updatedAt: new Date().toISOString() });
      // The CLI keeps a session's system prompt, so edits apply from a fresh session (recap kept).
      for (const st of Object.values(data.sessions)) if (st.characterId === id) st.sessionId = null;
      return c;
    });
  }

  async deleteCharacter(guildId: string, id: string) {
    const removedChannels = await this.store.update(guildId, (data) => {
      if (!data.characters[id]) throw new Error(`No character with id "${id}".`);
      delete data.characters[id];
      const channels = Object.entries(data.channels)
        .filter(([, a]) => a.characterId === id)
        .map(([ch]) => ch);
      for (const ch of channels) delete data.channels[ch];
      for (const [ch, l] of Object.entries(data.ledgers)) if (l.characterId === id) delete data.ledgers[ch];
      for (const [ch, st] of Object.entries(data.sessions)) if (st.characterId === id) delete data.sessions[ch];
      return channels;
    });
    await this.store.deleteSources(guildId, id);
    this.indexes.delete(`${guildId}/${id}`);
    return removedChannels;
  }

  async addSource(guildId: string, id: string, fileName: string, text: string) {
    const stored = await this.store.saveSource(guildId, id, fileName, text);
    const c = await this.store.update(guildId, (data) => {
      const c = data.characters[id];
      if (!c) throw new Error(`No character with id "${id}".`);
      if (!c.sourceFiles.includes(stored)) c.sourceFiles.push(stored);
      c.updatedAt = new Date().toISOString();
      return c;
    });
    this.indexes.delete(`${guildId}/${id}`);
    const index = await this.index(guildId, c);
    return { character: c, file: stored, passages: index.size };
  }

  async clearSources(guildId: string, id: string) {
    await this.store.deleteSources(guildId, id);
    this.indexes.delete(`${guildId}/${id}`);
    return this.updateCharacter(guildId, id, {}).then(() =>
      this.store.update(guildId, (data) => {
        data.characters[id].sourceFiles = [];
        return data.characters[id];
      }),
    );
  }

  /**
   * Install a preset character, downloading its public-domain source text and checking
   * that every VOICE quotation really appears in it.
   */
  async installPreset(
    guildId: string,
    presetId: PresetId,
    userId: string,
    fetchText: (url: string) => Promise<string> = defaultFetchText,
  ) {
    const p = PRESETS[presetId];
    // Load every text first, so a failed download leaves no half-made character.
    const texts: { name: string; text: string }[] = [];
    for (const s of p.sources) texts.push({ name: s.name, text: await loadPresetSource(s, fetchText) });
    const missing = p.quotations.filter((q) => !appearsIn(q, texts));
    const c = await this.createCharacter(
      guildId,
      p.name,
      { who: p.who, voice: p.voice, never: p.never, source: p.source, ask: p.ask },
      userId,
    );
    let passages = 0;
    for (const t of texts) passages = (await this.addSource(guildId, c.id, t.name, t.text)).passages;
    return { character: c, passages, missingQuotations: missing };
  }

  // ---- channels -----------------------------------------------------------

  async assign(guildId: string, channelId: string, assignment: ChannelAssignment) {
    return this.store.update(guildId, (data) => {
      if (!data.characters[assignment.characterId]) throw new Error("Unknown character.");
      const prev = data.channels[channelId];
      data.channels[channelId] = assignment;
      // A new character in the channel starts a fresh ledger.
      if (prev?.characterId !== assignment.characterId) {
        delete data.ledgers[channelId];
        delete data.sessions[channelId];
      }
      return data.characters[assignment.characterId];
    });
  }

  async unassign(guildId: string, channelId: string) {
    return this.store.update(guildId, (data) => {
      const had = !!data.channels[channelId];
      delete data.channels[channelId];
      return had;
    });
  }

  /** The assignment for a channel, falling back to the parent channel for threads. */
  async assignmentFor(guildId: string, channelId: string, parentId?: string | null) {
    const data = await this.store.get(guildId);
    const own = data.channels[channelId];
    const key = own ? channelId : parentId && data.channels[parentId] ? parentId : null;
    if (!key) return null;
    const assignment = data.channels[key];
    const character = data.characters[assignment.characterId];
    if (!character) return null;
    return { assignment, character, assignedChannelId: key };
  }

  async ledger(guildId: string, channelId: string) {
    return (await this.store.get(guildId)).ledgers[channelId] ?? null;
  }

  /** Fresh start: forget the ledger and the conversation session for a channel. */
  async resetLedger(guildId: string, channelId: string) {
    return this.store.update(guildId, (data) => {
      const had = !!data.ledgers[channelId] || !!data.sessions[channelId];
      delete data.ledgers[channelId];
      delete data.sessions[channelId];
      return had;
    });
  }

  async session(guildId: string, channelId: string) {
    return (await this.store.get(guildId)).sessions[channelId] ?? null;
  }

  // ---- addressing -----------------------------------------------------------

  /**
   * Quick yes/no: is the last line meant for the character? Returns null when
   * the check is off or fails, and the bot then stays quiet.
   */
  async isAddressed(characterName: string, lines: AddressLine[], newcomer = false): Promise<{ answer: boolean | null; error?: string }> {
    const model = this.opts.classifierModel === undefined ? "haiku" : this.opts.classifierModel;
    if (!model) return { answer: null };
    try {
      const systemPromptFile = await this.store.writeSharedPrompt("classifier", CLASSIFIER_SYSTEM_PROMPT);
      const r = await this.runner.run({
        systemPromptFile,
        prompt: classifierPrompt(characterName, lines, newcomer),
        model,
        noPersist: true,
      });
      return { answer: parseYesNo(r.text) };
    } catch (err: any) {
      return { answer: null, error: err?.message ?? String(err) };
    }
  }

  // ---- replies --------------------------------------------------------------

  private async index(guildId: string, c: Character) {
    const key = `${guildId}/${c.id}`;
    let idx = this.indexes.get(key);
    if (!idx) {
      idx = new SourceIndex(await this.store.readSources(guildId, c.id, c.sourceFiles));
      this.indexes.set(key, idx);
    }
    return idx;
  }

  /**
   * Produce the character's next reply for a channel. `lines` are the recent
   * channel messages, oldest first. The ledger and CLI session are keyed by
   * `channelId` (a thread keeps its own).
   */
  async reply(guildId: string, channelId: string, character: Character, lines: ChatLine[]): Promise<ReplyOutcome> {
    const data = await this.store.get(guildId);
    const ledgerState = data.ledgers[channelId]?.characterId === character.id ? data.ledgers[channelId] : null;
    const prevSession = data.sessions[channelId]?.characterId === character.id ? data.sessions[channelId] : null;
    const replyCount = ledgerState?.replyCount ?? 0;

    const unseen = unseenLines(lines, prevSession?.lastMessageId ?? null, this.opts.freshSessionLines);
    if (!unseen.length) return { kind: "skip", reason: "nothing new to answer" };

    const idx = await this.index(guildId, character);
    const passages = idx.search(retrievalQuery(lines), 3, 4500);
    const systemPromptFile = await this.store.writePrompt(guildId, character.id, characterPrompt(character));

    const buildPrompt = (fresh: boolean) =>
      turnPrompt({
        characterName: character.name,
        // A new session sees the recap plus the recent transcript; an ongoing one only what is new.
        recap: fresh ? prevSession?.recap ?? null : null,
        newLines: fresh ? recentTranscript(lines, this.opts.freshSessionLines) : unseen.map(formatLine),
        ledger: ledgerState?.block || null,
        passages,
        askThisTurn: shouldAsk(replyCount),
        taskRequest: looksLikeTask(unseen[unseen.length - 1].content),
      });

    let result: CliResult;
    let resumed = !!prevSession?.sessionId;
    try {
      try {
        result = await this.runner.run({
          systemPromptFile,
          prompt: buildPrompt(!resumed),
          resumeSessionId: prevSession?.sessionId ?? undefined,
        });
      } catch (err) {
        if (!resumed) throw err;
        // The saved session may be gone (for example, CLI data cleared): start a fresh one once.
        resumed = false;
        result = await this.runner.run({ systemPromptFile, prompt: buildPrompt(true) });
      }
    } catch (err: any) {
      return {
        kind: "error",
        reason: err?.message ?? String(err),
        details: err instanceof CliError ? err.details : undefined,
      };
    }

    let { body, ledger: newLedger } = splitReply(result.text);
    // One retry if the draft plainly broke character (lists, headings, assistant talk).
    const problem = body ? breaksCharacter(body) : null;
    let rewritten: string | null = null;
    if (problem && result.sessionId) {
      try {
        const retry = await this.runner.run({ systemPromptFile, prompt: rewritePrompt(character.name, problem), resumeSessionId: result.sessionId });
        const again = splitReply(retry.text);
        if (again.body && !breaksCharacter(again.body)) {
          body = again.body;
          newLedger = again.ledger ?? newLedger;
          result = { ...result, contextTokens: retry.contextTokens };
          rewritten = problem;
        }
      } catch {
        /* keep the first draft */
      }
    }
    if (!body) return { kind: "error", reason: "reply had no in-character text", details: { text: result.text.slice(0, 2000) } };

    // Over the limit: ask the session for a recap, then drop it so the next turn starts fresh.
    let recap = prevSession?.recap ?? null;
    let sessionId: string | null = result.sessionId || null;
    let recapped = false;
    if (result.contextTokens >= this.opts.contextLimit && sessionId) {
      try {
        const r = await this.runner.run({ systemPromptFile, prompt: RECAP_PROMPT, resumeSessionId: sessionId });
        recap = r.text;
      } catch {
        // Keep the older recap; the ledger still carries mood, debts and grudges.
      }
      sessionId = null;
      recapped = true;
    }

    const newest = lines[lines.length - 1]?.id ?? prevSession?.lastMessageId ?? null;
    await this.store.update(guildId, (d) => {
      const prev = d.ledgers[channelId];
      const keepPrev = prev && prev.characterId === character.id;
      d.ledgers[channelId] = {
        characterId: character.id,
        // If the model forgot the ledger this time, keep the last good one.
        block: newLedger ?? (keepPrev ? prev.block : ""),
        replyCount: (keepPrev ? prev.replyCount : 0) + 1,
        updatedAt: new Date().toISOString(),
      };
      d.sessions[channelId] = {
        characterId: character.id,
        sessionId,
        contextTokens: sessionId ? result.contextTokens : 0,
        recap,
        lastMessageId: newest,
        sessionsStarted: (prevSession?.sessionsStarted ?? 0) + (resumed ? 0 : 1),
        updatedAt: new Date().toISOString(),
      };
    });
    return { kind: "reply", character, body, ledger: newLedger, contextTokens: result.contextTokens, recapped, rewritten };
  }
}

export const DEFAULT_FIELDS: CharacterFields = {
  who: "",
  voice: "",
  never: DEFAULT_NEVER,
  source: DEFAULT_SOURCE,
  ask: DEFAULT_ASK,
};

async function defaultFetchText(url: string): Promise<string> {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`Download failed (${res.status}) for ${url}`);
  return res.text();
}
