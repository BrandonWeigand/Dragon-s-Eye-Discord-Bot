/**
 * @file setup.js
 * @summary Interactive application setup runner.
 * @description Maintained source file in the DiscordBot v2 CommonJS application.
 */

globalThis.CONFIG = require('dotenv').config();
globalThis.LOGGER = require('./utils/logger');

/**
 * Runs each feature's interactive setup module in sequence.
 */
class ApplicationSetup {
/**
 * Initializes a new instance.
 */
    constructor() {
        this.setupModules = [
            {
                name: 'Google Calendar',
                setup: require('./utils/google/setup/setupGoogleCalendar')
            }
        ];
    }

/**
 * Executes run.
 * @returns {*|Promise<*>} Operation result.
 */
    async run() {
        for (const module of this.setupModules) {
            globalThis.LOGGER.info(`Setting up ${module.name}...`);
            await module.setup.run();
            globalThis.LOGGER.info(`Finished setting up ${module.name}.`);
        }
        globalThis.LOGGER.info('Application setup complete.');
    }
}

module.exports = new ApplicationSetup();

if (require.main === module) {
    module.exports.run().catch(error => {
        globalThis.LOGGER.error('Application setup failed', { error: error.stack || error.message });
        process.exitCode = 1;
    });
}
