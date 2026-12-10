import {
  ActionRowBuilder,
  AttachmentBuilder,
  AutocompleteInteraction,
  ChannelType,
  ChatInputCommandInteraction,
  ModalBuilder,
  ModalSubmitInteraction,
  PermissionFlagsBits,
  SlashCommandBuilder,
  TextInputBuilder,
  TextInputStyle,
} from "discord.js";
import { randomUUID } from "node:crypto";
import { CharacterService, CharacterFields, DEFAULT_FIELDS } from "./service.js";
import { formatSixLines, parseSixLines } from "./sixLines.js";
import { PRESETS, PresetId } from "./presets/index.js";
import { moodOf } from "./ledger.js";
import { Character, TriggerMode } from "./types.js";

const MAX_SOURCE_BYTES = 25 * 1024 * 1024;
const MODAL_FIELD_MAX = 4000;

export const commandData = [
  new SlashCommandBuilder()
    .setName("character")
    .setDescription("Set up the characters this bot can play")
    .setDefaultMemberPermissions(PermissionFlagsBits.ManageGuild)
    .setDMPermission(false)
    .addSubcommand((s) =>
      s
        .setName("create")
        .setDescription("Create a character by filling in the six lines")
        .addStringOption((o) => o.setName("name").setDescription("Display name in channels").setRequired(true).setMaxLength(80))
        .addStringOption((o) => o.setName("avatar_url").setDescription("Image URL for the character's avatar")),
    )
    .addSubcommand((s) =>
      s
        .setName("import")
        .setDescription("Create or update a character from a text file with NAME/WHO/VOICE/NEVER/SOURCE/ASK lines")
        .addAttachmentOption((o) => o.setName("file").setDescription(".txt or .md file").setRequired(true))
        .addStringOption((o) =>
          o.setName("character").setDescription("Update this character instead of creating one").setAutocomplete(true),
        ),
    )
    .addSubcommand((s) =>
      s
        .setName("edit")
        .setDescription("Edit a character's six lines")
        .addStringOption((o) => o.setName("character").setDescription("Character").setRequired(true).setAutocomplete(true)),
    )
    .addSubcommand((s) =>
      s
        .setName("look")
        .setDescription("Change a character's display name or avatar")
        .addStringOption((o) => o.setName("character").setDescription("Character").setRequired(true).setAutocomplete(true))
        .addStringOption((o) => o.setName("name").setDescription("New display name").setMaxLength(80))
        .addStringOption((o) => o.setName("avatar_url").setDescription("New avatar image URL ('none' to clear)")),
    )
    .addSubcommand((s) =>
      s
        .setName("source-add")
        .setDescription("Upload a book or text (.txt) as the character's background")
        .addStringOption((o) => o.setName("character").setDescription("Character").setRequired(true).setAutocomplete(true))
        .addAttachmentOption((o) => o.setName("file").setDescription("Plain-text file").setRequired(true)),
    )
    .addSubcommand((s) =>
      s
        .setName("source-clear")
        .setDescription("Remove all source texts from a character")
        .addStringOption((o) => o.setName("character").setDescription("Character").setRequired(true).setAutocomplete(true)),
    )
    .addSubcommand((s) =>
      s
        .setName("preset")
        .setDescription("Install a ready-made public-domain character with its source texts")
        .addStringOption((o) =>
          o
            .setName("preset")
            .setDescription("Preset")
            .setRequired(true)
            .addChoices(...Object.values(PRESETS).map((p) => ({ name: p.name, value: p.id }))),
        ),
    )
    .addSubcommand((s) => s.setName("list").setDescription("List characters and where they play"))
    .addSubcommand((s) =>
      s
        .setName("show")
        .setDescription("Show a character's six lines")
        .addStringOption((o) => o.setName("character").setDescription("Character").setRequired(true).setAutocomplete(true)),
    )
    .addSubcommand((s) =>
      s
        .setName("delete")
        .setDescription("Delete a character, its sources and its channel assignments")
        .addStringOption((o) => o.setName("character").setDescription("Character").setRequired(true).setAutocomplete(true)),
    ),
  new SlashCommandBuilder()
    .setName("channel")
    .setDescription("Choose which character plays in a channel")
    .setDefaultMemberPermissions(PermissionFlagsBits.ManageGuild)
    .setDMPermission(false)
    .addSubcommand((s) =>
      s
        .setName("assign")
        .setDescription("Have a character play in this channel (threads inherit it)")
        .addStringOption((o) => o.setName("character").setDescription("Character").setRequired(true).setAutocomplete(true))
        .addStringOption((o) =>
          o
            .setName("trigger")
            .setDescription("When the character answers")
            .addChoices(
              { name: "Smart: when addressed or following up (default)", value: "smart" },
              { name: "Only when named, mentioned or replied to", value: "mention" },
              { name: "Every message", value: "all" },
            ),
        )
        .addChannelOption((o) =>
          o
            .setName("channel")
            .setDescription("Channel (defaults to this one)")
            .addChannelTypes(ChannelType.GuildText, ChannelType.GuildAnnouncement, ChannelType.GuildForum, ChannelType.PublicThread, ChannelType.PrivateThread),
        ),
    )
    .addSubcommand((s) =>
      s
        .setName("clear")
        .setDescription("Stop any character playing in this channel")
        .addChannelOption((o) => o.setName("channel").setDescription("Channel (defaults to this one)")),
    )
    .addSubcommand((s) => s.setName("status").setDescription("Show which character plays here")),
  new SlashCommandBuilder()
    .setName("ledger")
    .setDescription("The character's memory of this channel: mood, what it knows, debts, grudges")
    .setDefaultMemberPermissions(PermissionFlagsBits.ManageGuild)
    .setDMPermission(false)
    .addSubcommand((s) => s.setName("show").setDescription("Show the ledger for this channel"))
    .addSubcommand((s) => s.setName("reset").setDescription("Wipe the ledger for this channel (fresh start)")),
].map((c) => c.toJSON());

