/**
 * @file projects/skillTree/events/interactionCreate.discord-event.js
 * @summary Discord event handler with `name`, `execute`, and optional `once` exports.
 * @description Maintained source file in the DiscordBot v2 CommonJS application.
 */

const {
    ActionRowBuilder,
    ButtonBuilder,
    ButtonStyle,
    EmbedBuilder,
    Events,
    MessageFlags
} = require('discord.js');
const ProgressionService = require('../services/ProgressionService');
const SkillTreeAccess = require('../SkillTreeAccess');
const logger = require('../../../utils/logger');
const { hydrateInteractionState, runGuildInteraction } = require('../../../utils/google/guildState');

const service = new ProgressionService();
const access = new SkillTreeAccess(service);

/**
 * SkillTreeInteractionHandler application class.
 */
class SkillTreeInteractionHandler {
/**
 * Executes execute.
 * @returns {*|Promise<*>} Operation result.
 */
    async execute(interaction) {
        if (!interaction.customId?.startsWith('skillTree:')) return;
        if (interaction.isButton()) {
            await this.handleReview(interaction);
        } else if (interaction.isStringSelectMenu()) {
            await this.handleInspection(interaction);
        }
    }

/**
 * Executes handleInspection.
 * @returns {*|Promise<*>} Operation result.
 */
    async handleInspection(interaction) {
        const [, action, ownerId, targetId] = interaction.customId.split(':');
        if (action !== 'inspect' || interaction.user.id !== ownerId) {
            await interaction.reply({
                content: 'This Skill Tree control belongs to another user. Run `/tree` to create your own.',
                flags: MessageFlags.Ephemeral
            });
            return;
        }
        if (!await access.requireAccess(interaction, 'user')) return;

        const achievementId = interaction.values[0];
        const progress = (await service.getUserProgress(interaction.guildId, targetId))
            .find(item => item.achievement_id === achievementId);
        if (!progress) {
            await interaction.reply({
                content: 'That achievement is no longer available.',
                flags: MessageFlags.Ephemeral
            });
            return;
        }

        const data = service.readGuild(interaction.guildId);
        const progressRows = await service.getUserProgress(interaction.guildId, targetId);
        const dependencies = progress.prerequisites.map(prerequisiteId => {
            const prerequisite = data.achievements.find(item => item.achievement_id === prerequisiteId);
            const prerequisiteProgress = progressRows.find(item => item.achievement_id === prerequisiteId);
            return `${prerequisiteProgress?.status === 'completed' ? '✅' : '🔒'} ${prerequisite?.title || prerequisiteId}`;
        });
        const details = [
            `**Status:** ${progress.status.replace('_', ' ')}`,
            `**EXP:** ${progress.current_exp}/${progress.achievement.goal_exp}`,
            `**Category:** ${progress.achievement.category || 'Uncategorized'}`,
            `**Prerequisites:** ${dependencies.join(', ') || 'None'}`,
            `**Role:** ${progress.achievement.role_id ? `<@&${progress.achievement.role_id}> (assigned when completed)` : 'Created when first unlocked'}`
        ];
        await interaction.reply({
            embeds: [new EmbedBuilder()
                .setColor(0x5865f2)
                .setTitle(progress.achievement.title)
                .setDescription(progress.achievement.description || 'No description provided.')
                .addFields({ name: 'Progress', value: details.join('\n') })],
            flags: MessageFlags.Ephemeral
        });
    }

/**
 * Executes handleReview.
 * @returns {*|Promise<*>} Operation result.
 */
    async handleReview(interaction) {
        const [, action, decision, recommendationId] = interaction.customId.split(':');
        if (action !== 'review' || !['approve', 'reject'].includes(decision)) return;
        if (!await access.requireAccess(interaction, 'moderator')) return;

        const data = service.readGuild(interaction.guildId);
        if (interaction.channelId !== data.config.mod_channel_id) {
            await interaction.reply({
                content: 'EXP recommendations can only be reviewed in the configured moderation channel.',
                flags: MessageFlags.Ephemeral
            });
            return;
        }

        const recommendation = data.exp_recommendations.find(item => item.rec_id === recommendationId);
        if (!recommendation || recommendation.status !== 'pending') {
            await interaction.reply({
                content: 'This EXP recommendation has already been resolved or is no longer available.',
                flags: MessageFlags.Ephemeral
            });
            return;
        }

        const approved = decision === 'approve';
        await interaction.deferUpdate();
        const result = await service.resolveRecommendation(
            interaction.guildId,
            interaction.user.id,
            recommendationId,
            approved
        );
        let roleFailures = [];
        if (approved) {
            try {
                const member = await interaction.guild.members.fetch(recommendation.target_discord_id);
                roleFailures = await service.syncMemberRoles(interaction.guild, member, result.result.changes);
            } catch (error) {
                logger.error('EXP was approved, but the member role could not be synchronized', {
                    guildId: interaction.guildId,
                    userId: recommendation.target_discord_id,
                    error: error.message
                });
                roleFailures = [{ achievement: 'Member roles', error: error.message }];
            }
        }

        const originalEmbed = interaction.message.embeds[0];
        const resolvedEmbed = originalEmbed
            ? EmbedBuilder.from(originalEmbed)
                .setColor(approved ? 0x43b581 : 0x747f8d)
                .setFooter({ text: `${approved ? 'Approved' : 'Rejected'} by ${interaction.user.tag}` })
            : new EmbedBuilder()
                .setColor(approved ? 0x43b581 : 0x747f8d)
                .setTitle(`EXP recommendation ${approved ? 'approved' : 'rejected'}`);
        await interaction.editReply({
            embeds: [resolvedEmbed],
            components: [new ActionRowBuilder().addComponents(
                new ButtonBuilder()
                    .setCustomId(`skillTree:review:approve:${recommendationId}`)
                    .setLabel('Approve')
                    .setStyle(ButtonStyle.Success)
                    .setDisabled(true),
                new ButtonBuilder()
                    .setCustomId(`skillTree:review:reject:${recommendationId}`)
                    .setLabel('Reject')
                    .setStyle(ButtonStyle.Danger)
                    .setDisabled(true)
            )]
        });
        if (roleFailures.length) {
            await interaction.followUp({
                content: `EXP was recorded, but role synchronization failed for ${roleFailures.map(item => item.achievement).join(', ')}. Check the bot’s Manage Roles permission and role order.`,
                flags: MessageFlags.Ephemeral
            });
        }
    }
}

const handler = new SkillTreeInteractionHandler();

module.exports = {
    name: Events.InteractionCreate,
/**
 * Executes execute.
 * @returns {*|Promise<*>} Operation result.
 */
    async execute(interaction) {
        return runGuildInteraction(interaction, async () => {
            try {
                await hydrateInteractionState(interaction);
                await handler.execute(interaction);
            } catch (error) {
                if (error.code === 'SHEETS_STATE_UNAVAILABLE') return;
                logger.error('Skill Tree interaction failed', {
                    customId: interaction.customId,
                    guildId: interaction.guildId,
                    userId: interaction.user?.id,
                    channelId: interaction.channelId,
                    errorCode: error.code,
                    status: error.status,
                    error: error.message,
                    stack: error.stack
                });
                const payload = {
                    content: error.code === 'GOOGLE_SHEETS_WRITE_FAILED'
                        ? `Google Sheets could not save this change: ${error.message}`
                        : 'The Skill Tree interaction could not be completed. Please try again or contact a server admin.',
                    flags: MessageFlags.Ephemeral
                };
                if (interaction.replied || interaction.deferred) await interaction.followUp(payload);
                else await interaction.reply(payload);
            }
        });
    }
};
