/**
 * @file events/handleShutdown.discord-event.js
 * @summary Discord event handler with `name`, `execute`, and optional `once` exports.
 * @description Maintained source file in the DiscordBot v2 CommonJS application.
 */

module.exports = {
    name: 'handleShutdown',
    execute: async (...args) => {
        let message = '🛌 gracefully shutting down...';
        await DISCORD_BOT.setAppStatus('invisible', message, message, 'Custom')
        LOGGER.info(message, ...args);
    }
}
