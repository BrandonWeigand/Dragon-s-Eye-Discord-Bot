/**
 * @file projects/WouldYouRather/events/clientReady.discord-event.js
 * @summary Discord event handler with `name`, `execute`, and optional `once` exports.
 * @description Maintained source file in the DiscordBot v2 CommonJS application.
 */

const { Events } = require('discord.js');
const service = require('../services/service');
const logger = require('../../../utils/logger');

module.exports = {
    name: Events.ClientReady,
    once: true,
/**
 * Executes execute.
 * @returns {*|Promise<*>} Operation result.
 */
    execute(client) {
        service.startScheduler(client);
        logger.info('Would You Rather expiry scheduler started.');
    }
};
