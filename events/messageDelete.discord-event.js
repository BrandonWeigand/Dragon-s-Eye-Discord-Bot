/**
 * @file events/messageDelete.discord-event.js
 * @summary Discord event handler with `name`, `execute`, and optional `once` exports.
 * @description Maintained source file in the DiscordBot v2 CommonJS application.
 */

// events/messageCreate.js
const { Events } = require('discord.js');
const logger = require('../utils/logger');

module.exports = {
    name: Events.MessageDelete,
/**
 * Executes execute.
 * @returns {*|Promise<*>} Operation result.
 */
    execute(message) {
        if (message.author.bot) return;

        if (!message.guild || message.channel.isDMBased()) {
            logger.event('❌ Direct Message Deleted', { author: message.author.tag, content: message.content, user: message.event.user});
            return;
        }

        logger.debug('❌ Chat Message Deleted', { author: message.author.tag, channel: message.channel.name, user: message.event.user });
    },
};
