/**
 * @file projects/skillTree/grant.discord-command.js
 * @summary Discord slash-command module with `data` and `execute` exports for the bot loader.
 * @description Maintained source file in the DiscordBot v2 CommonJS application.
 */

const { MessageFlags, SlashCommandBuilder } = require('discord.js');
const ProgressionService = require('./services/ProgressionService');
const SkillTreeAccess = require('./SkillTreeAccess');

const service = new ProgressionService();
const access = new SkillTreeAccess(service);

/**
 * GrantCommand application class.
 */
class GrantCommand {
/**
 * Initializes a new instance.
 */
    constructor() {
        this.data = new SlashCommandBuilder()
            .setName('grant')
            .setDescription('Grant or remove EXP directly.')
            .addUserOption(option => option
                .setName('user')
                .setDescription('Member to adjust')
                .setRequired(true))
            .addStringOption(option => option
                .setName('achievement')
                .setDescription('Achievement to adjust')
                .setAutocomplete(true)
                .setRequired(true))
            .addIntegerOption(option => option
                .setName('amount')
                .setDescription('EXP to add or remove')
                .setMinValue(-100000)
                .setMaxValue(100000)
                .setRequired(true))
            .addStringOption(option => option
                .setName('reason')
                .setDescription('Reason for the adjustment')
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
        const amount = interaction.options.getInteger('amount', true);
        if (amount === 0) {
            await interaction.reply({ content: 'EXP amount cannot be zero.', flags: MessageFlags.Ephemeral });
            return;
        }
        await interaction.deferReply({ flags: MessageFlags.Ephemeral });
        const member = await interaction.guild.members.fetch(target.id);
        const result = await service.grantExp(
            interaction.guildId,
            interaction.user.id,
            target.id,
            interaction.options.getString('achievement', true),
            amount,
            interaction.options.getString('reason') || ''
        );
        const roleFailures = await service.syncMemberRoles(interaction.guild, member, result.changes);
        const status = result.progress.status.replace('_', ' ');
        const roleNote = roleFailures.length
            ? `\nRole sync failed for: ${roleFailures.map(item => item.achievement).join(', ')}. Check the bot’s Manage Roles permission and role order.`
            : '';
        await interaction.editReply({
            content: `${amount > 0 ? 'Granted' : 'Removed'} ${Math.abs(amount)} EXP for <@${target.id}> in **${result.achievement.title}**. Current progress: ${result.progress.current_exp}/${result.achievement.goal_exp} (${status}).${roleNote}`,
        });
    }
}

module.exports = new GrantCommand();
