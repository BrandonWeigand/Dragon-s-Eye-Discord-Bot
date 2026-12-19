/**
 * @file projects/admin-commands/admin.discord-command.js
 * @summary Discord slash-command module with `data` and `execute` exports for the bot loader.
 * @description Maintained source file in the DiscordBot v2 CommonJS application.
 */

const {
    ActionRowBuilder,
    ButtonBuilder,
    ButtonStyle,
    ChannelType,
    EmbedBuilder,
    MessageFlags,
    PermissionFlagsBits,
    SlashCommandBuilder
} = require('discord.js');
const adminService = require('./services/AdminService');
const sheetsStateMirror = require('../../utils/google/sheets');
const googleOAuth = require('../../utils/google/oauth');
const googleCalendar = require('../../utils/google/calendar');

const data = new SlashCommandBuilder()
    .setName('admin')
    .setDescription('Administrative tools for this server.')
    .addSubcommand(subcommand => subcommand
        .setName('ping')
        .setDescription('Check bot latency and health.')
        .addBooleanOption(option => option
            .setName('ephemeral')
            .setDescription('Only show the result to you (default: true).')
            .setRequired(false)))
    .addSubcommand(subcommand => subcommand
        .setName('announcement')
        .setDescription('Preview and publish a server announcement.')
        .addStringOption(option => option.setName('title').setDescription('Announcement title.').setMaxLength(256).setRequired(true))
        .addStringOption(option => option.setName('message').setDescription('Announcement message.').setMaxLength(4000).setRequired(true))
        .addChannelOption(option => option
            .setName('channel')
            .setDescription('Target channel (defaults to the configured channel).')
            .addChannelTypes(ChannelType.GuildText, ChannelType.GuildAnnouncement)
            .setRequired(false))
        .addRoleOption(option => option.setName('ping_role').setDescription('Optional role to mention.').setRequired(false))
        .addBooleanOption(option => option
            .setName('preview')
            .setDescription('Require confirmation before publishing (default: true).')
            .setRequired(false)))
    .addSubcommandGroup(group => group
        .setName('access')
        .setDescription('Manage administrative access.')
        .addSubcommand(subcommand => subcommand
            .setName('add')
            .setDescription('Grant or update a user’s access.')
            .addUserOption(option => option.setName('user').setDescription('User to grant access to.').setRequired(true))
            .addStringOption(option => option
                .setName('level')
                .setDescription('Access level.')
                .addChoices({ name: 'Moderator', value: 'moderator' }, { name: 'Admin', value: 'admin' })
                .setRequired(true))
            .addStringOption(option => option.setName('notes').setDescription('Optional note.').setMaxLength(500).setRequired(false)))
        .addSubcommand(subcommand => subcommand
            .setName('remove')
            .setDescription('Remove a user’s configured access.')
            .addUserOption(option => option.setName('user').setDescription('User to remove.').setRequired(true)))
        .addSubcommand(subcommand => subcommand
            .setName('list')
            .setDescription('List users with configured access.')))
    .addSubcommand(subcommand => subcommand
        .setName('setup')
        .setDescription('Configure announcement defaults and this server’s Google Sheets mirror.')
        .addChannelOption(option => option
            .setName('default_channel')
            .setDescription('Default announcement channel.')
            .addChannelTypes(ChannelType.GuildText, ChannelType.GuildAnnouncement)
            .setRequired(false))
        .addStringOption(option => option.setName('embed_color').setDescription('Hex color such as #5865F2.').setMaxLength(7).setRequired(false))
        .addStringOption(option => option
            .setName('google_sheet_url')
            .setDescription('Google Sheets share link for this server’s persistent state.')
            .setMaxLength(2000)
            .setRequired(false)))
    .addSubcommand(subcommand => subcommand
        .setName('google-auth')
        .setDescription('Manage this server’s Google connection.')
        .addStringOption(option => option
            .setName('action')
            .setDescription('Connect, check status, or forget the saved connection.')
            .addChoices(
                { name: 'Connect Google', value: 'connect' },
                { name: 'Check status', value: 'status' },
                { name: 'Forget saved connection', value: 'disconnect' }
            )
            .setRequired(true)))
    .addSubcommand(subcommand => subcommand
        .setName('data-sync')
        .setDescription('Push or pull this server’s state to or from its Google Sheet.')
        .addStringOption(option => option
            .setName('direction')
            .setDescription('Pull replaces local data from table tabs; push writes local data into table tabs.')
            .addChoices(
                { name: 'Pull from Google Sheets', value: 'pull' },
                { name: 'Push to Google Sheets', value: 'push' }
            )
            .setRequired(true)))
    .addSubcommand(subcommand => subcommand
        .setName('sync')
        .setDescription('Validate and refresh this server’s local admin data.'));

