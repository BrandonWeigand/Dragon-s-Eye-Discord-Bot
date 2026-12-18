/**
 * @file events/error.discord-event.js
 * @summary Discord event handler with `name`, `execute`, and optional `once` exports.
 * @description Maintained source file in the DiscordBot v2 CommonJS application.
 */

module.exports = {
    name: 'error',
    execute: async (error) => {
        let message = '🤬 Discord Bot Error!';
        await DISCORD_BOT.setAppStatus('dnd', message, message, 'Failing')
        LOGGER.error(message, error);
    }
}
