/**
 * @file utils/serverDiagnostics.js
 * @summary Shared application utility used across commands and event handlers.
 * @description Maintained source file in the DiscordBot v2 CommonJS application.
 */

const os = require('node:os');
const logger = require('./logger');

/**
 * ServerDiagnostics application class.
 */
class ServerDiagnostics {
/**
 * Executes logServerInfo.
 * @returns {*|Promise<*>} Operation result.
 */
    logServerInfo() {
        const memoryUsage = process.memoryUsage();
        const totalMem = os.totalmem();
        const freeMem = os.freemem();
        const port = process.env.PORT || 3000;

        logger.event('🖥️ Node.js Server Environment Diagnostics', {
            nodeVersion: process.version,
            platform: `${os.type()} ${os.release()} (${os.arch()})`,
            cpuCores: os.cpus().length,
            uptimeHours: (process.uptime() / 3600).toFixed(2),
            pid: process.pid,
            memoryRssMb: Math.round(memoryUsage.rss / 1024 / 1024),
            systemFreeMemoryPct: ((freeMem / totalMem) * 100).toFixed(1) + '%',
            localUrl: `http://localhost:${port}`
        });
    }

/**
 * Executes auditBotPermissions.
 * @returns {*|Promise<*>} Operation result.
 */
    auditBotPermissions(client) {
        logger.event('🛡️ Running Bot Permission Audit across connected guilds...');
        if (client.guilds.cache.size === 0) {
            logger.warn('⚠️ The bot is not currently inside any Discord servers!');
            return;
        }

        client.guilds.cache.forEach((guild) => {
            const botMember = guild.members.me;
            if (!botMember) {
                logger.warn(`⚠️ Could not resolve bot member for guild: ${guild.name}`);
                return;
            }

            const hasAdmin = botMember.permissions.has('Administrator');
            const canSend = botMember.permissions.has('SendMessages');
            const canView = botMember.permissions.has('ViewChannel');

            if (hasAdmin) {
                logger.event(`✅ [${guild.name}] Bot has Administrator privileges.`);
            } else if (canSend && canView) {
                logger.event(`✅ [${guild.name}] Standard text permissions verified.`);
            } else {
                logger.warn(`⚠️ [${guild.name}] Missing critical permissions (ViewChannel/SendMessages)!`);
            }
        });
    }
}

module.exports = new ServerDiagnostics();
