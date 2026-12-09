import { Store, slugify } from "./store.js";
import { Character, ChannelAssignment, DEFAULT_ASK, DEFAULT_NEVER, DEFAULT_SOURCE } from "./types.js";
import { SourceIndex, appearsIn } from "./retrieval.js";
import { ChatLine, retrievalQuery, toMessages } from "./history.js";
import { buildSystem, shouldAsk } from "./prompt.js";
import { splitReply } from "./ledger.js";
import { CharacterModel, ReplyResult } from "./llm.js";
import { PRESETS, PresetId } from "./presets/achilles.js";

export interface CharacterFields {
  who: string;
  voice: string;
  never: string;
  source: string;
  ask: string;
}

export type ReplyOutcome =
  | { kind: "reply"; character: Character; body: string; ledger: string | null }
  | { kind: "skip"; reason: string }
  | { kind: "error"; reason: string };

/** Everything the bot does that is not Discord glue, so it can be tested without Discord. */
export class CharacterService {
  private indexes = new Map<string, SourceIndex>();

  constructor(
    readonly store: Store,
    private model: Pick<CharacterModel, "reply">,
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
    const text = await fetchText(p.sourceUrl);
    const missing = p.quotations.filter((q) => !appearsIn(q, [{ text }]));
    const c = await this.createCharacter(
      guildId,
      p.name,
      { who: p.who, voice: p.voice, never: p.never, source: p.source, ask: p.ask },
      userId,
    );
    const { passages } = await this.addSource(guildId, c.id, p.sourceName, text);
    return { character: c, passages, missingQuotations: missing };
  }

  // ---- channels -----------------------------------------------------------

  async assign(guildId: string, channelId: string, assignment: ChannelAssignment) {
    return this.store.update(guildId, (data) => {
      if (!data.characters[assignment.characterId]) throw new Error("Unknown character.");
      const prev = data.channels[channelId];
      data.channels[channelId] = assignment;
      // A new character in the channel starts a fresh ledger.
      if (prev?.characterId !== assignment.characterId) delete data.ledgers[channelId];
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

  async resetLedger(guildId: string, channelId: string) {
    return this.store.update(guildId, (data) => {
      const had = !!data.ledgers[channelId];
      delete data.ledgers[channelId];
      return had;
    });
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
   * channel messages, oldest first. The ledger is keyed by `channelId`
   * (a thread keeps its own ledger).
   */
  async reply(guildId: string, channelId: string, character: Character, lines: ChatLine[]): Promise<ReplyOutcome> {
    const messages = toMessages(lines);
    if (!messages.length) return { kind: "skip", reason: "nothing to answer" };

    const data = await this.store.get(guildId);
    const state = data.ledgers[channelId];
    const ledger = state && state.characterId === character.id ? state : null;
    const replyCount = ledger?.replyCount ?? 0;

    const idx = await this.index(guildId, character);
    const passages = idx.search(retrievalQuery(lines));
    const system = buildSystem(character, {
      ledger: ledger?.block ?? null,
      passages,
      askThisTurn: shouldAsk(replyCount),
    });

    let result: ReplyResult;
    try {
      result = await this.model.reply({ system, messages });
    } catch (err: any) {
      return { kind: "error", reason: err?.message ?? String(err) };
    }
    if (!result.ok) return { kind: "error", reason: `${result.reason}${result.detail ? ` (${result.detail})` : ""}` };

    const { body, ledger: newLedger } = splitReply(result.text);
    if (!body) return { kind: "error", reason: "reply had no in-character text" };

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
    });
    return { kind: "reply", character, body, ledger: newLedger };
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
