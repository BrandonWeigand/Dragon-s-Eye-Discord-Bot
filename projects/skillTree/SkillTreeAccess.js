/**
 * @file projects/skillTree/SkillTreeAccess.js
 * @summary Project access policy and permission helper.
 * @description Maintained source file in the DiscordBot v2 CommonJS application.
 */

const { MessageFlags } = require('discord.js');
const ProgressionService = require('./services/ProgressionService');
const logger = require('../../utils/logger');

/**
 * SkillTreeAccess application class.
 */
class SkillTreeAccess {
/**
 * Initializes a new instance.
 */
    constructor(service = new ProgressionService()) {
        this.service = service;
    }

/**
 * Executes getMemberRoleIds.
 * @returns {*|Promise<*>} Operation result.
 */
    getMemberRoleIds(interaction) {
        const roles = interaction.member?.roles;
        if (roles?.cache) return [...roles.cache.keys()];
        return Array.isArray(roles) ? roles : [];
    }

/**
 * Executes requireAccess.
 * @returns {*|Promise<*>} Operation result.
 */
    async requireAccess(interaction, requiredLevel) {
        if (!interaction.guildId || !interaction.guild) {
            await interaction.reply({
                content: 'Skill Tree commands can only be used in a server.',
                flags: MessageFlags.Ephemeral
            });
            return false;
        }

        const allowed = this.service.hasAccess(
            interaction.guildId,
            interaction.user.id,
            interaction.guild.ownerId,
            requiredLevel,
            this.getMemberRoleIds(interaction)
        );
        if (!allowed) {
            await interaction.reply({
                content: `You need ${requiredLevel} Skill Tree access to use this command.`,
                flags: MessageFlags.Ephemeral
            });
            return false;
        }
        return true;
    }

/**
 * Executes autocompleteAchievements.
 * @returns {*|Promise<*>} Operation result.
 */
    async autocompleteAchievements(interaction) {
        let focusedOption = null;
        try {
            focusedOption = interaction.options.getFocused(true).name;
            const allowed = this.service.hasAccess(
                interaction.guildId,
                interaction.user.id,
                interaction.guild?.ownerId,
                'user',
                this.getMemberRoleIds(interaction)
            );
            if (!allowed) {
                await interaction.respond([]);
                return;
            }
            const query = interaction.options.getFocused().toLowerCase();
            const achievements = this.service.getAchievements(interaction.guildId)
                .filter(achievement =>
                    achievement.title.toLowerCase().includes(query) ||
                    achievement.achievement_id.toLowerCase().includes(query)
                )
                .slice(0, 25)
                .map(achievement => ({
                    name: `${achievement.title} (${achievement.achievement_id})`.slice(0, 100),
                    value: achievement.achievement_id
                }));
            await interaction.respond(achievements);
        } catch (error) {
            logger.warn('Skill Tree autocomplete failed', {
                guildId: interaction.guildId,
                userId: interaction.user.id,
                focusedOption,
                errorCode: error.code,
                status: error.status,
                error: error.message,
                stack: error.stack
            });
            await interaction.respond([]);
        }
    }
}

module.exports = SkillTreeAccess;
