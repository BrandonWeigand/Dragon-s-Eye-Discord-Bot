/**
 * @file utils/google/authPaths.js
 * @summary Resolves configurable Google OAuth credential and token file paths.
 * @description Maintained source file in the DiscordBot v2 CommonJS application.
 */

const path = require('node:path');

const projectRoot = path.resolve(__dirname, '../../');

/**
 * Resolves a Google OAuth file path from environment configuration.
 *
 * Relative paths are resolved from the application project root. Absolute
 * paths are preserved. Missing environment values use the existing defaults.
 *
 * @param {NodeJS.ProcessEnv|object} env - Environment values used for path resolution.
 * @param {string} envName - Environment variable name containing the configured path.
 * @param {string} defaultRelativePath - Project-relative fallback path.
 * @returns {string} Absolute credential or token file path.
 */
function resolveGoogleAuthPath(env, envName, defaultRelativePath) {
    const configuredPath = typeof env?.[envName] === 'string'
        ? env[envName].trim()
        : '';
    const selectedPath = configuredPath || defaultRelativePath;
    return path.isAbsolute(selectedPath)
        ? path.normalize(selectedPath)
        : path.resolve(projectRoot, selectedPath);
}

/**
 * Resolves both Google OAuth file locations.
 * @param {NodeJS.ProcessEnv|object} env - Environment values used for path resolution.
 * @returns {{credentialsPath: string, tokenPath: string}} Absolute OAuth file paths.
 */
function getGoogleAuthPaths(env = process.env) {
    return {
        credentialsPath: resolveGoogleAuthPath(env, 'GOOGLE_CREDENTIALS_PATH', 'credentials.json'),
        tokenPath: resolveGoogleAuthPath(env, 'GOOGLE_TOKEN_PATH', '.google-token.json')
    };
}

/**
 * Resolves the token path for one Discord server.
 * @param {NodeJS.ProcessEnv|object} env - Environment values used for path resolution.
 * @param {string} guildId - Discord server ID.
 * @returns {string} Absolute OAuth token path.
 */
function getGoogleGuildTokenPath(env = process.env, guildId) {
    const normalizedGuildId = String(guildId || '');
    if (!/^\d{1,24}$/.test(normalizedGuildId)) {
        throw new Error('A valid Discord server ID is required for Google authorization.');
    }
    const directory = resolveGoogleAuthPath(env, 'GOOGLE_GUILD_TOKEN_DIR', '.google-guild-tokens');
    return path.join(directory, `${normalizedGuildId}.json`);
}

module.exports = {
    getGoogleAuthPaths,
    getGoogleGuildTokenPath,
    resolveGoogleAuthPath
};
