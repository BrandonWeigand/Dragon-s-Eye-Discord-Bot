/**
 * @file projects/skillTree/services/ProgressionService.js
 * @summary Stateful project-domain service implementing persistence and feature rules.
 * @description Maintained source file in the DiscordBot v2 CommonJS application.
 */

const fs = require('node:fs');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const AppPaths = require('../../../utils/appPaths');
const logger = require('../../../utils/logger');
const sheetsStateMirror = require('../../../utils/google/sheets');

/**
 * ProgressionService application class.
 */
class ProgressionService {
/**
 * Initializes a new instance.
 */
    constructor(dataDirectory = path.join(new AppPaths().getCacheDirectory(), 'skillTree')) {
        this.dataDirectory = dataDirectory;
        this.accessLevels = ['user', 'moderator', 'admin'];
    }

/**
 * Executes validateGuildId.
 * @returns {*|Promise<*>} Operation result.
 */
    validateGuildId(guildId) {
        if (!/^\d{1,24}$/.test(String(guildId || ''))) {
            throw new Error('A valid Discord guild ID is required.');
        }
        return String(guildId);
    }

/**
 * Executes getGuildFilePath.
 * @returns {*|Promise<*>} Operation result.
 */
    getGuildFilePath(guildId) {
        return path.join(this.dataDirectory, `${this.validateGuildId(guildId)}.json`);
    }

/**
 * Executes createGuildData.
 * @returns {*|Promise<*>} Operation result.
 */
    createGuildData(guildId) {
        return {
            version: 1,
            guild_id: this.validateGuildId(guildId),
            config: {
                mod_role_id: null,
                mod_channel_id: null,
                updated_at: new Date().toISOString()
            },
            achievements: [],
            achievement_dependencies: [],
            user_achievements: [],
            exp_recommendations: [],
            system_action_logs: [],
            approved_users: []
        };
    }

/**
 * Executes readGuild.
 * @returns {*|Promise<*>} Operation result.
 */
    readGuild(guildId) {
        const filePath = this.getGuildFilePath(guildId);
        if (!fs.existsSync(filePath)) return this.createGuildData(guildId);

        try {
            const data = JSON.parse(fs.readFileSync(filePath, 'utf8'));
            if (data.guild_id !== String(guildId) || !Array.isArray(data.achievements) ||
                !Array.isArray(data.user_achievements) || !Array.isArray(data.approved_users)) {
                throw new Error('Skill Tree data file has an invalid structure.');
            }
            return data;
        } catch (error) {
            logger.error('Unable to read Skill Tree guild data', {
                guildId: String(guildId),
                filePath,
                error: error.message,
                stack: error.stack
            });
            throw error;
        }
    }

/**
 * Executes writeGuild.
 * @returns {*|Promise<*>} Operation result.
 */
    async writeGuild(data) {
        if (sheetsStateMirror.isConfigured(data.guild_id)) {
            await sheetsStateMirror.writeSnapshot(
                `skillTree/${data.guild_id}.json`,
                JSON.stringify(data),
                data.guild_id
            );
        }
        fs.mkdirSync(this.dataDirectory, { recursive: true });
        const filePath = this.getGuildFilePath(data.guild_id);
        const tempPath = `${filePath}.${process.pid}.${randomUUID()}.tmp`;
        try {
            fs.writeFileSync(tempPath, JSON.stringify(data, null, 2), {
                encoding: 'utf8',
                mode: 0o600
            });
            fs.renameSync(tempPath, filePath);
        } catch (error) {
            if (fs.existsSync(tempPath)) fs.unlinkSync(tempPath);
            logger.error('Unable to save Skill Tree guild data', {
                guildId: data.guild_id,
                filePath,
                error: error.message,
                stack: error.stack
            });
            throw error;
        }
        return data;
    }

