import {
  Client,
  Events,
  GatewayIntentBits,
  Message,
  Partials,
  Webhook,
  ChannelType,
  REST,
  Routes,
} from "discord.js";
import { CharacterService } from "./service.js";
import { CommandHandler, commandData } from "./commands.js";
import { ChatLine, isOutOfCharacter, splitForDiscord } from "./history.js";
import { Character, TriggerMode } from "./types.js";
import { log } from "./log.js";
import { Gatekeeper, NOT_AUTHORIZED, adminCommandData } from "./gatekeeper.js";
import { Approvals } from "./approvals.js";
import { AddressLine, FollowUpOptions, IncomingSignals, decide } from "./addressing.js";

/** What players see when a reply fails. Details go to the log file only. */
export const GENERIC_ERROR = "⚠️ The character couldn't answer just now. Please try again in a moment.";
const ERROR_NOTICE_COOLDOWN_MS = 60_000;

export interface BotOptions {
  token: string;
  historyLimit: number;
  devGuildId?: string;
  /** How long to wait after a message before answering, so bursts and proxy bots settle. */
  debounceMs?: number;
  /** Who approves servers; defaults to the Discord application's owner. */
  ownerId?: string;
  /** How far back a message can still count as a follow-up (smart trigger). */
  followUp?: FollowUpOptions;
}

interface ChannelRun {
  timer?: NodeJS.Timeout;
  running: boolean;
  pending: boolean;
}

const WEBHOOK_NAME = "Character bot";

/** Discord rejects webhook usernames containing these words. */
export function safeWebhookName(name: string): string {
  return name.replace(/discord/gi, "Disc0rd").replace(/clyde/gi, "Clyd3").slice(0, 80) || "Character";
}

export function mentionsName(content: string, name: string): boolean {
  const first = name.split(/[\s,]+/)[0];
  const escaped = [name, first]
    .filter((n) => n.length >= 3)
    .map((n) => n.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));
  return escaped.some((n) => new RegExp(`(^|[^\\p{L}])${n}([^\\p{L}]|$)`, "iu").test(content));
}

export class CharacterBot {
  readonly client: Client;
  private webhooks = new Map<string, Webhook>(); // keyed by the channel that owns the webhook
  private runs = new Map<string, ChannelRun>();
  private lastErrorNotice = new Map<string, number>();
  private commands: CommandHandler;
  readonly gatekeeper: Gatekeeper;

  constructor(
    private service: CharacterService,
    private opts: BotOptions,
    approvals: Approvals,
  ) {
    this.client = new Client({
      intents: [GatewayIntentBits.Guilds, GatewayIntentBits.GuildMessages, GatewayIntentBits.MessageContent],
      partials: [Partials.Channel],
    });
    this.gatekeeper = new Gatekeeper(this.client, approvals, opts.ownerId);
    this.commands = new CommandHandler(service, async (channelId) => {
      // Create the webhook up front so permission problems show at assign time.
      const ch = await this.client.channels.fetch(channelId);
      if (ch) await this.webhookFor(ch as any);
    });
    this.wire();
  }

  async start() {
    await this.client.login(this.opts.token);
  }

  private wire() {
    this.client.once(Events.ClientReady, async (c) => {
      log.info(`Logged in as ${c.user.tag}`);
      const rest = new REST().setToken(this.opts.token);
      const route = this.opts.devGuildId
        ? Routes.applicationGuildCommands(c.application.id, this.opts.devGuildId)
        : Routes.applicationCommands(c.application.id);
      await rest.put(route, { body: [...commandData, adminCommandData] });
      log.info(`Registered slash commands ${this.opts.devGuildId ? `in guild ${this.opts.devGuildId}` : "globally"}`);
      await this.gatekeeper.init();
    });

    this.client.on(Events.GuildCreate, (g) => {
      this.gatekeeper.onJoin(g).catch((err) => log.error("Join handling failed", { guild: g.id, error: String(err?.stack ?? err) }));
    });
    this.client.on(Events.GuildDelete, (g) => {
      this.gatekeeper.onLeave(g.id).catch(() => undefined);
    });

    this.client.on(Events.InteractionCreate, async (i) => {
      try {
        if (i.isButton() && i.customId.startsWith("approval:")) return await this.gatekeeper.onButton(i);
        if (i.isChatInputCommand() && i.commandName === "botadmin") return await this.gatekeeper.onCommand(i);
        // Nothing else works on a server the operator has not approved.
        if (i.inGuild() && !(await this.gatekeeper.allowed(i.guildId))) {
          if (i.isAutocomplete()) return await i.respond([]);
          if (i.isRepliable()) return await i.reply({ content: NOT_AUTHORIZED, ephemeral: true });
          return;
        }
        if (i.isAutocomplete()) await this.commands.autocomplete(i);
        else if (i.isChatInputCommand()) await this.commands.command(i);
        else if (i.isModalSubmit()) await this.commands.modal(i);
      } catch (err) {
        log.error("Interaction failed", { error: String((err as any)?.stack ?? err) });
      }
    });

    this.client.on(Events.MessageCreate, (m) => {
      this.onMessage(m).catch((err) => log.error("Message handling failed", { channel: m.channelId, error: String(err?.stack ?? err) }));
    });
  }

