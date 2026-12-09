import {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonInteraction,
  ButtonStyle,
  ChatInputCommandInteraction,
  Client,
  Guild,
  PermissionFlagsBits,
  SlashCommandBuilder,
  Team,
  User,
} from "discord.js";
import { Approvals } from "./approvals.js";
import { log } from "./log.js";

export const NOT_AUTHORIZED =
  "This bot only runs on servers its operator has approved. A request has been sent; it will start working here once approved.";

export const adminCommandData = new SlashCommandBuilder()
  .setName("botadmin")
  .setDescription("Bot operator only: approve or revoke servers")
  .setDefaultMemberPermissions(PermissionFlagsBits.Administrator)
  .setDMPermission(true)
  .addSubcommand((s) => s.setName("list").setDescription("List approved, pending and denied servers"))
  .addSubcommand((s) =>
    s
      .setName("approve")
      .setDescription("Approve a server")
      .addStringOption((o) => o.setName("server_id").setDescription("Server ID").setRequired(true)),
  )
  .addSubcommand((s) =>
    s
      .setName("revoke")
      .setDescription("Revoke a server's approval and leave it")
      .addStringOption((o) => o.setName("server_id").setDescription("Server ID").setRequired(true)),
  )
  .toJSON();

/**
 * Keeps the bot inactive on any server the operator has not approved.
 * When the bot joins a server, the operator gets a DM with Approve / Deny buttons,
 * and the server gets a short notice. Denied servers are left.
 */
export class Gatekeeper {
  private ownerId: string | null;

  constructor(
    private client: Client,
    readonly approvals: Approvals,
    ownerId?: string,
  ) {
    this.ownerId = ownerId ?? null;
  }

  /** Call once the client is ready: works out the owner and checks every current server. */
  async init() {
    if (!this.ownerId) {
      const app = await this.client.application!.fetch();
      const owner = app.owner;
      this.ownerId = owner instanceof Team ? owner.ownerId : owner instanceof User ? owner.id : null;
    }
    if (!this.ownerId) log.warn("Could not work out the bot owner; set BOT_OWNER_ID in .env to approve servers");
    else log.info("Server approvals go to the bot owner", { ownerId: this.ownerId });
    for (const guild of this.client.guilds.cache.values()) await this.onJoin(guild);
  }

  isOwner(userId: string) {
    return !!this.ownerId && userId === this.ownerId;
  }

  allowed(guildId: string | null | undefined) {
    return guildId ? this.approvals.isApproved(guildId) : Promise.resolve(true);
  }

  async onJoin(guild: Guild) {
    if (await this.approvals.isApproved(guild.id)) return;
    const list = await this.approvals.list();
    if (list.denied[guild.id]) {
      log.info("Leaving a denied server that added the bot again", { guild: guild.id, name: guild.name });
      await this.notice(guild, "This bot's operator has not authorized it for this server, so it is leaving.");
      await guild.leave().catch(() => undefined);
      return;
    }
    const isNew = await this.approvals.request(guild.id, guild.name);
    if (!isNew) return;
    log.info("Approval requested", { guild: guild.id, name: guild.name, members: guild.memberCount });
    await this.notice(guild, NOT_AUTHORIZED);
    await this.dmOwner(guild);
  }

  async onLeave(guildId: string) {
    await this.approvals.forgetPending(guildId);
  }

  private async dmOwner(guild: Guild) {
    if (!this.ownerId) return;
    try {
      const owner = await this.client.users.fetch(this.ownerId);
      const inviter = await guild.fetchOwner().then((m) => m.user.tag).catch(() => "unknown");
      await owner.send({
        content:
          `**${guild.name}** (\`${guild.id}\`) added the bot.\n` +
          `Members: ${guild.memberCount}. Server owner: ${inviter}.\n` +
          `It stays inactive there until you approve it.`,
        components: [
          new ActionRowBuilder<ButtonBuilder>().addComponents(
            new ButtonBuilder().setCustomId(`approval:approve:${guild.id}`).setLabel("Approve").setStyle(ButtonStyle.Success),
            new ButtonBuilder().setCustomId(`approval:deny:${guild.id}`).setLabel("Deny and leave").setStyle(ButtonStyle.Danger),
          ),
        ],
      });
    } catch (err: any) {
      log.warn("Could not DM the owner about a new server; use /botadmin approve", {
        guild: guild.id,
        error: String(err?.message ?? err),
      });
    }
  }

