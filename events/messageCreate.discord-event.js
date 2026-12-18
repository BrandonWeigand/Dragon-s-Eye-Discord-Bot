/**
 * @file events/messageCreate.discord-event.js
 * @summary Discord event handler with `name`, `execute`, and optional `once` exports.
 * @description Maintained source file in the DiscordBot v2 CommonJS application.
 */

// events/messageCreate.js
const { Events } = require('discord.js');
const logger = require('../utils/logger');

module.exports = {
    name: Events.MessageCreate,
/**
 * Executes execute.
 * @returns {*|Promise<*>} Operation result.
 */
    execute(message) {
        if (message.author.bot) return;

        if (!message.guild || message.channel.isDMBased()) {
            logger.event('📥 Direct Message received', { author: message.author.tag, content: message.content });
            return;
        }

        logger.debug('💬 Chat Message received', { author: message.author.tag, channel: message.channel.name });
    },
};
