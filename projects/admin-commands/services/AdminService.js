/**
 * @file projects/admin-commands/services/AdminService.js
 * @summary Stateful project-domain service implementing persistence and feature rules.
 * @description Maintained source file in the DiscordBot v2 CommonJS application.
 */

const fs = require('node:fs');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const AppPaths = require('../../../utils/appPaths');
const sheetsStateMirror = require('../../../utils/google/sheets');

const appPaths = new AppPaths();
const draftLifetimeMs = 10 * 60 * 1000;

/**
 * JsonGuildStorage application class.
 */
class JsonGuildStorage {
/**
 * Initializes a new instance.
 */
    constructor(directory = path.join(appPaths.getCacheDirectory(), 'admin-commands')) {
        this.directory = directory;
    }

/**
 * Executes read.
 * @returns {*|Promise<*>} Operation result.
 */
    read(guildId) {
        const filePath = this.getFilePath(guildId);
        try {
            return JSON.parse(fs.readFileSync(filePath, 'utf8'));
        } catch (error) {
            if (error.code === 'ENOENT') return null;
            throw new Error(`Could not read admin data for guild ${guildId}: ${error.message}`);
        }
    }

/**
 * Executes write.
 * @returns {*|Promise<*>} Operation result.
 */
    async write(guildId, state) {
        const normalizedGuildId = String(guildId);
        if (sheetsStateMirror.isConfigured(normalizedGuildId)) {
            await sheetsStateMirror.writeSnapshot(
                `admin-commands/${normalizedGuildId}.json`,
                JSON.stringify(state),
                normalizedGuildId
            );
        }
        fs.mkdirSync(this.directory, { recursive: true });
        const filePath = this.getFilePath(normalizedGuildId);
        const temporaryPath = `${filePath}.${process.pid}.${randomUUID()}.tmp`;
        try {
            fs.writeFileSync(temporaryPath, JSON.stringify(state, null, 2), { mode: 0o600 });
            fs.renameSync(temporaryPath, filePath);
        } finally {
            if (fs.existsSync(temporaryPath)) fs.rmSync(temporaryPath, { force: true });
        }
    }

/**
 * Executes getFilePath.
 * @returns {*|Promise<*>} Operation result.
 */
    getFilePath(guildId) {
        if (!/^\d{1,24}$/.test(String(guildId))) throw new Error('Invalid guild ID.');
        return path.join(this.directory, `${guildId}.json`);
    }
}

/**
 * AdminService application class.
 */
class AdminService {
    constructor({ storage = new JsonGuildStorage(), env = process.env, now = () => Date.now(), idFactory = randomUUID } = {}) {
        this.storage = storage;
        this.env = env;
        this.now = now;
        this.idFactory = idFactory;
    }

/**
 * Executes createDefaultState.
 * @returns {*|Promise<*>} Operation result.
 */
    createDefaultState(guildId) {
        return {
            version: 1,
            guildId,
            config: {
                defaultChannelId: null,
                embedColor: '#5865F2',
                googleSheetId: null,
                updatedAt: null
            },
            access: [],
            announcements: [],
            drafts: [],
            auditLogs: []
        };
    }

/**
 * Executes getState.
 * @returns {*|Promise<*>} Operation result.
 */
    getState(guildId) {
        const saved = this.storage.read(guildId);
        if (!saved || typeof saved !== 'object') return this.createDefaultState(String(guildId));
        const defaults = this.createDefaultState(String(guildId));
        return {
            ...defaults,
            ...saved,
            config: { ...defaults.config, ...saved.config },
            access: Array.isArray(saved.access) ? saved.access : [],
            announcements: Array.isArray(saved.announcements) ? saved.announcements : [],
            drafts: Array.isArray(saved.drafts) ? saved.drafts : [],
            auditLogs: Array.isArray(saved.auditLogs) ? saved.auditLogs : []
        };
    }

/**
 * Executes save.
 * @returns {*|Promise<*>} Operation result.
 */
    async save(guildId, state) {
        await this.storage.write(String(guildId), state);
    }

/**
 * Executes getAccessLevel.
 * @returns {*|Promise<*>} Operation result.
 */
    getAccessLevel(guildId, userId, ownerId = null) {
        if (ownerId && userId === ownerId) return 'admin';
        const bootstrapIds = String(this.env.BOOTSTRAP_ADMIN_IDS || '')
            .split(',')
            .map(id => id.trim())
            .filter(Boolean);
        if (bootstrapIds.includes(userId)) return 'admin';

        const member = this.getState(guildId).access.find(entry => entry.userId === userId);
        return member?.level === 'admin' || member?.level === 'moderator' ? member.level : null;
    }

/**
 * Executes hasAccess.
 * @returns {*|Promise<*>} Operation result.
 */
    hasAccess(guildId, userId, required, ownerId = null) {
        const level = this.getAccessLevel(guildId, userId, ownerId);
        return level === 'admin' || (required === 'moderator' && level === 'moderator');
    }

