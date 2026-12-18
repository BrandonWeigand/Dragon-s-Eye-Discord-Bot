/**
 * @file projects/admin-commands/permissions.discord-command.js
 * @summary Discord slash-command module with `data` and `execute` exports for the bot loader.
 * @description Maintained source file in the DiscordBot v2 CommonJS application.
 */

// commands/utility/permissions.js
const { SlashCommandBuilder, PermissionFlagsBits, MessageFlags } = require('discord.js');

module.exports = {
    data: new SlashCommandBuilder()
        .setName('permissions')
        .setDescription('Checks what permissions the bot has in this server.')
        .setDefaultMemberPermissions(PermissionFlagsBits.ManageGuild), // Only admins can check
/**
 * Executes execute.
 * @returns {*|Promise<*>} Operation result.
 */
    async execute(interaction) {
        const botMember = interaction.guild.members.me;
        const permissions = botMember.permissions.toArray();

        const isAdmin = botMember.permissions.has('Administrator');
        const permissionList = isAdmin 
            ? '👑 **Administrator** (All permissions granted)' 
            : `\`${permissions.join(', ')}\``;

        await interaction.reply({
            content: `🛡️ **Permission Audit for ${interaction.guild.name}**\n\n**Client User:** ${interaction.client.user.tag}\n**Assigned Permissions:**\n${permissionList}`,
            flags: MessageFlags.Ephemeral
        });
    },
};