/**
 * Implements isAuthorized.
 * @returns {*} Operation result.
 */
function isAuthorized(interaction, level, service = adminService) {
    return service.getAccessLevel(interaction.guildId, interaction.user.id, interaction.guild.ownerId) &&
        service.hasAccess(interaction.guildId, interaction.user.id, level, interaction.guild.ownerId);
}

/**
 * Implements deny.
 * @returns {*} Operation result.
 */
async function deny(interaction) {
    await interaction.reply({
        content: 'You do not have permission to use this administrative command.',
        flags: MessageFlags.Ephemeral
    });
}

/**
 * Implements hasAnnouncementPermissions.
 * @returns {*} Operation result.
 */
function hasAnnouncementPermissions(interaction, channel, pingRole) {
    if (!channel?.isTextBased?.() || !channel.send) return false;
    const botMember = interaction.guild.members.me;
    const permissions = channel.permissionsFor?.(botMember);
    if (!permissions?.has(PermissionFlagsBits.SendMessages) || !permissions.has(PermissionFlagsBits.EmbedLinks)) return false;
    return !pingRole || pingRole.mentionable || permissions.has(PermissionFlagsBits.MentionEveryone);
}

/**
 * Implements publish.
 * @returns {*} Operation result.
 */
async function publish(interaction, draft, color, service = adminService) {
    const channel = await interaction.guild.channels.fetch(draft.channelId);
    const role = draft.pingRoleId ? await interaction.guild.roles.fetch(draft.pingRoleId) : null;
    if (draft.pingRoleId && !role) throw new Error('The selected announcement role no longer exists.');
    if (!hasAnnouncementPermissions(interaction, channel, role)) {
        throw new Error('The bot needs permission to send embeds in that channel and mention the selected role.');
    }

    const embed = new EmbedBuilder()
        .setColor(parseInt(color.replace('#', ''), 16))
        .setTitle(draft.title)
        .setDescription(draft.body)
        .setFooter({ text: `Announcement by ${interaction.user.tag}` })
        .setTimestamp();
    const message = await channel.send({
        content: role ? `<@&${role.id}>` : undefined,
        embeds: [embed],
        allowedMentions: { parse: [], roles: role ? [role.id] : [] }
    });
    const announcement = await service.completeAnnouncement(
        interaction.guildId, draft.draftId, interaction.user.id, message.id
    );
    return { channel, message, announcement };
}

