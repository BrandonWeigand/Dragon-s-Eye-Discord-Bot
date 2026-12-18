/**
 * @file projects/skillTree/admin.discord-command.js
 * @summary Discord slash-command module with `data` and `execute` exports for the bot loader.
 * @description Maintained source file in the DiscordBot v2 CommonJS application.
 */

const { ChannelType, MessageFlags, SlashCommandBuilder } = require('discord.js');
const ProgressionService = require('./services/ProgressionService');
const SkillTreeAccess = require('./SkillTreeAccess');
const sheetsStateMirror = require('../../utils/google/sheets');
const logger = require('../../utils/logger');

const service = new ProgressionService();
const access = new SkillTreeAccess(service);

/**
 * SkillTreeAdminCommand application class.
 */
class SkillTreeAdminCommand {
/**
 * Initializes a new instance.
 */
    constructor() {
        this.service = service;
        this.data = new SlashCommandBuilder()
            .setName('skilltree-admin')
            .setDescription('Configure the Skill Tree project.')
            .addSubcommand(subcommand => subcommand
                .setName('setup')
                .setDescription('Set up Skill Tree moderation and defaults.')
                .addChannelOption(option => option
                    .setName('mod_channel')
                    .setDescription('Channel for EXP recommendation reviews')
                    .addChannelTypes(ChannelType.GuildText, ChannelType.GuildAnnouncement)
                    .setRequired(true))
                .addRoleOption(option => option
                    .setName('mod_role')
                    .setDescription('Optional role allowed to review recommendations'))
                )
            .addSubcommand(subcommand => subcommand
                .setName('sync')
                .setDescription('Validate and save the local Skill Tree data.'))
            .addSubcommand(subcommand => subcommand
                .setName('add_node')
                .setDescription('Add an achievement to the tree.')
                .addStringOption(option => option.setName('title').setDescription('Achievement title').setMaxLength(100).setRequired(true))
                .addIntegerOption(option => option.setName('goal_exp').setDescription('EXP required').setMinValue(1).setMaxValue(1000000).setRequired(true))
                .addStringOption(option => option.setName('description').setDescription('Achievement details').setMaxLength(1000))
                .addStringOption(option => option.setName('category').setDescription('Tree category').setMaxLength(100)))
            .addSubcommand(subcommand => subcommand
                .setName('add_dependency')
                .setDescription('Require one achievement before another.')
                .addStringOption(option => option
                    .setName('achievement')
                    .setDescription('Achievement that will be locked')
                    .setAutocomplete(true)
                    .setRequired(true))
                .addStringOption(option => option
                    .setName('prerequisite')
                    .setDescription('Achievement that must be completed first')
                    .setAutocomplete(true)
                    .setRequired(true)));
    }

/**
 * Executes autocomplete.
 * @returns {*|Promise<*>} Operation result.
 */
    async autocomplete(interaction) {
        await access.autocompleteAchievements(interaction);
    }

/**
 * Executes execute.
 * @returns {*|Promise<*>} Operation result.
 */
    async execute(interaction) {
        const action = interaction.options.getSubcommand();
        if (!await access.requireAccess(interaction, 'admin')) return;

        if (action === 'setup') {
            const channel = interaction.options.getChannel('mod_channel', true);
            const role = interaction.options.getRole('mod_role');
            const data = await this.service.setupGuild(interaction.guildId, {
                mod_channel_id: channel.id,
                mod_role_id: role?.id
            }, interaction.guild.ownerId, interaction.user.id);
            logger.info('Skill Tree moderation configuration saved', {
                guildId: interaction.guildId,
                userId: interaction.user.id,
                moderationChannelId: data.config.mod_channel_id,
                moderationRoleId: data.config.mod_role_id,
                configUpdatedAt: data.config.updated_at,
                googleSheetsConfigured: sheetsStateMirror.isConfigured(interaction.guildId),
                spreadsheetId: sheetsStateMirror.getGuildSpreadsheetId(interaction.guildId) || null
            });
            await interaction.reply({
                content: `Skill Tree configured. Recommendation reviews will be sent to <#${channel.id}>.`,
                flags: MessageFlags.Ephemeral
            });
            return;
        }

        if (action === 'sync') {
            const data = await this.service.syncAchievements(interaction.guildId, interaction.user.id);
            await interaction.reply({
                content: `Skill Tree data validated: ${data.achievements.length} achievements and ${data.achievement_dependencies.length} prerequisite links.`,
                flags: MessageFlags.Ephemeral
            });
            return;
        }

        if (action === 'add_node') {
            await interaction.deferReply({ flags: MessageFlags.Ephemeral });
            const achievement = await this.service.addAchievement(interaction.guildId, interaction.user.id, {
                title: interaction.options.getString('title', true),
                goalExp: interaction.options.getInteger('goal_exp', true),
                description: interaction.options.getString('description') || '',
                category: interaction.options.getString('category') || ''
            });
            try {
                const role = await this.service.getOrCreateRole(interaction.guild, achievement);
                await interaction.editReply(
                    `Added **${achievement.title}** with ID \`${achievement.achievement_id}\` and mapped role <@&${role.id}>.`
                );
            } catch (error) {
                logger.error('Achievement was saved, but its Discord role could not be created', {
                    guildId: interaction.guildId,
                    achievementId: achievement.achievement_id,
                    errorCode: error.code,
                    error: error.message
                });
                await interaction.editReply(
                    `Added **${achievement.title}** with ID \`${achievement.achievement_id}\`, but its role could not be created or mapped. Check the bot’s Manage Roles permission, role order, and Google Sheets availability.`
                );
            }
            return;
        }

        const achievementId = interaction.options.getString('achievement', true);
        const prerequisiteId = interaction.options.getString('prerequisite', true);
        await this.service.addDependency(
            interaction.guildId,
            interaction.user.id,
            achievementId,
            prerequisiteId
        );
        await interaction.reply({
            content: `Members must complete **${prerequisiteId}** before **${achievementId}**.`,
            flags: MessageFlags.Ephemeral
        });
    }
}

module.exports = new SkillTreeAdminCommand();