interface PendingCreate {
  guildId: string;
  name: string;
  avatarUrl?: string;
}

export class CommandHandler {
  private pending = new Map<string, PendingCreate>();

  constructor(
    private service: CharacterService,
    private onAssigned: (channelId: string) => Promise<void> = async () => {},
  ) {}

  async autocomplete(i: AutocompleteInteraction) {
    if (!i.guildId) return i.respond([]);
    const q = String(i.options.getFocused()).toLowerCase();
    const data = await this.service.store.get(i.guildId);
    const choices = Object.values(data.characters)
      .filter((c) => c.name.toLowerCase().includes(q) || c.id.includes(q))
      .slice(0, 25)
      .map((c) => ({ name: c.name, value: c.id }));
    await i.respond(choices);
  }

  async command(i: ChatInputCommandInteraction) {
    if (!i.inGuild() || !i.guildId) return i.reply({ content: "Use this in a server.", ephemeral: true });
    if (!i.memberPermissions?.has(PermissionFlagsBits.ManageGuild)) {
      return i.reply({ content: "You need the Manage Server permission.", ephemeral: true });
    }
    const sub = i.options.getSubcommand();
    try {
      switch (`${i.commandName} ${sub}`) {
        case "character create":
          return await this.create(i);
        case "character import":
          return await this.import(i);
        case "character edit":
          return await this.edit(i);
        case "character look":
          return await this.look(i);
        case "character source-add":
          return await this.sourceAdd(i);
        case "character source-clear":
          return await this.sourceClear(i);
        case "character preset":
          return await this.preset(i);
        case "character list":
          return await this.list(i);
        case "character show":
          return await this.show(i);
        case "character delete":
          return await this.remove(i);
        case "channel assign":
          return await this.assign(i);
        case "channel clear":
          return await this.clear(i);
        case "channel status":
          return await this.status(i);
        case "ledger show":
          return await this.ledgerShow(i);
        case "ledger reset":
          return await this.ledgerReset(i);
      }
    } catch (err: any) {
      const content = `Something went wrong: ${err?.message ?? err}`;
      if (i.deferred || i.replied) await i.editReply({ content });
      else await i.reply({ content, ephemeral: true });
    }
  }

  private async character(i: ChatInputCommandInteraction): Promise<Character> {
    const id = i.options.getString("character", true);
    const data = await this.service.store.get(i.guildId!);
    const c = data.characters[id] ?? Object.values(data.characters).find((x) => x.name.toLowerCase() === id.toLowerCase());
    if (!c) throw new Error(`No character called "${id}". Try /character list.`);
    return c;
  }