    audit(state, actorId, actionType, targetEntity, payload = {}) {
        state.auditLogs.push({
            logId: this.idFactory(),
            actorId,
            actionType,
            targetEntity,
            payload,
            createdAt: new Date(this.now()).toISOString()
        });
    }

    async recordPing(guildId, actorId, details = {}) {
        const state = this.getState(guildId);
        this.audit(state, actorId, 'PING_CHECK', `guild:${guildId}`, details);
        await this.save(guildId, state);
    }

    async setup(guildId, actorId, {
        defaultChannelId = null,
        embedColor = '#5865F2',
        googleSheetId
    } = {}) {
        const normalizedColor = /^#?[0-9a-f]{6}$/i.test(embedColor)
            ? `#${embedColor.replace(/^#/, '').toUpperCase()}`
            : null;
        if (!normalizedColor) throw new Error('Embed color must be a six-digit hex color.');

        const state = this.getState(guildId);
        state.config = {
            defaultChannelId: defaultChannelId || null,
            embedColor: normalizedColor,
            googleSheetId: googleSheetId === undefined ? state.config.googleSheetId || null : googleSheetId,
            updatedAt: new Date(this.now()).toISOString()
        };
        this.audit(state, actorId, 'UPDATE_CONFIG', `guild:${guildId}`, state.config);
        await this.save(guildId, state);
        return state.config;
    }

/**
 * Executes sync.
 * @returns {*|Promise<*>} Operation result.
 */
    async sync(guildId, actorId) {
        const state = this.getState(guildId);
        const now = this.now();
        const expiredDrafts = state.drafts.filter(draft => draft.expiresAt <= now).length;
        state.drafts = state.drafts.filter(draft => draft.expiresAt > now);
        this.audit(state, actorId, 'SYNC_LOCAL_DATA', `guild:${guildId}`, {
            announcementCount: state.announcements.length,
            accessCount: state.access.length,
            expiredDraftsRemoved: expiredDrafts
        });
        await this.save(guildId, state);
        return {
            announcementCount: state.announcements.length,
            accessCount: state.access.length,
            auditLogCount: state.auditLogs.length,
            expiredDraftsRemoved: expiredDrafts
        };
    }

/**
 * Executes addAccess.
 * @returns {*|Promise<*>} Operation result.
 */
    async addAccess(guildId, actorId, userId, level, notes = '') {
        if (!['admin', 'moderator'].includes(level)) throw new Error('Access level must be admin or moderator.');
        const state = this.getState(guildId);
        const existing = state.access.find(entry => entry.userId === userId);
        if (existing?.level === 'admin' && level !== 'admin' &&
            state.access.filter(entry => entry.level === 'admin').length <= 1) {
            throw new Error('The last configured admin cannot be demoted.');
        }

        const timestamp = new Date(this.now()).toISOString();
        const entry = {
            userId,
            level,
            addedBy: actorId,
            notes: String(notes).slice(0, 500),
            createdAt: existing?.createdAt || timestamp,
            updatedAt: timestamp
        };
        if (existing) Object.assign(existing, entry);
        else state.access.push(entry);

        this.audit(state, actorId, 'GRANT_ACCESS', `user:${userId}`, { level, notes: entry.notes });
        await this.save(guildId, state);
        return entry;
    }

/**
 * Executes removeAccess.
 * @returns {*|Promise<*>} Operation result.
 */
    async removeAccess(guildId, actorId, userId) {
        const state = this.getState(guildId);
        const existing = state.access.find(entry => entry.userId === userId);
        if (!existing) return false;
        if (existing.level === 'admin' && state.access.filter(entry => entry.level === 'admin').length <= 1) {
            throw new Error('The last configured admin cannot be removed.');
        }

        state.access = state.access.filter(entry => entry.userId !== userId);
        this.audit(state, actorId, 'REVOKE_ACCESS', `user:${userId}`, { previousLevel: existing.level });
        await this.save(guildId, state);
        return true;
    }

/**
 * Executes listAccess.
 * @returns {*|Promise<*>} Operation result.
 */
    listAccess(guildId) {
        return this.getState(guildId).access.slice().sort((left, right) =>
            left.level === right.level ? left.userId.localeCompare(right.userId) : left.level.localeCompare(right.level)
        );
    }