    logAction(data, actorId, actionType, targetEntity, payload = {}) {
        data.system_action_logs.push({
            log_id: randomUUID(),
            actor_discord_id: String(actorId || 'SYSTEM'),
            action_type: actionType,
            target_entity: targetEntity,
            payload_json: JSON.stringify(payload),
            created_at: new Date().toISOString()
        });
        if (data.system_action_logs.length > 1000) {
            data.system_action_logs.splice(0, data.system_action_logs.length - 1000);
        }
    }

/**
 * Executes setupGuild.
 * @returns {*|Promise<*>} Operation result.
 */
    async setupGuild(guildId, settings, ownerId, actorId = ownerId) {
        const data = this.readGuild(guildId);
        data.config = {
            ...data.config,
            mod_channel_id: settings.mod_channel_id || null,
            mod_role_id: settings.mod_role_id || null,
            updated_at: new Date().toISOString()
        };

        if (ownerId && !data.approved_users.some(user => user.discord_user_id === String(ownerId))) {
            data.approved_users.push({
                discord_user_id: String(ownerId),
                access_level: 'admin',
                added_by: 'SYSTEM_SEED',
                notes: 'Guild owner',
                created_at: new Date().toISOString()
            });
        }

        this.logAction(data, actorId, 'UPDATE_CONFIG', `guild:${guildId}`, data.config);
        return this.writeGuild(data);
    }

/**
 * Executes getAchievements.
 * @returns {*|Promise<*>} Operation result.
 */
    getAchievements(guildId) {
        return this.readGuild(guildId).achievements;
    }

/**
 * Executes getAchievement.
 * @returns {*|Promise<*>} Operation result.
 */
    getAchievement(data, achievementId) {
        return data.achievements.find(achievement => achievement.achievement_id === String(achievementId));
    }

/**
 * Executes createAchievementId.
 * @returns {*|Promise<*>} Operation result.
 */
    createAchievementId(title, achievements) {
        const baseId = title.toLowerCase().trim()
            .replace(/[^a-z0-9]+/g, '_')
            .replace(/^_+|_+$/g, '')
            .slice(0, 48) || 'achievement';
        let achievementId = baseId;
        let suffix = 2;
        while (achievements.some(achievement => achievement.achievement_id === achievementId)) {
            achievementId = `${baseId}_${suffix++}`;
        }
        return achievementId;
    }

