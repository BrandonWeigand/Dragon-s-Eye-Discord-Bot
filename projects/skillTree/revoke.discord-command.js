/**
 * @file projects/skillTree/revoke.discord-command.js
 * @summary Discord slash-command module with `data` and `execute` exports for the bot loader.
 * @description Maintained source file in the DiscordBot v2 CommonJS application.
 */

const { MessageFlags, SlashCommandBuilder } = require('discord.js');
const ProgressionService = require('./services/ProgressionService');
const SkillTreeAccess = require('./SkillTreeAccess');

const service = new ProgressionService();
const access = new SkillTreeAccess(service);

/**
 * RevokeCommand application class.
 */
class RevokeCommand {
/**
 * Initializes a new instance.
 */
    constructor() {
        this.data = new SlashCommandBuilder()
            .setName('revoke')
            .setDescription('Reset an achievement and remove its role.')
            .addUserOption(option => option
                .setName('user')
                .setDescription('Member whose achievement to revoke')
                .setRequired(true))
            .addStringOption(option => option
                .setName('achievement')
                .setDescription('Achievement to reset')
                .setAutocomplete(true)
                .setRequired(true))
            .addStringOption(option => option
                .setName('reason')
                .setDescription('Reason for revoking the achievement')
                .setMaxLength(500));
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
        if (!await access.requireAccess(interaction, 'moderator')) return;
        const target = interaction.options.getUser('user', true);
        await interaction.deferReply({ flags: MessageFlags.Ephemeral });
        const member = await interaction.guild.members.fetch(target.id);
        const result = await service.revokeAchievement(
            interaction.guildId,
            interaction.user.id,
            target.id,
            interaction.options.getString('achievement', true),
            interaction.options.getString('reason') || ''
        );
        const roleFailures = await service.syncMemberRoles(interaction.guild, member, result.changes);
        const roleNote = roleFailures.length
            ? ` Role sync failed for: ${roleFailures.map(item => item.achievement).join(', ')}.`
            : '';
        await interaction.editReply(`Reset **${result.achievement.title}** for <@${target.id}>.${roleNote}`);
    }
}

module.exports = new RevokeCommand();
