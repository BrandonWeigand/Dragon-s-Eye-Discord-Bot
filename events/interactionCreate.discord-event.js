/**
 * @file events/interactionCreate.discord-event.js
 * @summary Discord event handler with `name`, `execute`, and optional `once` exports.
 * @description Maintained source file in the DiscordBot v2 CommonJS application.
 */

// events/interactionCreate.js
const { Events, MessageFlags } = require('discord.js');
const logger = require('../utils/logger');
const { hydrateInteractionState, runGuildInteraction } = require('../utils/google/guildState');

async function respondToInteractionError(interaction, payload) {
    if (interaction.deferred) {
        await interaction.editReply(payload);
        return;
    }
    if (interaction.replied) {
        await interaction.followUp(payload);
        return;
    }

    try {
        await interaction.reply(payload);
    } catch (error) {
        if (error.code !== 40060) throw error;
        logger.warn('Discord interaction was already acknowledged before the error reply', {
            commandName: interaction.commandName,
            customId: interaction.customId,
            guildId: interaction.guildId
        });
        await interaction.followUp(payload);
    }
}

/**
 * Implements executeInteraction.
 * @returns {*} Operation result.
 */
async function executeInteraction(interaction) {
    try {
        await hydrateInteractionState(interaction);
    } catch (error) {
        logger.error('Google Sheets state hydration failed; interaction blocked', {
            guildId: interaction.guildId,
            commandName: interaction.commandName,
            customId: interaction.customId,
            userId: interaction.user?.id,
            errorCode: error.code,
            status: error.status || error.cause?.status,
            error: error.message,
            stack: error.stack
        });
        if (interaction.isAutocomplete()) {
            await interaction.respond([]);
        } else {
            const payload = { content: error.message, flags: MessageFlags.Ephemeral };
            await respondToInteractionError(interaction, payload);
        }
        return;
    }

    if (interaction.isAutocomplete()) {
        const command = interaction.client.commands.get(interaction.commandName);
        if (!command?.autocomplete) {
            await interaction.respond([]);
            return;
        }

        await command.autocomplete(interaction);
        return;
    }

    if (interaction.isStringSelectMenu() && interaction.customId.startsWith('weather:')) {
        const command = interaction.client.commands.get('weather');
        if (command?.handleComponentInteraction) {
            await command.handleComponentInteraction(interaction);
        }
        return;
    }

    if (interaction.isButton() && interaction.customId.startsWith('meetup:')) {
        const command = interaction.client.commands.get('meetup');
        if (command?.handleComponentInteraction) {
            logger.debug('Routing meetup button interaction', {
                action: interaction.customId.split(':')[1],
                userId: interaction.user.id,
                guildId: interaction.guildId,
                channelId: interaction.channelId,
                messageId: interaction.message.id
            });
            try {
                await command.handleComponentInteraction(interaction);
            } catch (error) {
                logger.error('Meetup button interaction failed', {
                    action: interaction.customId.split(':')[1],
                    userId: interaction.user.id,
                    guildId: interaction.guildId,
                    channelId: interaction.channelId,
                    messageId: interaction.message.id,
                    status: error.status,
                    error: error.message
                });
                const content = error.code === 'GOOGLE_SHEETS_WRITE_FAILED'
                    ? `Google Sheets could not save this meetup change: ${error.message}`
                    : 'Could not update this meetup. Please try again.';
                const payload = { content, flags: MessageFlags.Ephemeral };
                await respondToInteractionError(interaction, payload);
            }
        }
        return;
    }

    if (!interaction.isChatInputCommand()) return;

    logger.event(`⚡ Slash command executed: /${interaction.commandName}`, { user: interaction.user.tag });
    const command = interaction.client.commands.get(interaction.commandName);
    if (!command) return;

    try {
        await command.execute(interaction);
    } catch (error) {
        logger.error(`Error executing /${interaction.commandName}`, {
            guildId: interaction.guildId,
            userId: interaction.user?.id,
            channelId: interaction.channelId,
            commandName: interaction.commandName,
            subcommand: interaction.options.getSubcommand(false),
            errorCode: error.code,
            status: error.status,
            error: error.message,
            stack: error.stack
        });
        const content = error.code === 'GOOGLE_SHEETS_WRITE_FAILED'
            ? `Google Sheets could not save this change: ${error.message}`
            : error.code === 'SKILL_TREE_ACHIEVEMENT_LOCKED'
                ? error.message
                : '⚠️ Command execution error!';
        const payload = { content, flags: MessageFlags.Ephemeral };
        await respondToInteractionError(interaction, payload);
    }
}

module.exports = {
    name: Events.InteractionCreate,
/**
 * Executes execute.
 * @returns {*|Promise<*>} Operation result.
 */
    async execute(interaction) {
        return runGuildInteraction(interaction, () => executeInteraction(interaction));
    },
};
