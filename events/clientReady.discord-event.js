/**
 * @file events/clientReady.discord-event.js
 * @summary Discord event handler with `name`, `execute`, and optional `once` exports.
 * @description Maintained source file in the DiscordBot v2 CommonJS application.
 */

module.exports = {
    name: 'clientReady',
    execute: async () => {
        let message = '🧽 I`m Ready! ' + new Date(Date.now()).toUTCString();
        await DISCORD_BOT.setAppStatus('online', message, message, 'Failing')
        LOGGER.info(message);
    }
}
