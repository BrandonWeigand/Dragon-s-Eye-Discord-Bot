/**
 * @file projects/admin-commands/announcementConfirm.discord-event.js
 * @summary Discord event handler with `name`, `execute`, and optional `once` exports.
 * @description Maintained source file in the DiscordBot v2 CommonJS application.
 */

const {
    EmbedBuilder,
    Events,
    MessageFlags,
    PermissionFlagsBits
} = require('discord.js');
const adminService = require('./services/AdminService');
const logger = require('../../utils/logger');
const { hydrateInteractionState } = require('../../utils/google/guildState');

/**
 * Handles confirmation and cancellation controls for announcement previews.
 */
class AnnouncementConfirmationEvent {
/**
 * Initializes a new instance.
 */
    constructor(service = adminService) {
        this.name = Events.InteractionCreate;
        this.service = service;
    }

    /**
     * Route the Discord interaction to its announcement action.
     * @param {import('discord.js').Interaction} interaction - Discord interaction.
     * @returns {Promise<void>}
     */
    async execute(interaction) {
        try {
            if (interaction.isButton?.() && interaction.customId?.startsWith('adminCommands:announce_')) {
                await hydrateInteractionState(interaction);
            }
            await this.handleButton(interaction);
        } catch (error) {
            if (error.code === 'SHEETS_STATE_UNAVAILABLE') return;
            logger.error('Announcement interaction handler failed', {
                guildId: interaction.guildId,
                userId: interaction.user?.id,
                error: error.message
            });
            throw error;
        }
    }

/**
 * Executes handleButton.
 * @returns {*|Promise<*>} Operation result.
 */
    async handleButton(interaction) {
        if (!interaction.isButton() || !interaction.customId.startsWith('adminCommands:announce_')) return;
        const [namespace, action, guildId, draftId] = interaction.customId.split(':');
        if (namespace !== 'adminCommands' || !['announce_confirm', 'announce_cancel'].includes(action) ||
            guildId !== interaction.guildId || !draftId || !interaction.guild) {
            await interaction.reply({ content: 'This announcement action is invalid or expired.', flags: MessageFlags.Ephemeral });
            return;
        }

        const authorized = this.service.hasAccess(
            interaction.guildId,
            interaction.user.id,
            'moderator',
            interaction.guild.ownerId
        );
        if (!authorized) {
            await interaction.reply({ content: 'You do not have permission to manage this announcement.', flags: MessageFlags.Ephemeral });
            return;
        }

        await interaction.deferUpdate();
        if (action === 'announce_cancel') {
            const cancelled = await this.service.cancelDraft(interaction.guildId, draftId, interaction.user.id);
            await interaction.editReply({
                content: cancelled ? 'Announcement cancelled.' : 'This announcement preview has expired or is no longer available.',
                embeds: [],
                components: []
            });
            return;
        }

        const draft = await this.service.claimDraft(interaction.guildId, draftId, interaction.user.id);
        if (!draft) {
            await interaction.editReply({
                content: 'This announcement preview has expired or is already being processed.',
                embeds: [],
                components: []
            });
            return;
        }

        try {
            const state = this.service.getState(interaction.guildId);
            const channel = await interaction.guild.channels.fetch(draft.channelId);
            const role = draft.pingRoleId ? await interaction.guild.roles.fetch(draft.pingRoleId) : null;
            const permissions = channel?.permissionsFor?.(interaction.guild.members.me);
            if (!channel?.isTextBased?.() || !channel.send ||
                (draft.pingRoleId && !role) ||
                !permissions?.has(PermissionFlagsBits.SendMessages) ||
                !permissions.has(PermissionFlagsBits.EmbedLinks) ||
                (role && !role.mentionable && !permissions.has(PermissionFlagsBits.MentionEveryone))) {
                throw new Error('The bot no longer has the required channel permissions.');
            }

            const embed = new EmbedBuilder()
                .setColor(parseInt(state.config.embedColor.replace('#', ''), 16))
                .setTitle(draft.title)
                .setDescription(draft.body)
                .setFooter({ text: `Announcement by ${interaction.user.tag}` })
                .setTimestamp();
            const message = await channel.send({
                content: role ? `<@&${role.id}>` : undefined,
                embeds: [embed],
                allowedMentions: { parse: [], roles: role ? [role.id] : [] }
            });
            const announcement = await this.service.completeAnnouncement(
                interaction.guildId,
                draft.draftId,
                interaction.user.id,
                message.id
            );
            await interaction.editReply({
                content: `Announcement published in <#${channel.id}>: ${message.url}`,
                embeds: [],
                components: []
            });
            return announcement;
        } catch (error) {
            logger.error('Announcement confirmation failed', {
                guildId: interaction.guildId,
                draftId,
                error: error.message
            });
            try {
                await this.service.releaseDraft(interaction.guildId, draftId);
            } catch (releaseError) {
                logger.error('Unable to release failed announcement draft', {
                    guildId: interaction.guildId,
                    draftId,
                    error: releaseError.message
                });
                throw releaseError;
            }
            await interaction.editReply({
                content: `Could not publish the announcement: ${error.message}`
            });
        }
    }
}

module.exports = new AnnouncementConfirmationEvent();
