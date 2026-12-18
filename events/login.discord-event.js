/**
 * @file events/login.discord-event.js
 * @summary Discord event handler with `name`, `execute`, and optional `once` exports.
 * @description Maintained source file in the DiscordBot v2 CommonJS application.
 */

module.exports = {
    name: 'login',
    execute: async (user) => {
        let message = '🗝️ I have logged in!';
        await DISCORD_BOT.setAppStatus('Online', message, message, 'Failing')
        LOGGER.info(message, user);
    }
}
