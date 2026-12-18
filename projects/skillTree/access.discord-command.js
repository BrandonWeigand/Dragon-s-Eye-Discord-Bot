/**
 * @file projects/skillTree/access.discord-command.js
 * @summary Discord slash-command module with `data` and `execute` exports for the bot loader.
 * @description Maintained source file in the DiscordBot v2 CommonJS application.
 */

const { EmbedBuilder, MessageFlags, SlashCommandBuilder } = require('discord.js');
const ProgressionService = require('./services/ProgressionService');
const SkillTreeAccess = require('./SkillTreeAccess');

const service = new ProgressionService();
const access = new SkillTreeAccess(service);

/**
 * AccessCommand application class.
 */
class AccessCommand {
/**
 * Initializes a new instance.
 */
    constructor() {
        this.data = new SlashCommandBuilder()
            .setName('access')
            .setDescription('Manage Skill Tree access.')
            .addSubcommand(subcommand => subcommand
                .setName('add')
                .setDescription('Grant Skill Tree access to a member.')
                .addUserOption(option => option.setName('user').setDescription('Member').setRequired(true))
                .addStringOption(option => option
                    .setName('level')
                    .setDescription('Access level')
                    .addChoices(
                        { name: 'User', value: 'user' },
                        { name: 'Moderator', value: 'moderator' },
                        { name: 'Admin', value: 'admin' }
                    )
                    .setRequired(true))
                .addStringOption(option => option.setName('notes').setDescription('Optional note').setMaxLength(500)))
            .addSubcommand(subcommand => subcommand
                .setName('remove')
                .setDescription('Remove a member’s Skill Tree access.')
                .addUserOption(option => option.setName('user').setDescription('Member').setRequired(true)))
            .addSubcommand(subcommand => subcommand
                .setName('list')
                .setDescription('List members with configured Skill Tree access.'));
    }

/**
 * Executes execute.
 * @returns {*|Promise<*>} Operation result.
 */
    async execute(interaction) {
        if (!await access.requireAccess(interaction, 'admin')) return;
        const action = interaction.options.getSubcommand();
        if (action === 'add') {
            const user = interaction.options.getUser('user', true);
            const level = interaction.options.getString('level', true);
            await service.setAccess(
                interaction.guildId,
                interaction.user.id,
                user.id,
                level,
                interaction.options.getString('notes') || ''
            );
            await interaction.reply({
                content: `Granted **${level}** Skill Tree access to <@${user.id}>.`,
                flags: MessageFlags.Ephemeral
            });
            return;
        }

        if (action === 'remove') {
            const user = interaction.options.getUser('user', true);
            await service.removeAccess(interaction.guildId, interaction.user.id, user.id);
            await interaction.reply({
                content: `Removed Skill Tree access from <@${user.id}>.`,
                flags: MessageFlags.Ephemeral
            });
            return;
        }

        const entries = service.readGuild(interaction.guildId).approved_users;
        const description = entries.length
            ? entries.map(user => `<@${user.discord_user_id}> — **${user.access_level}**${user.notes ? ` (${user.notes})` : ''}`).join('\n')
            : 'No users have been added to the access list.';
        await interaction.reply({
            embeds: [new EmbedBuilder()
                .setColor(0x5865f2)
                .setTitle('Skill Tree Access')
                .setDescription(description.slice(0, 4000))],
            flags: MessageFlags.Ephemeral
        });
    }
}

module.exports = new AccessCommand();
