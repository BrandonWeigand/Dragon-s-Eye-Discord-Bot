/**
 * @file projects/skillTree/tree.discord-command.js
 * @summary Discord slash-command module with `data` and `execute` exports for the bot loader.
 * @description Maintained source file in the DiscordBot v2 CommonJS application.
 */

const {
    ActionRowBuilder,
    EmbedBuilder,
    MessageFlags,
    SlashCommandBuilder,
    StringSelectMenuBuilder
} = require('discord.js');
const ProgressionService = require('./services/ProgressionService');
const SkillTreeAccess = require('./SkillTreeAccess');

const service = new ProgressionService();
const access = new SkillTreeAccess(service);

/**
 * SkillTreeCommand application class.
 */
class SkillTreeCommand {
/**
 * Initializes a new instance.
 */
    constructor() {
        this.data = new SlashCommandBuilder()
            .setName('tree')
            .setDescription('View a member’s Skill Tree.')
            .addUserOption(option => option
                .setName('user')
                .setDescription('Member whose tree to view'))
            .addStringOption(option => option
                .setName('category')
                .setDescription('Filter by achievement category'));
    }

/**
 * Executes execute.
 * @returns {*|Promise<*>} Operation result.
 */
    async execute(interaction) {
        if (!await access.requireAccess(interaction, 'user')) return;
        const target = interaction.options.getUser('user') || interaction.user;
        const category = interaction.options.getString('category');
        const progress = (await service.getUserProgress(interaction.guildId, target.id))
            .filter(item => !category || item.achievement.category.toLowerCase() === category.toLowerCase());
        if (progress.length === 0) {
            await interaction.reply({
                content: category
                    ? `No achievements are configured in the “${category}” category.`
                    : 'No achievements have been configured for this server yet.',
                flags: MessageFlags.Ephemeral
            });
            return;
        }

        const statusIcons = { completed: '✅', in_progress: '🟡', locked: '🔒' };
        const lines = progress.slice(0, 35).map(item =>
            `${statusIcons[item.status]} **${item.achievement.title}** — ${item.current_exp}/${item.achievement.goal_exp} EXP`
        );
        if (progress.length > lines.length) lines.push(`…and ${progress.length - lines.length} more achievements.`);
        const embed = new EmbedBuilder()
            .setColor(0x5865f2)
            .setTitle(`${target.username}’s Skill Tree`)
            .setDescription(lines.join('\n').slice(0, 4000));

        const choices = progress.slice(0, 25).map(item => ({
            label: item.achievement.title.slice(0, 100),
            value: item.achievement.achievement_id,
            description: `${item.current_exp}/${item.achievement.goal_exp} EXP · ${item.status}`.slice(0, 100)
        }));
        await interaction.reply({
            embeds: [embed],
            components: [new ActionRowBuilder().addComponents(
                new StringSelectMenuBuilder()
                    .setCustomId(`skillTree:inspect:${interaction.user.id}:${target.id}`)
                    .setPlaceholder('Inspect an achievement')
                    .addOptions(choices)
            )],
            flags: MessageFlags.Ephemeral
        });
    }
}

module.exports = new SkillTreeCommand();
