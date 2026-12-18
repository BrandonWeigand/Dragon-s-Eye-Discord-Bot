/**
 * @file projects/WouldYouRather/events/handleShutdown.discord-event.js
 * @summary Discord event handler with `name`, `execute`, and optional `once` exports.
 * @description Maintained source file in the DiscordBot v2 CommonJS application.
 */

const service = require('../services/service');

module.exports = {
    name: 'handleShutdown',
/**
 * Executes execute.
 * @returns {*|Promise<*>} Operation result.
 */
    execute() {
        service.stopScheduler();
    }
};
