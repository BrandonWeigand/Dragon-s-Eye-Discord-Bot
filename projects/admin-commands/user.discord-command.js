/**
 * @file projects/admin-commands/user.discord-command.js
 * @summary Discord slash-command module with `data` and `execute` exports for the bot loader.
 * @description Maintained source file in the DiscordBot v2 CommonJS application.
 */

// commands/utility/user.js
const { SlashCommandBuilder, MessageFlags } = require('discord.js');

module.exports = {
    data: new SlashCommandBuilder()
        .setName('user')
        .setDescription('Provides information about the user.'),
/**
 * Executes execute.
 * @returns {*|Promise<*>} Operation result.
 */
    async execute(interaction) {
        await interaction.reply({
            content: `This command was run by **${interaction.user.username}**, who joined on ${interaction.member.joinedAt}.`,
            flags: MessageFlags.Ephemeral
        });
    },
};
