/**
 * @file projects/meetup/MeetupConfigStore.js
 * @summary Project persistence service for local cache and external state coordination.
 * @description Maintained source file in the DiscordBot v2 CommonJS application.
 */

const fs = require('node:fs');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const AppPaths = require('../../utils/appPaths');
const sheetsStateMirror = require('../../utils/google/sheets');

const configPath = path.join(new AppPaths().getCacheDirectory(), 'meetup', 'guilds.json');

/**
 * MeetupConfigStore application class.
 */
class MeetupConfigStore {
/**
 * Initializes a new instance.
 */
    constructor(file = configPath) {
        this.path = file;
    }

/**
 * Executes createDefaultConfig.
 * @returns {*|Promise<*>} Operation result.
 */
    createDefaultConfig(guildId) {
        return {
            guild_id: guildId,
            default_calendar_id: '',
            default_channel_id: '',
            weather_units: 'imperial',
            approved_users: [],
            updated_at: new Date().toISOString()
        };
    }

/**
 * Executes readAll.
 * @returns {*|Promise<*>} Operation result.
 */
    readAll() {
        try {
            const data = JSON.parse(fs.readFileSync(this.path, 'utf8'));
            if (!data || typeof data !== 'object' || Array.isArray(data)) {
                throw new Error('Stored Meetup configuration must be a JSON object.');
            }
            return data;
        } catch (error) {
            if (error.code === 'ENOENT') return {};
            throw new Error(`Meetup guild configuration could not be read: ${error.message}`);
        }
    }

/**
 * Executes writeAll.
 * @returns {*|Promise<*>} Operation result.
 */
    async writeAll(configs, guildId) {
        const normalizedGuildId = String(guildId);
        if (sheetsStateMirror.isConfigured(normalizedGuildId)) {
            await sheetsStateMirror.writeSnapshot(
                'meetup/guilds.json',
                JSON.stringify(configs),
                normalizedGuildId
            );
        }
        fs.mkdirSync(path.dirname(this.path), { recursive: true });
        const tempPath = `${this.path}.${process.pid}.${randomUUID()}.tmp`;
        try {
            fs.writeFileSync(tempPath, JSON.stringify(configs, null, 2), { encoding: 'utf8', mode: 0o600 });
            fs.renameSync(tempPath, this.path);
        } finally {
            if (fs.existsSync(tempPath)) fs.rmSync(tempPath, { force: true });
        }
    }

/**
 * Executes get.
 * @returns {*|Promise<*>} Operation result.
 */
    get(guildId) {
        const config = this.readAll()[guildId];
        const defaults = this.createDefaultConfig(guildId);
        return config ? { ...defaults, ...config } : defaults;
    }

/**
 * Executes update.
 * @returns {*|Promise<*>} Operation result.
 */
    async update(guildId, changes) {
        const configs = this.readAll();
        const current = { ...this.createDefaultConfig(guildId), ...(configs[guildId] || {}) };
        const updated = {
            ...current,
            ...changes,
            guild_id: guildId,
            updated_at: new Date().toISOString()
        };
        configs[guildId] = updated;
        await this.writeAll(configs, guildId);
        return updated;
    }

    async setup(guildId, { defaultCalendarId, defaultChannelId, weatherUnits } = {}) {
        if (defaultCalendarId !== undefined && !String(defaultCalendarId).trim()) {
            throw new Error('Default Calendar ID cannot be empty when provided.');
        }
        if (weatherUnits !== undefined && !['imperial', 'metric'].includes(weatherUnits)) {
            throw new Error('Weather units must be imperial or metric.');
        }
        const changes = {};
        if (defaultCalendarId !== undefined) changes.default_calendar_id = String(defaultCalendarId).trim();
        if (defaultChannelId !== undefined) changes.default_channel_id = defaultChannelId;
        if (weatherUnits !== undefined) changes.weather_units = weatherUnits;
        return this.update(guildId, changes);
    }

/**
 * Executes addAccess.
 * @returns {*|Promise<*>} Operation result.
 */
    async addAccess(guildId, userId, level, notes = '', addedBy = '') {
        if (!['moderator', 'admin'].includes(level)) {
            throw new Error('Meetup access must be moderator or admin.');
        }
        const config = this.get(guildId);
        const existing = config.approved_users.find(user => user.discord_user_id === userId);
        if (existing?.access_level === 'admin' && level !== 'admin' &&
            config.approved_users.filter(user => user.access_level === 'admin').length <= 1) {
            return { updated: false, lastAdmin: true, config };
        }
        const approvedUsers = config.approved_users.filter(user => user.discord_user_id !== userId);
        approvedUsers.push({
            discord_user_id: userId,
            access_level: level,
            notes,
            added_by: addedBy,
            created_at: new Date().toISOString()
        });
        return { updated: true, config: await this.update(guildId, { approved_users: approvedUsers }) };
    }

/**
 * Executes removeAccess.
 * @returns {*|Promise<*>} Operation result.
 */
    async removeAccess(guildId, userId) {
        const config = this.get(guildId);
        const existing = config.approved_users.find(user => user.discord_user_id === userId);
        if (!existing) return { removed: false, config };
        if (existing.access_level === 'admin' &&
            config.approved_users.filter(user => user.access_level === 'admin').length <= 1) {
            return { removed: false, lastAdmin: true, config };
        }
        return {
            removed: true,
            config: await this.update(guildId, {
                approved_users: config.approved_users.filter(user => user.discord_user_id !== userId)
            })
        };
    }

/**
 * Executes getAccessLevel.
 * @returns {*|Promise<*>} Operation result.
 */
    getAccessLevel(guildId, userId, guildOwnerId) {
        if (userId === guildOwnerId || this.getBootstrapAdminIds().has(userId)) return 'admin';
        return this.get(guildId).approved_users.find(user => user.discord_user_id === userId)?.access_level || null;
    }

/**
 * Executes getBootstrapAdminIds.
 * @returns {*|Promise<*>} Operation result.
 */
    getBootstrapAdminIds() {
        return new Set((process.env.BOOTSTRAP_ADMIN_IDS || '')
            .split(',')
            .map(userId => userId.trim())
            .filter(Boolean));
    }
}

module.exports = new MeetupConfigStore();
module.exports.MeetupConfigStore = MeetupConfigStore;