  private sixLinesModal(customId: string, title: string, f: CharacterFields) {
    const field = (id: keyof CharacterFields, label: string, placeholder: string, style = TextInputStyle.Paragraph) => {
      const input = new TextInputBuilder()
        .setCustomId(id)
        .setLabel(label)
        .setStyle(style)
        .setPlaceholder(placeholder)
        .setMaxLength(MODAL_FIELD_MAX)
        .setRequired(id === "who" || id === "voice");
      if (f[id]) input.setValue(f[id].slice(0, MODAL_FIELD_MAX));
      return new ActionRowBuilder<TextInputBuilder>().addComponents(input);
    };
    return new ModalBuilder()
      .setCustomId(customId)
      .setTitle(title.slice(0, 45))
      .addComponents(
        field("who", "1 WHO", "Name, role, the exact moment in the story, three adjectives for the voice."),
        field("voice", "2 VOICE", "Two sample exchanges. Lift real lines from the source if you have them."),
        field("never", "3 NEVER", "No anachronisms, no AI talk, no lists, no offers of help, 2-5 sentences."),
        field("source", "4 SOURCE", "Ground it in the text, name the chapter, refuse to invent quotations."),
        field("ask", "5 ASK", "One reply in three ends with a question at me. Never asks what I'd like."),
      );
  }

  private async create(i: ChatInputCommandInteraction) {
    const key = randomUUID();
    const avatarUrl = i.options.getString("avatar_url") ?? undefined;
    if (avatarUrl) checkUrl(avatarUrl);
    this.pending.set(key, { guildId: i.guildId!, name: i.options.getString("name", true), avatarUrl });
    setTimeout(() => this.pending.delete(key), 30 * 60 * 1000).unref?.();
    await i.showModal(this.sixLinesModal(`create:${key}`, `New character: ${i.options.getString("name", true)}`, DEFAULT_FIELDS));
  }

  private async edit(i: ChatInputCommandInteraction) {
    const c = await this.character(i);
    await i.showModal(this.sixLinesModal(`edit:${c.id}`, `Edit ${c.name}`, c));
  }

  async modal(i: ModalSubmitInteraction) {
    if (!i.guildId) return;
    if (!i.memberPermissions?.has(PermissionFlagsBits.ManageGuild)) {
      return i.reply({ content: "You need the Manage Server permission.", ephemeral: true });
    }
    const fields: CharacterFields = {
      who: i.fields.getTextInputValue("who").trim(),
      voice: i.fields.getTextInputValue("voice").trim(),
      never: i.fields.getTextInputValue("never").trim() || DEFAULT_FIELDS.never,
      source: i.fields.getTextInputValue("source").trim() || DEFAULT_FIELDS.source,
      ask: i.fields.getTextInputValue("ask").trim() || DEFAULT_FIELDS.ask,
    };
    const [kind, key] = i.customId.split(":");
    if (kind === "create") {
      const p = this.pending.get(key);
      if (!p) return i.reply({ content: "That form expired. Run /character create again.", ephemeral: true });
      this.pending.delete(key);
      const c = await this.service.createCharacter(p.guildId, p.name, fields, i.user.id, p.avatarUrl);
      return i.reply({
        content: `Created **${c.name}** (\`${c.id}\`). Next: \`/character source-add\` to give them a book, then \`/channel assign\`.`,
        ephemeral: true,
      });
    }
    if (kind === "edit") {
      const c = await this.service.updateCharacter(i.guildId, key, fields);
      return i.reply({ content: `Updated **${c.name}**.`, ephemeral: true });
    }
  }

