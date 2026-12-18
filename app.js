/**
 * @file app.js
 * @summary Application bootstrap: environment, shared services, startup hydration, and Discord login.
 * @description Maintained source file in the DiscordBot v2 CommonJS application.
 */


/**
 * Bootstrap the bot's environment, shared services, and Discord client.
 * CommonJS module caching keeps the logger and cache manager shared singletons.
 *
 * @async
 * @function startApplication
 * @returns {Promise<void>} Resolves after startup diagnostics and Discord login complete.
 * @throws {Error} Rethrows startup failures so the outer handler can log and set exitCode.
 */
async function startApplication() {
    globalThis.CONFIG = require('dotenv').config();
    globalThis.LOGGER = require('./utils/logger');
    globalThis.CACHE_MANAGER = require('./utils/cacheManager');
    globalThis.HEALTH_SERVER = await require('./utils/healthServer')();
    globalThis.KEEP_ALIVE_STOP = require('./utils/keepAlive')();

    // Hydrate per-guild Google Sheets state before project interactions or startup services run.
    const sheetsStateMirror = require('./utils/google/sheets');
    const hydrationFailures = await sheetsStateMirror.hydrateConfiguredGuilds();
    if (hydrationFailures.length) {
        globalThis.LOGGER.warn(
            'The bot will start with cached state; interactions for guilds that could not hydrate will fail closed until Google Sheets is available.',
            { guildIds: hydrationFailures.map(failure => failure.guildId) }
        );
    }

    // Mirror existing Meetup calendar references only after successful guild state hydration.
    if (sheetsStateMirror.getConfiguredGuildIds().length && !hydrationFailures.length) {
        try {
            await require('./projects/meetup/MeetupStore').mirrorExistingCalendarState();
        } catch (error) {
            globalThis.LOGGER.error('Meetup calendar state startup sync failed', {
                error: error.message
            });
        }
    }

    // Discover and register commands/events, deploy guild commands, and log server diagnostics.
    const DiscordBot = require('./utils/discordbot');
    globalThis.DISCORD_BOT = new DiscordBot();

    globalThis.LOGGER.logServerInfo();
    await globalThis.DISCORD_BOT.login();
}

/**
 * Runs application startup and converts any unhandled startup error into a process exit code.
 *
 * @async
 * @returns {Promise<void>} Resolves after the startup promise and any error handling finish.
 */
startApplication().catch((error) => {
    const logger = globalThis.LOGGER || (globalThis.LOGGER = require('./utils/logger'));
    logger.error('Bot startup failed', { error: error.stack || error.message });
    globalThis.KEEP_ALIVE_STOP?.();
    globalThis.HEALTH_SERVER?.close();
    process.exitCode = 1;
});
