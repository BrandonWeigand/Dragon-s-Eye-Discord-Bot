/**
 * @file utils/appPaths.js
 * @summary Shared application utility used across commands and event handlers.
 * @description Maintained source file in the DiscordBot v2 CommonJS application.
 */

const os = require('node:os');
const path = require('node:path');

/**
 * AppPaths application class.
 */
class AppPaths {
/**
 * Initializes a new instance.
 */
    constructor(env = process.env, platform = process.platform, homeDirectory = os.homedir()) {
        this.env = env;
        this.platform = platform;
        this.homeDirectory = homeDirectory;
    }

/**
 * Executes getApplicationDirectoryName.
 * @returns {*|Promise<*>} Operation result.
 */
    getApplicationDirectoryName() {
        const appId = this.env.APP_ID?.trim() || 'discordbot-v2';
        return `discord-bot-${appId}`;
    }

/**
 * Executes getConfiguredRoot.
 * @returns {*|Promise<*>} Operation result.
 */
    getConfiguredRoot() {
        const configuredRoot = this.env.TMP_PATH?.trim();
        return configuredRoot ? path.resolve(configuredRoot) : null;
    }

/**
 * Executes getCacheDirectory.
 * @returns {*|Promise<*>} Operation result.
 */
    getCacheDirectory() {
        const appDirectory = this.getApplicationDirectoryName();
        const configuredRoot = this.getConfiguredRoot();
        if (configuredRoot) {
            return path.join(configuredRoot, appDirectory, 'cache');
        }

        if (this.platform === 'win32') {
            const localAppData = this.env.LOCALAPPDATA || path.join(this.homeDirectory, 'AppData', 'Local');
            return path.join(localAppData, appDirectory, 'Cache');
        }
        if (this.platform === 'darwin') {
            return path.join(this.homeDirectory, 'Library', 'Caches', appDirectory);
        }

        const cacheHome = this.env.XDG_CACHE_HOME || path.join(this.homeDirectory, '.cache');
        return path.join(cacheHome, appDirectory);
    }

/**
 * Executes getLogFilePath.
 * @returns {*|Promise<*>} Operation result.
 */
    getLogFilePath() {
        const appDirectory = this.getApplicationDirectoryName();
        const configuredRoot = this.getConfiguredRoot();
        if (configuredRoot) {
            return path.join(configuredRoot, appDirectory, 'bot.log');
        }

        if (this.platform === 'win32') {
            const localAppData = this.env.LOCALAPPDATA || path.join(this.homeDirectory, 'AppData', 'Local');
            return path.join(localAppData, appDirectory, 'Logs', 'bot.log');
        }
        if (this.platform === 'darwin') {
            return path.join(this.homeDirectory, 'Library', 'Logs', appDirectory, 'bot.log');
        }

        const stateHome = this.env.XDG_STATE_HOME || path.join(this.homeDirectory, '.local', 'state');
        return path.join(stateHome, appDirectory, 'bot.log');
    }
}

module.exports = AppPaths;
