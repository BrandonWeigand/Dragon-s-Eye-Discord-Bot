/**
 * @file projects/skillTree/recommend.discord-command.js
 * @summary Discord slash-command module with `data` and `execute` exports for the bot loader.
 * @description Maintained source file in the DiscordBot v2 CommonJS application.
 */

const {
    ActionRowBuilder,
    ButtonBuilder,
    ButtonStyle,
    EmbedBuilder,
    MessageFlags,
    SlashCommandBuilder
} = require('discord.js');
const ProgressionService = require('./services/ProgressionService');
const SkillTreeAccess = require('./SkillTreeAccess');
const sheetsStateMirror = require('../../utils/google/sheets');
const logger = require('../../utils/logger');

const service = new ProgressionService();
const access = new SkillTreeAccess(service);

/**
 * RecommendCommand application class.
 */
class RecommendCommand {
/**
 * Initializes a new instance.
 */
    constructor() {
        this.service = service;
        this.access = access;
        this.data = new SlashCommandBuilder()
            .setName('recommend')
            .setDescription('Recommend EXP for a member’s achievement.')
            .addUserOption(option => option
                .setName('user')
                .setDescription('Member to receive EXP')
                .setRequired(true))
            .addStringOption(option => option
                .setName('achievement')
                .setDescription('Achievement to recommend EXP for')
                .setAutocomplete(true)
                .setRequired(true))
            .addIntegerOption(option => option
                .setName('amount')
                .setDescription('Amount of EXP to recommend')
                .setMinValue(1)
                .setMaxValue(100000)
                .setRequired(true))
            .addStringOption(option => option
                .setName('reason')
                .setDescription('Why you recommend this EXP')
                .setMaxLength(500));
    }

/**
 * Executes autocomplete.
 * @returns {*|Promise<*>} Operation result.
 */
    async autocomplete(interaction) {
        await this.access.autocompleteAchievements(interaction);
    }

/**
 * Executes execute.
 * @returns {*|Promise<*>} Operation result.
 */
    async execute(interaction) {
        if (!await this.access.requireAccess(interaction, 'user')) return;
        const data = this.service.readGuild(interaction.guildId);
        const moderationChannelId = data.config?.mod_channel_id || null;
        if (!moderationChannelId) {
            logger.warn('Skill Tree EXP recommendation blocked: moderation channel is not configured', {
                guildId: interaction.guildId,
                userId: interaction.user.id,
                moderationChannelId,
                moderationRoleId: data.config?.mod_role_id || null,
                configUpdatedAt: data.config?.updated_at || null,
                hasConfig: Boolean(data.config),
                achievementCount: data.achievements.length,
                googleSheetsConfigured: sheetsStateMirror.isConfigured(interaction.guildId),
                spreadsheetId: sheetsStateMirror.getGuildSpreadsheetId(interaction.guildId) || null
            });
            await interaction.reply({
                content: 'Skill Tree has no EXP review channel configured for this server. Run `/skilltree-admin setup` and select a review channel. `/admin setup` only connects Google Sheets.',
                flags: MessageFlags.Ephemeral
            });
            return;
        }

        await interaction.deferReply({ flags: MessageFlags.Ephemeral });
        const recommendation = await this.service.createRecommendation(
            interaction.guildId,
            interaction.user.id,
            interaction.options.getUser('user', true).id,
            interaction.options.getString('achievement', true),
            interaction.options.getInteger('amount', true),
            interaction.options.getString('reason') || ''
        );
        const achievement = this.service.getAchievements(interaction.guildId)
            .find(item => item.achievement_id === recommendation.achievement_id);
        try {
            const channel = await interaction.guild.channels.fetch(moderationChannelId);
            if (!channel?.isTextBased() || typeof channel.send !== 'function') {
                throw new Error('Configured moderation channel cannot receive messages.');
            }
            await channel.send({
                embeds: [new EmbedBuilder()
                    .setColor(0xe0a12f)
                    .setTitle('EXP Recommendation')
                    .setDescription(recommendation.reason || 'No reason provided.')
                    .addFields(
                        { name: 'Member', value: `<@${recommendation.target_discord_id}>`, inline: true },
                        { name: 'Achievement', value: achievement.title, inline: true },
                        { name: 'Recommended EXP', value: String(recommendation.recommended_exp), inline: true },
                        { name: 'Recommended by', value: `<@${recommendation.recommended_by}>`, inline: true }
                    )],
                components: [new ActionRowBuilder().addComponents(
                    new ButtonBuilder()
                        .setCustomId(`skillTree:review:approve:${recommendation.rec_id}`)
                        .setLabel('Approve')
                        .setStyle(ButtonStyle.Success),
                    new ButtonBuilder()
                        .setCustomId(`skillTree:review:reject:${recommendation.rec_id}`)
                        .setLabel('Reject')
                        .setStyle(ButtonStyle.Danger)
                )]
            });
            logger.info('Skill Tree EXP recommendation delivered to moderation channel', {
                guildId: interaction.guildId,
                recommendationId: recommendation.rec_id,
                targetUserId: recommendation.target_discord_id,
                achievementId: recommendation.achievement_id,
                amount: recommendation.recommended_exp,
                channelId: moderationChannelId
            });
        } catch (error) {
            logger.error('Skill Tree EXP recommendation delivery failed', {
                guildId: interaction.guildId,
                userId: interaction.user.id,
                recommendationId: recommendation.rec_id,
                targetUserId: recommendation.target_discord_id,
                achievementId: recommendation.achievement_id,
                channelId: moderationChannelId,
                errorCode: error.code,
                status: error.status,
                error: error.message,
                stack: error.stack
            });
            await this.service.markRecommendationDeliveryFailed(
                interaction.guildId,
                recommendation.rec_id,
                interaction.user.id,
                error.message
            );
            await interaction.editReply(
                `The recommendation was recorded, but its moderation card could not be delivered to <#${moderationChannelId}>. Ask an admin to check that the channel exists and the bot can view it, send messages, and embed links.`
            );
            return;
        }

        await interaction.editReply(`EXP recommendation submitted for **${achievement.title}**.`);
    }
}

module.exports = new RecommendCommand();