    async createDraft(guildId, actorId, { channelId, title, body, pingRoleId = null }) {
        const state = this.getState(guildId);
        const createdAt = this.now();
        const draft = {
            draftId: this.idFactory(),
            guildId: String(guildId),
            authorId: actorId,
            channelId,
            title,
            body,
            pingRoleId,
            createdAt: new Date(createdAt).toISOString(),
            expiresAt: createdAt + draftLifetimeMs,
            status: 'pending'
        };
        state.drafts.push(draft);
        this.audit(state, actorId, 'CREATE_ANNOUNCEMENT_DRAFT', `draft:${draft.draftId}`, { channelId });
        await this.save(guildId, state);
        return draft;
    }

/**
 * Executes claimDraft.
 * @returns {*|Promise<*>} Operation result.
 */
    async claimDraft(guildId, draftId, actorId) {
        const state = this.getState(guildId);
        const draft = state.drafts.find(entry => entry.draftId === draftId);
        if (!draft || draft.expiresAt <= this.now() || draft.status !== 'pending' || draft.authorId !== actorId) return null;
        draft.status = 'publishing';
        await this.save(guildId, state);
        return draft;
    }

/**
 * Executes releaseDraft.
 * @returns {*|Promise<*>} Operation result.
 */
    async releaseDraft(guildId, draftId) {
        const state = this.getState(guildId);
        const draft = state.drafts.find(entry => entry.draftId === draftId);
        if (!draft || draft.status !== 'publishing') return false;
        draft.status = 'pending';
        await this.save(guildId, state);
        return true;
    }

/**
 * Executes cancelDraft.
 * @returns {*|Promise<*>} Operation result.
 */
    async cancelDraft(guildId, draftId, actorId) {
        const state = this.getState(guildId);
        const draft = state.drafts.find(entry => entry.draftId === draftId);
        if (!draft || draft.expiresAt <= this.now() || draft.status !== 'pending' || draft.authorId !== actorId) return false;
        state.drafts = state.drafts.filter(entry => entry.draftId !== draftId);
        this.audit(state, actorId, 'CANCEL_ANNOUNCEMENT_DRAFT', `draft:${draftId}`);
        await this.save(guildId, state);
        return true;
    }

/**
 * Executes completeAnnouncement.
 * @returns {*|Promise<*>} Operation result.
 */
    async completeAnnouncement(guildId, draftId, actorId, messageId) {
        const state = this.getState(guildId);
        const draft = state.drafts.find(entry => entry.draftId === draftId);
        if (!draft || draft.status !== 'publishing' || draft.authorId !== actorId) {
            throw new Error('Announcement draft is no longer available.');
        }
        const announcement = {
            announcementId: this.idFactory(),
            channelId: draft.channelId,
            messageId,
            title: draft.title,
            body: draft.body,
            pingRoleId: draft.pingRoleId,
            authorId: actorId,
            createdAt: new Date(this.now()).toISOString()
        };
        state.announcements.push(announcement);
        state.drafts = state.drafts.filter(entry => entry.draftId !== draftId);
        this.audit(state, actorId, 'SEND_ANNOUNCEMENT', `announcement:${announcement.announcementId}`, {
            channelId: draft.channelId,
            messageId
        });
        await this.save(guildId, state);
        return announcement;
    }
}

const adminService = new AdminService();
adminService.AdminService = AdminService;
adminService.JsonGuildStorage = JsonGuildStorage;
module.exports = adminService;
