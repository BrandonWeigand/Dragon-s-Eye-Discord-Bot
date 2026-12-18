/**
 * @file projects/WouldYouRather/events/interactionCreate.discord-event.js
 * @summary Discord event handler with `name`, `execute`, and optional `once` exports.
 * @description Maintained source file in the DiscordBot v2 CommonJS application.
 */

const { Events, MessageFlags } = require('discord.js');
const service = require('../services/service');
const logger = require('../../../utils/logger');
const { hydrateInteractionState, runGuildInteraction } = require('../../../utils/google/guildState');

/**
 * Implements replyEphemeral.
 * @returns {*} Operation result.
 */
async function replyEphemeral(interaction, content) {
    const payload = { content, flags: MessageFlags.Ephemeral };
    if (interaction.replied || interaction.deferred) await interaction.followUp(payload);
    else await interaction.reply(payload);
}

/**
 * Implements handleVote.
 * @returns {*} Operation result.
 */
async function handleVote(interaction, pollService = service) {
    const match = /^WouldYouRather:vote:([A-Za-z0-9]+):([AB])$/.exec(interaction.customId);
    if (!match) {
        await replyEphemeral(interaction, 'This Would You Rather control is invalid.');
        return;
    }
    const [, pollId, choice] = match;
    if (!interaction.guildId) {
        await replyEphemeral(interaction, 'Would You Rather polls can only be voted on in a server.');
        return;
    }
    try {
        const result = await pollService.vote(interaction.guildId, pollId, interaction.user.id, choice);
        if (result.expired) {
            const state = pollService.readGuild(interaction.guildId);
            const poll = state.polls.find(item => item.poll_id === pollId);
            const scenarioA = state.scenarios.find(item => item.scenario_id === poll.scenario_a_id);
            const scenarioB = state.scenarios.find(item => item.scenario_id === poll.scenario_b_id);
            await interaction.update(service.renderPollMessage({ poll, scenarioA, scenarioB }, false));
            await pollService.markResultsPublished(interaction.guildId, pollId);
            await replyEphemeral(interaction, 'This poll has expired; voting is closed.');
            return;
        }

        await interaction.update(service.renderPollMessage(result));
        const selectedOption = choice === 'A' ? result.scenarioA.prompt_text : result.scenarioB.prompt_text;
        const previousOption = result.previousVote === 'A' ? result.scenarioA.prompt_text : result.scenarioB.prompt_text;
        await replyEphemeral(
            interaction,
            result.previousVote === choice ? `Your vote for "${selectedOption}" is recorded.` :
                result.previousVote ? `Your vote changed from "${previousOption}" to "${selectedOption}".` :
                    `Your vote for "${selectedOption}" is recorded.`
        );
    } catch (error) {
        if (error.message !== 'That poll is not active.') {
            logger.warn('Would You Rather vote failed', {
                guildId: interaction.guildId, pollId, userId: interaction.user.id, error: error.message
            });
        }
        await replyEphemeral(
            interaction,
            error.code === 'GOOGLE_SHEETS_WRITE_FAILED'
                ? `Google Sheets could not save your vote: ${error.message}`
                : 'This poll is no longer active, or the vote could not be recorded.'
        );
    }
}

module.exports = {
    name: Events.InteractionCreate,
/**
 * Executes execute.
 * @returns {*|Promise<*>} Operation result.
 */
    async execute(interaction) {
        return runGuildInteraction(interaction, async () => {
            if (!interaction.isButton?.() || !interaction.customId?.startsWith('WouldYouRather:')) return;
            try {
                await hydrateInteractionState(interaction);
                await handleVote(interaction);
            } catch (error) {
                if (error.code === 'SHEETS_STATE_UNAVAILABLE') return;
                logger.error('Would You Rather button interaction failed', {
                    customId: interaction.customId,
                    guildId: interaction.guildId,
                    userId: interaction.user?.id,
                    error: error.message
                });
                await replyEphemeral(interaction, 'The vote could not be completed. Please try again.');
            }
        });
    },
    handleVote
};