module.exports = {
    data,
/**
 * Executes execute.
 * @returns {*|Promise<*>} Operation result.
 */
    async execute(interaction) {
        const service = module.exports.service || adminService;
        if (!interaction.inGuild() || !interaction.guildId) {
            await interaction.reply({ content: 'This command can only be used in a server.', flags: MessageFlags.Ephemeral });
            return;
        }

        const group = interaction.options.getSubcommandGroup(false);
        const subcommand = interaction.options.getSubcommand();
        if (subcommand === 'google-auth') {
            if (interaction.user.id !== interaction.guild.ownerId) {
                await interaction.reply({
                    content: 'Only this server’s owner can connect its Google account.',
                    flags: MessageFlags.Ephemeral
                });
                return;
            }
            const action = interaction.options.getString('action', true);
            if (action === 'status') {
                const status = googleOAuth.getStatus(interaction.guildId);
                let statusText = {
                    connected: 'This server has a saved Google OAuth connection.',
                    reconnect_required: 'The saved Google token is unreadable or incomplete. Choose **Connect Google** to reconnect.',
                    host_managed: 'A host-managed Google identity is configured. This is shared across servers, not a per-server Google account.',
                    not_connected: 'This server has no saved Google connection. Choose **Connect Google** to authorize it.'
                }[status];
                if (status === 'host_managed') {
                    try {
                        const identity = googleCalendar.getAuthIdentity(interaction.guildId);
                        if (identity.source === 'service_account') {
                            statusText = `The active Google identity is the host-managed service account \`${identity.email}\`. Share the source Calendar with this address (make changes to events) and share the server's Google Sheet as Editor. Alternatively, run \`/admin google-auth action:connect\` to use a Google account for this server.`;
                        } else {
                            statusText += ' Run `/admin google-auth action:connect` to use a Google account for this server instead.';
                        }
                    } catch (error) {
                        statusText = 'The host-managed Google identity is configured but invalid. Check the host Google authentication settings, or run `/admin google-auth action:connect` to connect this server.';
                    }
                }
                await interaction.reply({ content: statusText, flags: MessageFlags.Ephemeral });
                return;
            }
            if (action === 'disconnect') {
                try {
                    googleOAuth.forgetGuildAuthorization(interaction.guildId);
                    await interaction.reply({
                        content: 'Removed this server’s saved Google token. This does not revoke the app’s permission in Google; revoke it from your Google Account if you also want to withdraw that grant.',
                        flags: MessageFlags.Ephemeral
                    });
                } catch (error) {
                    await interaction.reply({
                        content: `Could not remove this server’s saved Google connection: ${error.message}`,
                        flags: MessageFlags.Ephemeral
                    });
                }
                return;
            }
            try {
                const authorizationUrl = googleOAuth.createAuthorizationUrl(
                    interaction.guildId,
                    interaction.user.id
                );
                await interaction.reply({
                    content: `Open this private Google sign-in link in your browser to connect Google for this server. It expires in 10 minutes:\n${authorizationUrl}`,
                    flags: MessageFlags.Ephemeral
                });
            } catch (error) {
                await interaction.reply({
                    content: `Google authorization could not be started: ${error.message}`,
                    flags: MessageFlags.Ephemeral
                });
            }
            return;
        }
        const requiredLevel = subcommand === 'ping' || subcommand === 'announcement' ? 'moderator' : 'admin';
        if (!isAuthorized(interaction, requiredLevel, service)) {
            await deny(interaction);
            return;
        }

        if (subcommand === 'ping') {
            const ephemeral = interaction.options.getBoolean('ephemeral') ?? true;
            await interaction.deferReply(ephemeral ? { flags: MessageFlags.Ephemeral } : {});
            const elapsedMs = Math.max(0, Date.now() - interaction.createdTimestamp);
            const websocketPing = interaction.client.ws.ping;
            await service.recordPing(interaction.guildId, interaction.user.id, { elapsedMs, websocketPing });
            const storageLabel = service.getState(interaction.guildId).config.googleSheetId
                ? 'Google Sheets'
                : 'Local storage';
            await interaction.editReply(
                `🏓 Admin Commands active. Roundtrip latency: **${elapsedMs}ms**. ` +
                `Websocket ping: **${websocketPing}ms**. ${storageLabel}: **healthy**.`
            );
            return;
        }

        if (group === 'access') {
            const target = interaction.options.getUser('user');
            if (subcommand === 'add') {
                const entry = await service.addAccess(
                    interaction.guildId,
                    interaction.user.id,
                    target.id,
                    interaction.options.getString('level', true),
                    interaction.options.getString('notes') || ''
                );
                await interaction.reply({
                    content: `Granted **${entry.level}** access to <@${entry.userId}>.`,
                    flags: MessageFlags.Ephemeral
                });
            } else if (subcommand === 'remove') {
                const removed = await service.removeAccess(interaction.guildId, interaction.user.id, target.id);
                await interaction.reply({
                    content: removed ? `Removed configured access for <@${target.id}>.` : `<@${target.id}> has no configured access.`,
                    flags: MessageFlags.Ephemeral
                });
            } else {
                const entries = service.listAccess(interaction.guildId);
                const lines = entries.slice(0, 60).map(entry => `• <@${entry.userId}> — **${entry.level}**`);
                if (entries.length > lines.length) lines.push(`…and ${entries.length - lines.length} more.`);
                await interaction.reply({
                    embeds: [new EmbedBuilder()
                        .setTitle('Administrative access')
                        .setDescription(lines.join('\n').slice(0, 4000) || 'No users have been added. Guild owners and bootstrap admins retain access.')
                        .setColor(0x5865F2)],
                    flags: MessageFlags.Ephemeral
                });
            }
            return;
        }

        if (subcommand === 'setup') {
            const defaultChannel = interaction.options.getChannel('default_channel');
            const requestedColor = interaction.options.getString('embed_color');
            const sheetUrl = interaction.options.getString('google_sheet_url');
            let existing = service.getState(interaction.guildId).config;
            let googleSheetId = existing.googleSheetId || null;
            if (requestedColor && !/^#?[0-9a-f]{6}$/i.test(requestedColor)) {
                await interaction.reply({
                    content: 'Embed color must be a six-digit hex color.',
                    flags: MessageFlags.Ephemeral
                });
                return;
            }
            const sheets = module.exports.sheetsStateMirror || sheetsStateMirror;
            let mergedTabs = [];
            let restoredExistingSheet = false;
            if (sheetUrl) {
                try {
                    googleSheetId = sheets.parseSpreadsheetUrl(sheetUrl);
                } catch (error) {
                    await interaction.reply({
                        content: `Google Sheets setup failed: ${error.message}`,
                        flags: MessageFlags.Ephemeral
                    });
                    return;
                }
                await interaction.deferReply({ flags: MessageFlags.Ephemeral });
                try {
                    const setupResult = await sheets.setGuildSpreadsheetId(interaction.guildId, googleSheetId);
                    mergedTabs = setupResult?.mergedTabs || [];
                    if (await sheets.hasGuildData(interaction.guildId)) {
                        await sheets.pullGuildState(interaction.guildId);
                        restoredExistingSheet = true;
                        existing = service.getState(interaction.guildId).config;
                    }
                } catch (error) {
                    await interaction.editReply(`Google Sheets setup failed: ${error.message}`);
                    return;
                }
            }
            const config = await service.setup(interaction.guildId, interaction.user.id, {
                defaultChannelId: defaultChannel?.id || existing.defaultChannelId,
                embedColor: requestedColor || existing.embedColor,
                googleSheetId
            });
            if (sheetUrl) {
                await sheets.mirrorGuildState(interaction.guildId);
            }
            const reply = {
                content: `Admin commands configured. Default announcement channel: ${config.defaultChannelId ? `<#${config.defaultChannelId}>` : 'not set'}. Embed color: ${config.embedColor}. ` +
                    `Google Sheets: ${config.googleSheetId ? `[connected](https://docs.google.com/spreadsheets/d/${config.googleSheetId}/edit)` : 'not configured for this server'}.` +
                    (mergedTabs.length
                        ? ` Merged backup tab(s) into the current tables: ${mergedTabs.map(tab => `\`${tab.backupTitle}\``).join(', ')}.`
                        : '') +
                    (restoredExistingSheet
                        ? ' Restored this server’s existing Google Sheets state before syncing.'
                        : ''),
                flags: MessageFlags.Ephemeral
            };
            if (sheetUrl) await interaction.editReply({ content: reply.content });
            else await interaction.reply(reply);
            return;
        }

        if (subcommand === 'sync') {
            const result = await service.sync(interaction.guildId, interaction.user.id);
            await interaction.reply({
                content: `Admin data is synchronized. ${result.announcementCount} announcement(s), ${result.accessCount} access entr${result.accessCount === 1 ? 'y' : 'ies'}, ${result.expiredDraftsRemoved} expired draft(s) removed.`,
                flags: MessageFlags.Ephemeral
            });
            return;
        }

        if (subcommand === 'data-sync') {
            const direction = interaction.options.getString('direction', true);
            const sheets = module.exports.sheetsStateMirror || sheetsStateMirror;
            await interaction.deferReply({ flags: MessageFlags.Ephemeral });
            try {
                if (direction === 'pull') {
                    const result = await sheets.pullGuildState(interaction.guildId);
                    require('../WouldYouRather/services/service')
                        .refreshGuildPollTimers(interaction.guildId);
                    await interaction.editReply(
                        `Pulled ${result.fileCount} local state file(s) from Google Sheets. ` +
                        `${result.snapshotCount} project data set(s) imported; ${result.ignoredRowCount} row(s) for other servers ignored. ` +
                        'Imported data replaced its existing local version.'
                    );
                } else {
                    const result = await sheets.pushGuildState(interaction.guildId);
                    await interaction.editReply(
                        `Pushed ${result.snapshotCount} local project data set(s) to this server’s Google Sheets tables.`
                    );
                }
            } catch (error) {
                await interaction.editReply(`Google Sheets data sync failed: ${error.message}`);
            }
            return;
        }

        const config = service.getState(interaction.guildId).config;
        const channel = interaction.options.getChannel('channel') ||
            (config.defaultChannelId ? await interaction.guild.channels.fetch(config.defaultChannelId).catch(() => null) : null);
        const pingRole = interaction.options.getRole('ping_role');
        if (!channel) {
            await interaction.reply({
                content: 'Choose an announcement channel or ask an admin to configure one with `/admin setup`.',
                flags: MessageFlags.Ephemeral
            });
            return;
        }
        if (!hasAnnouncementPermissions(interaction, channel, pingRole)) {
            await interaction.reply({
                content: 'The bot needs permission to send embeds in that channel and mention the selected role.',
                flags: MessageFlags.Ephemeral
            });
            return;
        }

        const draft = await service.createDraft(interaction.guildId, interaction.user.id, {
            channelId: channel.id,
            title: interaction.options.getString('title', true),
            body: interaction.options.getString('message', true),
            pingRoleId: pingRole?.id || null
        });
        const preview = interaction.options.getBoolean('preview') ?? true;
        if (!preview) {
            if (!await service.claimDraft(interaction.guildId, draft.draftId, interaction.user.id)) {
                throw new Error('Could not reserve this announcement draft.');
            }
            try {
                const result = await publish(interaction, draft, config.embedColor, service);
                await interaction.reply({
                    content: `Announcement published in <#${result.channel.id}>: ${result.message.url}`,
                    flags: MessageFlags.Ephemeral
                });
            } catch (error) {
                await service.releaseDraft(interaction.guildId, draft.draftId);
                await service.cancelDraft(interaction.guildId, draft.draftId, interaction.user.id);
                throw error;
            }
            return;
        }

        const embed = new EmbedBuilder()
            .setColor(parseInt(config.embedColor.replace('#', ''), 16))
            .setTitle(draft.title)
            .setDescription(draft.body)
            .addFields(
                { name: 'Channel', value: `<#${channel.id}>`, inline: true },
                { name: 'Role mention', value: pingRole ? `<@&${pingRole.id}>` : 'None', inline: true }
            )
            .setFooter({ text: 'This preview expires in 10 minutes.' });
        const buttons = new ActionRowBuilder().addComponents(
            new ButtonBuilder()
                .setCustomId(`adminCommands:announce_confirm:${interaction.guildId}:${draft.draftId}`)
                .setLabel('Confirm and publish')
                .setStyle(ButtonStyle.Success),
            new ButtonBuilder()
                .setCustomId(`adminCommands:announce_cancel:${interaction.guildId}:${draft.draftId}`)
                .setLabel('Cancel')
                .setStyle(ButtonStyle.Secondary)
        );
        await interaction.reply({ embeds: [embed], components: [buttons], flags: MessageFlags.Ephemeral });
    }
};

module.exports.service = adminService;
module.exports.sheetsStateMirror = sheetsStateMirror;