  /** Post a short notice where the server will see it, if the bot is allowed to. */
  private async notice(guild: Guild, content: string) {
    const me = guild.members.me;
    const candidates = [guild.systemChannel, ...guild.channels.cache.values()].filter(Boolean) as any[];
    for (const ch of candidates) {
      if (!ch?.isTextBased?.() || ch.isThread?.() || !("send" in ch)) continue;
      const perms = me ? ch.permissionsFor(me) : null;
      if (perms && !perms.has([PermissionFlagsBits.ViewChannel, PermissionFlagsBits.SendMessages])) continue;
      try {
        await ch.send({ content, allowedMentions: { parse: [] } });
        return;
      } catch {
        /* try the next channel */
      }
    }
  }

  async onButton(i: ButtonInteraction) {
    const [, action, guildId] = i.customId.split(":");
    if (!this.isOwner(i.user.id)) return i.reply({ content: "Only the bot's operator can do that.", ephemeral: true });
    const guild = this.client.guilds.cache.get(guildId);
    if (action === "approve") {
      await this.approve(guildId, i.user.id);
      await i.update({ content: `${i.message.content}\n\n✅ Approved.`, components: [] });
    } else if (action === "deny") {
      await this.revoke(guildId, i.user.id, "denied");
      await i.update({ content: `${i.message.content}\n\n⛔ Denied${guild ? " and left the server" : ""}.`, components: [] });
    }
  }

  async onCommand(i: ChatInputCommandInteraction) {
    if (!this.isOwner(i.user.id)) return i.reply({ content: "Only the bot's operator can use this.", ephemeral: true });
    const sub = i.options.getSubcommand();
    if (sub === "list") {
      const d = await this.approvals.list();
      const fmt = (r: Record<string, { name: string }>) =>
        Object.entries(r).map(([id, g]) => `${g.name} (\`${id}\`)`).join(", ") || "none";
      return i.reply({
        content: `**Approved:** ${fmt(d.approved)}\n**Pending:** ${fmt(d.pending)}\n**Denied:** ${fmt(d.denied)}`.slice(0, 1900),
        ephemeral: true,
      });
    }
    const guildId = i.options.getString("server_id", true).trim();
    if (!/^\d{15,22}$/.test(guildId)) return i.reply({ content: "That doesn't look like a server ID.", ephemeral: true });
    if (sub === "approve") {
      const rec = await this.approve(guildId, i.user.id);
      return i.reply({ content: `Approved **${rec.name}**.`, ephemeral: true });
    }
    if (sub === "revoke") {
      const was = await this.revoke(guildId, i.user.id, "revoked");
      return i.reply({ content: `Revoked (was ${was}) and left the server if the bot was in it.`, ephemeral: true });
    }
  }

  private async approve(guildId: string, by: string) {
    const guild = this.client.guilds.cache.get(guildId);
    const rec = await this.approvals.approve(guildId, by, guild?.name);
    log.info("Server approved", { guild: guildId, name: rec.name });
    if (guild) await this.notice(guild, "✅ This server is now approved. Admins can set up characters with `/character` and `/channel`.");
    return rec;
  }

  private async revoke(guildId: string, by: string, verb: string) {
    const guild = this.client.guilds.cache.get(guildId);
    const was = await this.approvals.deny(guildId, by, guild?.name);
    log.info(`Server ${verb}`, { guild: guildId, was });
    if (guild) {
      await this.notice(guild, "This bot's operator has not authorized it for this server, so it is leaving.");
      await guild.leave().catch(() => undefined);
    }
    return was;
  }
}
