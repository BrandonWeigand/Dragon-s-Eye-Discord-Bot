/**
 * @file projects/admin-commands/ping.discord-command.js
 * @summary Discord slash-command module with `data` and `execute` exports for the bot loader.
 * @description Maintained source file in the DiscordBot v2 CommonJS application.
 */

// commands/admin/ping.js
const { SlashCommandBuilder } = require('discord.js');
const emojiManager = require('../../utils/emojiManager');

module.exports = {
    data: new SlashCommandBuilder()
        .setName('ping')
        .setDescription('Replies with Pong and latency information!'),
/**
 * Executes execute.
 * @returns {*|Promise<*>} Operation result.
 */
    async execute(interaction) {
        await interaction.reply({ content: 'Pinging...' });
        const sent = await interaction.fetchReply();
        const latency = sent.createdTimestamp - interaction.createdTimestamp;
        const emoji = emojiManager.getRandomEmoji();

        await interaction.editReply(`🏓 Pong! Roundtrip latency: **${latency}ms**. Websocket ping: **${interaction.client.ws.ping}ms** ${emoji}`);
    },
};