  private async import(i: ChatInputCommandInteraction) {
    await i.deferReply({ ephemeral: true });
    const file = i.options.getAttachment("file", true);
    const text = await downloadText(file.url, file.name, file.size, 200 * 1024);
    const parsed = parseSixLines(text);
    if (!parsed.who || !parsed.voice) throw new Error("The file needs at least WHO: and VOICE: lines.");
    if (parsed.avatarUrl) checkUrl(parsed.avatarUrl);
    const fields: CharacterFields = { who: parsed.who, voice: parsed.voice, never: parsed.never, source: parsed.source, ask: parsed.ask };
    if (i.options.getString("character")) {
      const existing = await this.character(i);
      const c = await this.service.updateCharacter(i.guildId!, existing.id, {
        ...fields,
        ...(parsed.name ? { name: parsed.name.slice(0, 80) } : {}),
        ...(parsed.avatarUrl ? { avatarUrl: parsed.avatarUrl } : {}),
      });
      return i.editReply(`Updated **${c.name}** from ${file.name}.`);
    }
    if (!parsed.name) throw new Error("Add a NAME: line, or pick a character to update.");
    const c = await this.service.createCharacter(i.guildId!, parsed.name, fields, i.user.id, parsed.avatarUrl);
    return i.editReply(`Created **${c.name}** (\`${c.id}\`) from ${file.name}. Next: \`/character source-add\`, then \`/channel assign\`.`);
  }

  private async look(i: ChatInputCommandInteraction) {
    const c = await this.character(i);
    const name = i.options.getString("name");
    const avatar = i.options.getString("avatar_url");
    const patch: Partial<Character> = {};
    if (name) patch.name = name;
    if (avatar) {
      if (avatar.toLowerCase() === "none") patch.avatarUrl = undefined;
      else patch.avatarUrl = checkUrl(avatar);
    }
    const updated = await this.service.updateCharacter(i.guildId!, c.id, patch);
    await i.reply({ content: `**${updated.name}**${updated.avatarUrl ? ` with avatar <${updated.avatarUrl}>` : " (no avatar)"}.`, ephemeral: true });
  }

  private async sourceAdd(i: ChatInputCommandInteraction) {
    await i.deferReply({ ephemeral: true });
    const c = await this.character(i);
    const file = i.options.getAttachment("file", true);
    const text = await downloadText(file.url, file.name, file.size, MAX_SOURCE_BYTES);
    const { file: stored, passages, character } = await this.service.addSource(i.guildId!, c.id, file.name, text);
    await i.editReply(
      `Added **${stored}** to ${character.name}: ${character.sourceFiles.length} source file(s), ${passages} passages indexed.`,
    );
  }

  private async sourceClear(i: ChatInputCommandInteraction) {
    const c = await this.character(i);
    await this.service.clearSources(i.guildId!, c.id);
    await i.reply({ content: `Removed all source texts from **${c.name}**.`, ephemeral: true });
  }

  private async preset(i: ChatInputCommandInteraction) {
    await i.deferReply({ ephemeral: true });
    const id = i.options.getString("preset", true) as PresetId;
    const { character, passages, missingQuotations } = await this.service.installPreset(i.guildId!, id, i.user.id);
    const warn = missingQuotations.length
      ? `\nWarning: ${missingQuotations.length} VOICE line(s) were not found word for word in the downloaded text. Check them with /character edit.`
      : "\nEvery VOICE line was found word for word in the source.";
    await i.editReply(`Installed **${character.name}** (\`${character.id}\`) with ${passages} source passages.${warn}`);
  }

  private async list(i: ChatInputCommandInteraction) {
    const data = await this.service.store.get(i.guildId!);
    const chars = Object.values(data.characters);
    if (!chars.length) return i.reply({ content: "No characters yet. Try /character create or /character preset.", ephemeral: true });
    const lines = chars.map((c) => {
      const where = Object.entries(data.channels)
        .filter(([, a]) => a.characterId === c.id)
        .map(([ch]) => `<#${ch}>`);
      return `**${c.name}** (\`${c.id}\`): ${c.sourceFiles.length} source file(s); ${where.length ? `plays in ${where.join(", ")}` : "not assigned"}`;
    });
    await i.reply({ content: lines.join("\n").slice(0, 1900), ephemeral: true });
  }

