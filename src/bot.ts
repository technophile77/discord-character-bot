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

export interface BotOptions {
  token: string;
  historyLimit: number;
  devGuildId?: string;
  /** How long to wait after a message before answering, so bursts and proxy bots settle. */
  debounceMs?: number;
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
  private commands: CommandHandler;

  constructor(
    private service: CharacterService,
    private opts: BotOptions,
  ) {
    this.client = new Client({
      intents: [GatewayIntentBits.Guilds, GatewayIntentBits.GuildMessages, GatewayIntentBits.MessageContent],
      partials: [Partials.Channel],
    });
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
      console.log(`Logged in as ${c.user.tag}`);
      const rest = new REST().setToken(this.opts.token);
      const route = this.opts.devGuildId
        ? Routes.applicationGuildCommands(c.application.id, this.opts.devGuildId)
        : Routes.applicationCommands(c.application.id);
      await rest.put(route, { body: commandData });
      console.log(`Registered slash commands ${this.opts.devGuildId ? `in guild ${this.opts.devGuildId}` : "globally"}`);
    });

    this.client.on(Events.InteractionCreate, async (i) => {
      try {
        if (i.isAutocomplete()) await this.commands.autocomplete(i);
        else if (i.isChatInputCommand()) await this.commands.command(i);
        else if (i.isModalSubmit()) await this.commands.modal(i);
      } catch (err) {
        console.error("Interaction failed", err);
      }
    });

    this.client.on(Events.MessageCreate, (m) => {
      this.onMessage(m).catch((err) => console.error("Message handling failed", err));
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

    const parentId = m.channel.isThread() ? m.channel.parentId : null;
    const found = await this.service.assignmentFor(m.guildId, m.channelId, parentId);
    if (!found) return;
    const hook = m.webhookId || m.reference ? await this.webhookFor(m.channel).catch(() => null) : null;
    if (hook && m.webhookId === hook.webhook.id) return; // our own character posts
    if (!(await this.triggers(m, found.assignment.trigger, found.character, hook?.webhook.id))) return;

    this.schedule(m.guildId, m.channel);
  }

  private async triggers(m: Message, trigger: TriggerMode, c: Character, ownWebhookId?: string): Promise<boolean> {
    if (trigger === "all") return true;
    if (this.client.user && m.mentions.users.has(this.client.user.id)) return true;
    if (mentionsName(m.content, c.name)) return true;
    if (m.reference?.messageId && ownWebhookId) {
      try {
        const ref = await m.fetchReference();
        if (ref.webhookId === ownWebhookId) return true;
      } catch {
        /* referenced message gone */
      }
    }
    return false;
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
      this.answer(guildId, channel, run).catch((err) => console.error("Reply failed", err));
    }, this.opts.debounceMs ?? 1500);
  }

  private async answer(guildId: string, channel: any, run: ChannelRun) {
    run.running = true;
    try {
      do {
        run.pending = false;
        const parentId = channel.isThread?.() ? channel.parentId : null;
        const found = await this.service.assignmentFor(guildId, channel.id, parentId);
        if (!found) return;
        const hook = await this.webhookFor(channel);
        if (!hook) {
          console.warn(`Channel ${channel.id} cannot host webhooks; skipping`);
          return;
        }
        await channel.sendTyping().catch(() => undefined);
        const lines = await this.recentLines(channel, hook.webhook.id, found.character);
        const outcome = await this.service.reply(guildId, channel.id, found.character, lines);
        if (outcome.kind === "error") {
          console.error(`Reply in ${channel.id} failed: ${outcome.reason}`);
          continue;
        }
        if (outcome.kind === "skip") continue;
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

  private async recentLines(channel: any, webhookId: string, c: Character): Promise<ChatLine[]> {
    const fetched = await channel.messages.fetch({ limit: this.opts.historyLimit });
    const msgs = [...fetched.values()].sort((a: Message, b: Message) => a.createdTimestamp - b.createdTimestamp);
    return msgs
      .filter((m: Message) => m.content && m.author.id !== this.client.user?.id)
      .filter((m: Message) => !m.author.bot || !!m.webhookId)
      .map((m: Message) => {
        const fromCharacter = m.webhookId === webhookId && m.author.username === safeWebhookName(c.name);
        return {
          authorName: m.member?.displayName ?? m.author.displayName ?? m.author.username,
          content: m.content,
          fromCharacter,
        };
      });
  }
}

export { ChannelType };