  /** The channel that can own a webhook: the channel itself, or a thread's parent. */
  private webhookHost(channel: any): { host: any; threadId?: string } | null {
    if (channel?.isThread?.()) return channel.parent ? { host: channel.parent, threadId: channel.id } : null;
    return "fetchWebhooks" in channel ? { host: channel } : null;
  }

  private async webhookFor(channel: any): Promise<{ webhook: Webhook; threadId?: string } | null> {
    const found = this.webhookHost(channel);
    if (!found) return null;
    const { host, threadId } = found;
    let hook = this.webhooks.get(host.id);
    if (!hook) {
      const hooks = await host.fetchWebhooks();
      hook = hooks.find((w: Webhook) => w.owner?.id === this.client.user!.id && !!w.token);
      if (!hook) hook = await host.createWebhook({ name: WEBHOOK_NAME, reason: "Character bot replies" });
      this.webhooks.set(host.id, hook!);
    }
    return { webhook: hook!, threadId };
  }

  private async onMessage(m: Message) {
    if (!m.inGuild() || !m.guildId) return;
    if (m.author.id === this.client.user?.id) return;
    // Ignore other bots, but not other webhooks: proxy bots like Tupperbox post players' lines that way.
    if (m.author.bot && !m.webhookId) return;
    if (m.webhookId && m.applicationId && m.applicationId === this.client.application?.id) return;
    if (isOutOfCharacter(m.content)) return;
    if (!(await this.gatekeeper.allowed(m.guildId))) return;

    const parentId = m.channel.isThread() ? m.channel.parentId : null;
    const found = await this.service.assignmentFor(m.guildId, m.channelId, parentId);
    if (!found) return;
    const trigger = found.assignment.trigger;
    const needHook = !!m.webhookId || !!m.reference || trigger === "smart";
    const hook = needHook ? await this.webhookFor(m.channel).catch(() => null) : null;
    if (hook && m.webhookId === hook.webhook.id) return; // our own character posts
    if (!(await this.triggers(m, trigger, found.character, hook?.webhook.id))) return;

    this.schedule(m.guildId, m.channel);
  }

  private async triggers(m: Message, trigger: TriggerMode, c: Character, ownWebhookId?: string): Promise<boolean> {
    if (trigger === "all") return true;

    let repliesToCharacter = false;
    let repliesToSomeoneElse = false;
    if (m.reference?.messageId) {
      try {
        const ref = await m.fetchReference();
        repliesToCharacter = !!ownWebhookId && ref.webhookId === ownWebhookId;
        repliesToSomeoneElse = !repliesToCharacter;
      } catch {
        /* referenced message gone */
      }
    }
    const botId = this.client.user?.id;
    const signals: IncomingSignals = {
      mentionsBot: !!botId && m.mentions.users.has(botId),
      namesCharacter: mentionsName(m.content, c.name),
      repliesToCharacter,
      repliesToSomeoneElse,
      mentionsOthers: m.mentions.users.some((u) => u.id !== botId) || m.mentions.roles.size > 0,
    };
    if (trigger === "mention") return signals.mentionsBot || signals.namesCharacter || signals.repliesToCharacter;

    // smart: direct signals, or a follow-up to the character's own conversation.
    const quick = decide([], { ...signals, mentionsOthers: false, repliesToSomeoneElse: false });
    if (quick.answer === true) return true;
    if (!ownWebhookId) return false;
    const lines = await this.addressLines(m, ownWebhookId, c);
    const verdict = decide(lines, signals, this.opts.followUp);
    if (verdict.answer !== "ask") {
      log.info("Smart trigger", { channel: m.channelId, message: m.id, answer: verdict.answer, why: verdict.why });
      return verdict.answer;
    }
    const { answer, error } = await this.service.isAddressed(c.name, lines, verdict.newcomer ?? false);
    log.info("Smart trigger", { channel: m.channelId, message: m.id, answer: answer ?? false, why: `classifier (${verdict.why})`, error });
    return answer === true;
  }