  private async show(i: ChatInputCommandInteraction) {
    const c = await this.character(i);
    const text = formatSixLines(c) + `\nSOURCE FILES: ${c.sourceFiles.join(", ") || "none"}`;
    if (text.length < 1900) return i.reply({ content: "```\n" + text.replace(/```/g, "'''") + "\n```", ephemeral: true });
    await i.reply({
      content: `${c.name}'s six lines are attached.`,
      files: [new AttachmentBuilder(Buffer.from(text, "utf8"), { name: `${c.id}.txt` })],
      ephemeral: true,
    });
  }

  private async remove(i: ChatInputCommandInteraction) {
    const c = await this.character(i);
    const channels = await this.service.deleteCharacter(i.guildId!, c.id);
    await i.reply({
      content: `Deleted **${c.name}**${channels.length ? ` and removed them from ${channels.map((ch) => `<#${ch}>`).join(", ")}` : ""}.`,
      ephemeral: true,
    });
  }

  private async assign(i: ChatInputCommandInteraction) {
    const c = await this.character(i);
    const channelId = i.options.getChannel("channel")?.id ?? i.channelId;
    const chosen = i.options.getString("trigger") as TriggerMode | null;
    const trigger = chosen ?? "smart";
    await this.service.assign(i.guildId!, channelId, { characterId: c.id, trigger, triggerChosen: !!chosen });
    await this.onAssigned(channelId);
    const how = describeTrigger(trigger);
    await i.reply({
      content: `**${c.name}** now plays in <#${channelId}> and answers ${how}. Messages starting with (( or // are treated as out of character.`,
      ephemeral: true,
    });
  }

  private async clear(i: ChatInputCommandInteraction) {
    const channelId = i.options.getChannel("channel")?.id ?? i.channelId;
    const had = await this.service.unassign(i.guildId!, channelId);
    await i.reply({ content: had ? `No character plays in <#${channelId}> now.` : "No character was assigned there.", ephemeral: true });
  }

  private async status(i: ChatInputCommandInteraction) {
    const parentId = i.channel && "parentId" in i.channel ? i.channel.parentId : null;
    const found = await this.service.assignmentFor(i.guildId!, i.channelId, parentId);
    if (!found) return i.reply({ content: "No character plays here.", ephemeral: true });
    const inherited = found.assignedChannelId !== i.channelId ? ` (inherited from <#${found.assignedChannelId}>)` : "";
    await i.reply({
      content: `**${found.character.name}** plays here${inherited}, answering ${describeTrigger(found.assignment.trigger)}.`,
      ephemeral: true,
    });
  }

  private async ledgerShow(i: ChatInputCommandInteraction) {
    const l = await this.service.ledger(i.guildId!, i.channelId);
    if (!l || !l.block) return i.reply({ content: "No ledger yet for this channel.", ephemeral: true });
    const mood = moodOf(l.block);
    await i.reply({
      content: `Ledger after ${l.replyCount} repl${l.replyCount === 1 ? "y" : "ies"}${mood ? ` (mood ${mood}/5)` : ""}:\n\`\`\`\n${l.block.replace(/```/g, "'''").slice(0, 1800)}\n\`\`\``,
      ephemeral: true,
    });
  }

  private async ledgerReset(i: ChatInputCommandInteraction) {
    const had = await this.service.resetLedger(i.guildId!, i.channelId);
    await i.reply({ content: had ? "Ledger wiped. The character starts fresh here." : "There was no ledger here.", ephemeral: true });
  }
}

export function describeTrigger(t: TriggerMode): string {
  if (t === "all") return "every message";
  if (t === "mention") return "messages that name, mention or reply to them";
  return "messages that name, mention or reply to them, and follow-ups to their own conversation (people talking among themselves are left alone)";
}

function checkUrl(url: string): string {
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    throw new Error(`Not a valid URL: ${url}`);
  }
  if (u.protocol !== "https:") throw new Error("Avatar URLs must start with https://");
  return u.toString();
}

async function downloadText(url: string, name: string, size: number, maxBytes: number): Promise<string> {
  if (!/\.(txt|md|text|markdown)$/i.test(name)) throw new Error("Upload a plain-text file (.txt or .md).");
  if (size > maxBytes) throw new Error(`That file is too big (max ${Math.round(maxBytes / 1024 / 1024)} MB).`);
  const res = await fetch(url);
  if (!res.ok) throw new Error(`Couldn't download the file (${res.status}).`);
  const buf = Buffer.from(await res.arrayBuffer());
  return buf.toString("utf8").replace(/^﻿/, "");
}