    async addAchievement(guildId, actorId, { title, description = '', goalExp, category = '' }) {
        const cleanTitle = String(title || '').trim();
        const parsedGoal = Number(goalExp);
        if (!cleanTitle || cleanTitle.length > 100) throw new Error('Achievement title must be between 1 and 100 characters.');
        if (!Number.isInteger(parsedGoal) || parsedGoal < 1) throw new Error('Achievement goal EXP must be a positive whole number.');

        const data = this.readGuild(guildId);
        const achievement = {
            achievement_id: this.createAchievementId(cleanTitle, data.achievements),
            title: cleanTitle,
            description: String(description).trim().slice(0, 1000),
            goal_exp: parsedGoal,
            category: String(category).trim().slice(0, 100),
            icon_url: '',
            role_id: null
        };
        data.achievements.push(achievement);
        this.logAction(data, actorId, 'ADD_ACHIEVEMENT', `achievement:${achievement.achievement_id}`, achievement);
        await this.writeGuild(data);
        return achievement;
    }

/**
 * Executes hasDependencyPath.
 * @returns {*|Promise<*>} Operation result.
 */
    hasDependencyPath(data, startId, targetId, visited = new Set()) {
        if (startId === targetId) return true;
        if (visited.has(startId)) return false;
        visited.add(startId);
        const prerequisites = data.achievement_dependencies
            .filter(edge => edge.achievement_id === startId)
            .map(edge => edge.prerequisite_id);
        return prerequisites.some(prerequisiteId =>
            this.hasDependencyPath(data, prerequisiteId, targetId, visited)
        );
    }

/**
 * Executes addDependency.
 * @returns {*|Promise<*>} Operation result.
 */
    async addDependency(guildId, actorId, achievementId, prerequisiteId) {
        const data = this.readGuild(guildId);
        if (!this.getAchievement(data, achievementId) || !this.getAchievement(data, prerequisiteId)) {
            throw new Error('Both achievements must exist before adding a prerequisite.');
        }
        if (achievementId === prerequisiteId) throw new Error('An achievement cannot depend on itself.');
        if (this.hasDependencyPath(data, prerequisiteId, achievementId)) {
            throw new Error('That prerequisite would create a cycle in the skill tree.');
        }
        if (data.achievement_dependencies.some(edge =>
            edge.achievement_id === achievementId && edge.prerequisite_id === prerequisiteId
        )) {
            throw new Error('That prerequisite is already configured.');
        }
        if (data.user_achievements.some(row => row.achievement_id === achievementId)) {
            throw new Error('Prerequisites must be configured before members start progressing in that achievement.');
        }

        const edge = {
            edge_key: `${achievementId}:${prerequisiteId}`,
            achievement_id: achievementId,
            prerequisite_id: prerequisiteId
        };
        data.achievement_dependencies.push(edge);
        this.logAction(data, actorId, 'ADD_ACHIEVEMENT_DEPENDENCY', `achievement:${achievementId}`, edge);
        await this.writeGuild(data);
        return edge;
    }

/**
 * Executes getProgressRow.
 * @returns {*|Promise<*>} Operation result.
 */
    getProgressRow(data, userId, achievementId) {
        return data.user_achievements.find(row =>
            row.discord_user_id === String(userId) && row.achievement_id === achievementId
        );
    }

/**
 * Executes getPrerequisites.
 * @returns {*|Promise<*>} Operation result.
 */
    getPrerequisites(data, achievementId) {
        return data.achievement_dependencies
            .filter(edge => edge.achievement_id === achievementId)
            .map(edge => edge.prerequisite_id);
    }

/**
 * Executes arePrerequisitesComplete.
 * @returns {*|Promise<*>} Operation result.
 */
    arePrerequisitesComplete(data, userId, achievementId) {
        return this.getPrerequisites(data, achievementId).every(prerequisiteId =>
            this.getProgressRow(data, userId, prerequisiteId)?.status === 'completed'
        );
    }

/**
 * Executes ensureProgressRows.
 * @returns {*|Promise<*>} Operation result.
 */
    ensureProgressRows(data, userId) {
        for (const achievement of data.achievements) {
            if (this.getProgressRow(data, userId, achievement.achievement_id)) continue;
            data.user_achievements.push({
                progress_key: `${userId}:${achievement.achievement_id}`,
                discord_user_id: String(userId),
                achievement_id: achievement.achievement_id,
                current_exp: 0,
                status: this.arePrerequisitesComplete(data, userId, achievement.achievement_id)
                    ? 'in_progress'
                    : 'locked',
                unlocked_at: null
            });
        }
    }

/**
 * Executes getUserProgress.
 * @returns {*|Promise<*>} Operation result.
 */
    async getUserProgress(guildId, userId) {
        const data = this.readGuild(guildId);
        this.ensureProgressRows(data, userId);
        this.recomputeProgress(data, userId);
        const progress = data.user_achievements
            .filter(row => row.discord_user_id === String(userId))
            .map(row => ({
                ...row,
                achievement: this.getAchievement(data, row.achievement_id),
                prerequisites: this.getPrerequisites(data, row.achievement_id)
            }));
        await this.writeGuild(data);
        return progress;
    }

/**
 * Executes getAccessLevel.
 * @returns {*|Promise<*>} Operation result.
 */
    getAccessLevel(guildId, userId, guildOwnerId, memberRoleIds = []) {
        if (String(userId) === String(guildOwnerId)) return 'admin';
        const bootstrapAdmins = (process.env.BOOTSTRAP_ADMIN_IDS || '')
            .split(',')
            .map(id => id.trim())
            .filter(Boolean);
        if (bootstrapAdmins.includes(String(userId))) return 'admin';

        const data = this.readGuild(guildId);
        const approvedUser = data.approved_users.find(user => user.discord_user_id === String(userId));
        if (approvedUser?.access_level === 'admin') return 'admin';
        if (data.config.mod_role_id && memberRoleIds.includes(data.config.mod_role_id)) {
            return 'moderator';
        }
        return approvedUser?.access_level || null;
    }

/**
 * Executes hasAccess.
 * @returns {*|Promise<*>} Operation result.
 */
    hasAccess(guildId, userId, guildOwnerId, requiredLevel, memberRoleIds = []) {
        const currentLevel = this.getAccessLevel(guildId, userId, guildOwnerId, memberRoleIds);
        return this.accessLevels.indexOf(currentLevel) >= this.accessLevels.indexOf(requiredLevel);
    }

/**
 * Executes setAccess.
 * @returns {*|Promise<*>} Operation result.
 */
    async setAccess(guildId, actorId, userId, accessLevel, notes = '') {
        if (!this.accessLevels.includes(accessLevel)) throw new Error('Access level must be user, moderator, or admin.');
        const data = this.readGuild(guildId);
        const targetId = String(userId);
        const existing = data.approved_users.find(user => user.discord_user_id === targetId);
        if (existing?.access_level === 'admin' && accessLevel !== 'admin' &&
            data.approved_users.filter(user => user.access_level === 'admin').length <= 1) {
            throw new Error('Cannot demote the last configured Skill Tree admin.');
        }
        if (existing) {
            existing.access_level = accessLevel;
            existing.notes = String(notes).slice(0, 500);
            existing.added_by = String(actorId);
        } else {
            data.approved_users.push({
                discord_user_id: targetId,
                access_level: accessLevel,
                added_by: String(actorId),
                notes: String(notes).slice(0, 500),
                created_at: new Date().toISOString()
            });
        }
        this.logAction(data, actorId, 'GRANT_ACCESS', `user:${targetId}`, { access_level: accessLevel });
        await this.writeGuild(data);
        return data.approved_users.find(user => user.discord_user_id === targetId);
    }

/**
 * Executes removeAccess.
 * @returns {*|Promise<*>} Operation result.
 */
    async removeAccess(guildId, actorId, userId) {
        const data = this.readGuild(guildId);
        const targetId = String(userId);
        const target = data.approved_users.find(user => user.discord_user_id === targetId);
        if (!target) throw new Error('That user does not have a Skill Tree access entry.');
        if (target.access_level === 'admin' &&
            data.approved_users.filter(user => user.access_level === 'admin').length <= 1) {
            throw new Error('Cannot remove the last configured Skill Tree admin.');
        }
        data.approved_users = data.approved_users.filter(user => user.discord_user_id !== targetId);
        this.logAction(data, actorId, 'REVOKE_ACCESS', `user:${targetId}`);
        await this.writeGuild(data);
        return target;
    }

/**
 * Executes recomputeProgress.
 * @returns {*|Promise<*>} Operation result.
 */
    recomputeProgress(data, userId) {
        this.ensureProgressRows(data, userId);
        const originalStatuses = new Map(data.achievements.map(achievement => [
            achievement.achievement_id,
            this.getProgressRow(data, userId, achievement.achievement_id).status
        ]));
        let changed;
        let passes = 0;
        do {
            changed = false;
            passes++;
            for (const achievement of data.achievements) {
                const row = this.getProgressRow(data, userId, achievement.achievement_id);
                const prerequisitesComplete = this.arePrerequisitesComplete(data, userId, achievement.achievement_id);
                const nextStatus = !prerequisitesComplete
                    ? 'locked'
                    : row.current_exp >= achievement.goal_exp
                        ? 'completed'
                        : 'in_progress';
                if (row.status !== nextStatus) {
                    row.status = nextStatus;
                    changed = true;
                }
                if (row.status === 'completed' && !row.unlocked_at) row.unlocked_at = new Date().toISOString();
                if (row.status !== 'completed') row.unlocked_at = null;
            }
        } while (changed && passes <= data.achievements.length);

        const changes = [];
        for (const achievement of data.achievements) {
            const progress = this.getProgressRow(data, userId, achievement.achievement_id);
            const priorStatus = originalStatuses.get(achievement.achievement_id);
            if (priorStatus !== progress.status) changes.push({ achievement, progress, priorStatus });
        }
        return changes;
    }

