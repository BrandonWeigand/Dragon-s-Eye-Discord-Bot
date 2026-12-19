/**
 * @file utils/google/guildState.js
 * @summary Google integration utility for OAuth, Maps, Calendar, or Sheets features.
 * @description Maintained source file in the DiscordBot v2 CommonJS application.
 */

const sheetsStateMirror = require('./sheets');
const interactionHydrations = new WeakMap();
const guildInteractionQueues = new Map();

/**
 * Implements runGuildInteraction.
 * @returns {*} Operation result.
 */
async function runGuildInteraction(interaction, operation) {
    if (!interaction.guildId || interaction.isAutocomplete?.()) return operation();
    const guildId = String(interaction.guildId);
    const previous = guildInteractionQueues.get(guildId) || Promise.resolve();
    let release;
    const gate = new Promise(resolve => {
        release = resolve;
    });
    const queued = previous.catch(() => {}).then(() => gate);
    guildInteractionQueues.set(guildId, queued);
    await previous.catch(() => {});
    try {
        return await operation();
    } finally {
        release();
        if (guildInteractionQueues.get(guildId) === queued) guildInteractionQueues.delete(guildId);
    }
}

/**
 * Implements hydrateInteractionState.
 * @returns {*} Operation result.
 */
function hydrateInteractionState(interaction) {
    const previous = interactionHydrations.get(interaction);
    if (previous) return previous;
/**
 * Implements hydration.
 * @returns {*|Promise<*>} Operation result.
 */
    const hydration = (async () => {
        if (!interaction.guildId || interaction.isAutocomplete?.()) return;
        const customId = interaction.customId || '';
        const usesGuildState = interaction.isChatInputCommand?.() ||
            customId.startsWith('meetup:') ||
            customId.startsWith('WouldYouRather:') ||
            customId.startsWith('skillTree:') ||
            customId.startsWith('adminCommands:announce_');
        if (!usesGuildState) return;
        if (interaction.isChatInputCommand?.() &&
            interaction.commandName === 'admin' &&
            ['data-sync', 'google-auth'].includes(interaction.options.getSubcommand(false))) {
            return;
        }
        if (!sheetsStateMirror.isConfigured(interaction.guildId)) return;
        try {
            await sheetsStateMirror.pullGuildState(interaction.guildId);
        } catch (cause) {
            const error = new Error(
                `Google Sheets state could not be loaded; this interaction was blocked. ${cause.message}`
            );
            error.code = 'SHEETS_STATE_UNAVAILABLE';
            error.cause = cause;
            throw error;
        }
    })();
    interactionHydrations.set(interaction, hydration);
    return hydration;
}

module.exports = { hydrateInteractionState, runGuildInteraction };
