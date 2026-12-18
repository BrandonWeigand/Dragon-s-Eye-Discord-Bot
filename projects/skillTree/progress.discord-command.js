/**
 * @file projects/skillTree/progress.discord-command.js
 * @summary Discord slash-command module with `data` and `execute` exports for the bot loader.
 * @description Maintained source file in the DiscordBot v2 CommonJS application.
 */

const { EmbedBuilder, MessageFlags, SlashCommandBuilder } = require('discord.js');
const ProgressionService = require('./services/ProgressionService');
const SkillTreeAccess = require('./SkillTreeAccess');

const service = new ProgressionService();
const access = new SkillTreeAccess(service);

/**
 * ProgressCommand application class.
 */
class ProgressCommand {
/**
 * Initializes a new instance.
 */
    constructor() {
        this.data = new SlashCommandBuilder()
            .setName('progress')
            .setDescription('View achievement and EXP progress.')
            .addUserOption(option => option
                .setName('user')
                .setDescription('Member whose progress to view'))
            .addStringOption(option => option
                .setName('status')
                .setDescription('Filter achievements by status')
                .addChoices(
                    { name: 'All', value: 'all' },
                    { name: 'In progress', value: 'in_progress' },
                    { name: 'Completed', value: 'completed' },
                    { name: 'Locked', value: 'locked' }
                ));
    }

/**
 * Executes execute.
 * @returns {*|Promise<*>} Operation result.
 */
    async execute(interaction) {
        if (!await access.requireAccess(interaction, 'user')) return;
        const target = interaction.options.getUser('user') || interaction.user;
        const status = interaction.options.getString('status') || 'all';
        const allProgress = await service.getUserProgress(interaction.guildId, target.id);
        const progress = status === 'all'
            ? allProgress
            : allProgress.filter(item => item.status === status);
        const totalExp = allProgress.reduce((sum, item) => sum + item.current_exp, 0);
        const completed = allProgress.filter(item => item.status === 'completed').length;
        const lines = progress.slice(0, 35).map(item =>
            `${item.status === 'completed' ? '✅' : item.status === 'locked' ? '🔒' : '🟡'} **${item.achievement.title}** — ${item.current_exp}/${item.achievement.goal_exp} EXP`
        );

        await interaction.reply({
            embeds: [new EmbedBuilder()
                .setColor(0x5865f2)
                .setTitle(`${target.username}’s Progress`)
                .setDescription(lines.join('\n').slice(0, 4000) || 'No achievements match this filter.')
                .addFields({
                    name: 'Summary',
                    value: `${totalExp} total EXP · ${completed}/${allProgress.length} completed`,
                    inline: false
                })],
            flags: MessageFlags.Ephemeral
        });
    }
}

module.exports = new ProgressCommand();