    applyExp(data, userId, achievementId, amount, context = {}) {
        const achievement = this.getAchievement(data, achievementId);
        if (!achievement) throw new Error('That achievement does not exist.');
        this.ensureProgressRows(data, userId);
        const progress = this.getProgressRow(data, userId, achievementId);
        if (amount > 0 && progress.status === 'locked') {
            const error = new Error('This achievement is locked until its prerequisites are completed.');
            error.code = 'SKILL_TREE_ACHIEVEMENT_LOCKED';
            throw error;
        }

        const previousExp = progress.current_exp;
        progress.current_exp = Math.max(0, progress.current_exp + amount);
        const changed = this.recomputeProgress(data, userId);
        const action = context.actionType || (amount < 0 ? 'REVOKE_ACHIEVEMENT' : 'DIRECT_GRANT_EXP');
        this.logAction(data, context.actorId || 'SYSTEM', action, `user_achievement:${userId}:${achievementId}`, {
            amount,
            previous_exp: previousExp,
            current_exp: progress.current_exp,
            status: progress.status,
            reason: context.reason || ''
        });
        return { achievement, progress, changes: changed, previousExp };
    }

/**
 * Executes grantExp.
 * @returns {*|Promise<*>} Operation result.
 */
    async grantExp(guildId, actorId, userId, achievementId, amount, reason = '') {
        if (!Number.isInteger(amount) || amount === 0) throw new Error('EXP amount must be a non-zero whole number.');
        const data = this.readGuild(guildId);
        const result = this.applyExp(data, String(userId), achievementId, amount, {
            actorId,
            reason,
            actionType: 'DIRECT_GRANT_EXP'
        });
        await this.writeGuild(data);
        return result;
    }

/**
 * Executes revokeAchievement.
 * @returns {*|Promise<*>} Operation result.
 */
    async revokeAchievement(guildId, actorId, userId, achievementId, reason = '') {
        const data = this.readGuild(guildId);
        const achievement = this.getAchievement(data, achievementId);
        if (!achievement) throw new Error('That achievement does not exist.');
        this.ensureProgressRows(data, userId);
        const progress = this.getProgressRow(data, userId, achievementId);
        const previousExp = progress.current_exp;
        progress.current_exp = 0;
        const changes = this.recomputeProgress(data, userId);
        this.logAction(data, actorId, 'REVOKE_ACHIEVEMENT', `user_achievement:${userId}:${achievementId}`, {
            previous_exp: previousExp,
            reason
        });
        await this.writeGuild(data);
        return { achievement, progress, changes, previousExp };
    }

/**
 * Executes createRecommendation.
 * @returns {*|Promise<*>} Operation result.
 */
    async createRecommendation(guildId, actorId, targetUserId, achievementId, amount, reason = '') {
        if (!Number.isInteger(amount) || amount < 1) throw new Error('Recommended EXP must be a positive whole number.');
        const data = this.readGuild(guildId);
        if (!this.getAchievement(data, achievementId)) throw new Error('That achievement does not exist.');
        this.ensureProgressRows(data, targetUserId);
        if (this.getProgressRow(data, targetUserId, achievementId).status === 'locked') {
            const error = new Error('This achievement is locked until its prerequisites are completed.');
            error.code = 'SKILL_TREE_ACHIEVEMENT_LOCKED';
            throw error;
        }
        const recommendation = {
            rec_id: randomUUID().replaceAll('-', '').slice(0, 20),
            target_discord_id: String(targetUserId),
            achievement_id: achievementId,
            recommended_exp: amount,
            recommended_by: String(actorId),
            status: 'pending',
            reviewed_by: null,
            reason: String(reason).slice(0, 500),
            created_at: new Date().toISOString()
        };
        data.exp_recommendations.push(recommendation);
        this.logAction(data, actorId, 'RECOMMEND_EXP', `recommendation:${recommendation.rec_id}`, {
            target_discord_id: recommendation.target_discord_id,
            achievement_id: achievementId,
            amount
        });
        await this.writeGuild(data);
        return recommendation;
    }

/**
 * Executes resolveRecommendation.
 * @returns {*|Promise<*>} Operation result.
 */
    async resolveRecommendation(guildId, actorId, recommendationId, approved) {
        const data = this.readGuild(guildId);
        const recommendation = data.exp_recommendations.find(item => item.rec_id === recommendationId);
        if (!recommendation) throw new Error('That EXP recommendation could not be found.');
        if (recommendation.status !== 'pending') throw new Error('That EXP recommendation has already been reviewed.');

        let result;
        if (approved) {
            result = this.applyExp(
                data,
                recommendation.target_discord_id,
                recommendation.achievement_id,
                recommendation.recommended_exp,
                { actorId, actionType: 'APPROVE_EXP' }
            );
        }

        recommendation.status = approved ? 'approved' : 'rejected';
        recommendation.reviewed_by = String(actorId);
        this.logAction(
            data,
            actorId,
            approved ? 'APPROVE_EXP' : 'REJECT_EXP',
            `recommendation:${recommendationId}`
        );
        await this.writeGuild(data);
        return { recommendation, result };
    }

/**
 * Executes markRecommendationDeliveryFailed.
 * @returns {*|Promise<*>} Operation result.
 */
    async markRecommendationDeliveryFailed(guildId, recommendationId, actorId, reason) {
        const data = this.readGuild(guildId);
        const recommendation = data.exp_recommendations.find(item => item.rec_id === recommendationId);
        if (!recommendation || recommendation.status !== 'pending') {
            throw new Error('Pending EXP recommendation could not be marked as undelivered.');
        }
        recommendation.status = 'delivery_failed';
        this.logAction(data, actorId, 'RECOMMENDATION_DELIVERY_FAILED', `recommendation:${recommendationId}`, {
            reason
        });
        await this.writeGuild(data);
        return recommendation;
    }

/**
 * Executes syncAchievements.
 * @returns {*|Promise<*>} Operation result.
 */
    async syncAchievements(guildId, actorId) {
        const data = this.readGuild(guildId);
        const ids = new Set(data.achievements.map(achievement => achievement.achievement_id));
        for (const dependency of data.achievement_dependencies) {
            if (!ids.has(dependency.achievement_id) || !ids.has(dependency.prerequisite_id)) {
                throw new Error(`Invalid prerequisite edge: ${dependency.edge_key}`);
            }
            if (this.hasDependencyPath(data, dependency.prerequisite_id, dependency.achievement_id)) {
                throw new Error(`Prerequisite cycle detected at edge: ${dependency.edge_key}`);
            }
        }
        for (const user of data.user_achievements) {
            if (!ids.has(user.achievement_id)) {
                throw new Error(`Progress references a missing achievement: ${user.achievement_id}`);
            }
        }
        this.logAction(data, actorId, 'SYNC_DATA', `guild:${guildId}`, {
            achievement_count: data.achievements.length,
            dependency_count: data.achievement_dependencies.length
        });
        return this.writeGuild(data);
    }

/**
 * Executes getOrCreateRole.
 * @returns {*|Promise<*>} Operation result.
 */
    async getOrCreateRole(guild, achievement) {
        if (achievement.role_id) {
            const existing = guild.roles.cache.get(achievement.role_id);
            if (existing) return existing;
        }
        const existingByName = guild.roles.cache.find(role => role.name === achievement.title);
        const role = existingByName || await guild.roles.create({
            name: achievement.title,
            permissions: [],
            hoist: false,
            mentionable: true,
            reason: 'Skill Tree achievement role'
        });
        if (achievement.role_id !== role.id) {
            const data = this.readGuild(guild.id);
            const currentAchievement = this.getAchievement(data, achievement.achievement_id);
            if (currentAchievement) {
                currentAchievement.role_id = role.id;
                await this.writeGuild(data);
                achievement.role_id = role.id;
            }
        }
        return role;
    }

/**
 * Executes syncMemberRoles.
 * @returns {*|Promise<*>} Operation result.
 */
    async syncMemberRoles(guild, member, progressChanges) {
        const failures = [];
        for (const change of progressChanges) {
            try {
                const { achievement, progress, priorStatus } = change;
                if (progress.status === 'completed') {
                    const role = await this.getOrCreateRole(guild, achievement);
                    if (!member.roles.cache.has(role.id)) {
                        await member.roles.add(role, 'Skill Tree achievement completed');
                    }
                } else if (priorStatus === 'completed' && achievement.role_id &&
                    member.roles.cache.has(achievement.role_id)) {
                    await member.roles.remove(achievement.role_id, 'Skill Tree achievement no longer completed');
                }
            } catch (error) {
                logger.error('Unable to synchronize Skill Tree achievement role', {
                    guildId: guild.id,
                    userId: member.id,
                    achievementId: change.achievement.achievement_id,
                    error: error.message
                });
                failures.push({ achievement: change.achievement.title, error: error.message });
            }
        }
        return failures;
    }
}

module.exports = ProgressionService;