  /** Recent lines up to and including `m`, for deciding whether `m` is meant for the character. */
  private async addressLines(m: Message, webhookId: string, c: Character): Promise<AddressLine[]> {
    // Enough history to tell whether the author is new here and whether the channel was quiet.
    const fetched = await m.channel.messages.fetch({ limit: 40, before: m.id });
    const msgs = [...fetched.values(), m].sort((a, b) => a.createdTimestamp - b.createdTimestamp);
    return msgs
      .filter((x) => x.content && x.author.id !== this.client.user?.id && !isOutOfCharacter(x.content))
      .filter((x) => !x.author.bot || !!x.webhookId)
      .map((x) => {
        const fromCharacter = x.webhookId === webhookId && x.author.username === safeWebhookName(c.name);
        return {
          id: x.id,
          // Proxy-bot posts (e.g. Tupperbox) share a webhook id, so key them by name too.
          authorId: x.webhookId ? `${x.webhookId}:${x.author.username}` : x.author.id,
          authorName: x.member?.displayName ?? x.author.displayName ?? x.author.username,
          content: x.content,
          fromCharacter,
          at: x.createdTimestamp,
        };
      });
  }

  /** Answer once per burst of messages, never twice at the same time in one channel. */
  private schedule(guildId: string, channel: any) {
    const key = channel.id;
    const run = this.runs.get(key) ?? { running: false, pending: false };
    this.runs.set(key, run);
    if (run.running) {
      run.pending = true;
      return;
    }
    if (run.timer) clearTimeout(run.timer);
    run.timer = setTimeout(() => {
      run.timer = undefined;
      this.answer(guildId, channel, run).catch(async (err) => {
        log.error("Reply failed", { guild: guildId, channel: channel.id, error: String(err?.stack ?? err) });
        await this.notifyError(channel);
      });
    }, this.opts.debounceMs ?? 1500);
  }

  private async answer(guildId: string, channel: any, run: ChannelRun) {
    run.running = true;
    try {
      do {
        run.pending = false;
        if (!(await this.gatekeeper.allowed(guildId))) return; // revoked meanwhile
        const parentId = channel.isThread?.() ? channel.parentId : null;
        const found = await this.service.assignmentFor(guildId, channel.id, parentId);
        if (!found) return;
        const hook = await this.webhookFor(channel);
        if (!hook) {
          log.warn("Channel cannot host webhooks; skipping", { guild: guildId, channel: channel.id });
          return;
        }
        await channel.sendTyping().catch(() => undefined);
        // The typing indicator lasts ~10s; keep it up while the CLI thinks.
        const typing = setInterval(() => channel.sendTyping().catch(() => undefined), 8000);
        let outcome;
        try {
          const lines = await this.recentLines(channel, hook.webhook.id, found.character);
          outcome = await this.service.reply(guildId, channel.id, found.character, lines);
        } finally {
          clearInterval(typing);
        }
        if (outcome.kind === "error") {
          log.error("Reply failed", {
            guild: guildId,
            channel: channel.id,
            character: found.character.id,
            reason: outcome.reason,
            ...(outcome.details ?? {}),
          });
          await this.notifyError(channel);
          continue;
        }
        if (outcome.kind === "skip") continue;
        log.info("Replied", {
          guild: guildId,
          channel: channel.id,
          character: found.character.id,
          contextTokens: outcome.contextTokens,
          recapped: outcome.recapped,
          rewritten: outcome.rewritten ?? undefined,
        });
        for (const part of splitForDiscord(outcome.body)) {
          await hook.webhook.send({
            content: part,
            username: safeWebhookName(outcome.character.name),
            avatarURL: outcome.character.avatarUrl,
            threadId: hook.threadId,
            allowedMentions: { parse: [] },
          });
        }
      } while (run.pending);
    } finally {
      run.running = false;
    }
  }

  /** Post the generic error, at most once a minute per channel. */
  private async notifyError(channel: any) {
    const now = Date.now();
    if (now - (this.lastErrorNotice.get(channel.id) ?? 0) < ERROR_NOTICE_COOLDOWN_MS) return;
    this.lastErrorNotice.set(channel.id, now);
    await channel.send({ content: GENERIC_ERROR, allowedMentions: { parse: [] } }).catch(() => undefined);
  }

  private async recentLines(channel: any, webhookId: string, c: Character): Promise<ChatLine[]> {
    const fetched = await channel.messages.fetch({ limit: this.opts.historyLimit });
    const msgs = [...fetched.values()].sort((a: Message, b: Message) => a.createdTimestamp - b.createdTimestamp);
    return msgs
      .filter((m: Message) => m.content && m.author.id !== this.client.user?.id)
      .filter((m: Message) => !m.author.bot || !!m.webhookId)
      .map((m: Message) => {
        const fromCharacter = m.webhookId === webhookId && m.author.username === safeWebhookName(c.name);
        return {
          id: m.id,
          authorName: m.member?.displayName ?? m.author.displayName ?? m.author.username,
          content: m.content,
          fromCharacter,
        };
      });
  }
}

export { ChannelType };
