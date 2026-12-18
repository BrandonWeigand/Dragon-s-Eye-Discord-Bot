/**
 * @file projects/WouldYouRather/services/WouldYouRatherService.js
 * @summary Stateful project-domain service implementing persistence and feature rules.
 * @description Maintained source file in the DiscordBot v2 CommonJS application.
 */

const fs = require('node:fs');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const AppPaths = require('../../../utils/appPaths');
const sheetsStateMirror = require('../../../utils/google/sheets');
const EloMatchmaker = require('./EloMatchmaker');

const DEFAULT_CONFIG = Object.freeze({
    default_channel_id: null,
    k_factor: 32,
    matchmaking_pool_size: 5
});
const MAX_TIMER_DELAY = 2 ** 31 - 1;

/**
 * WouldYouRatherService application class.
 */
class WouldYouRatherService {
    constructor(options = {}) {
        this.dataDirectory = path.resolve(
            options.dataDirectory || path.join(new AppPaths().getCacheDirectory(), 'wouldYouRather')
        );
        this.now = options.now || (() => Date.now());
        this.matchmaker = options.matchmaker || new EloMatchmaker(options.random);
        this.timers = new Map();
        this.messageUpdates = new Set();
        this.sweepTimer = null;
        this.schedulerPausedForAuthFailure = false;
        this.client = null;
    }

/**
 * Executes createGuildState.
 * @returns {*|Promise<*>} Operation result.
 */
    createGuildState(guildId) {
        return {
            schema_version: 1,
            guild_id: guildId,
            config: { ...DEFAULT_CONFIG },
            scenarios: [],
            polls: [],
            access: {},
            audit_logs: []
        };
    }

/**
 * Executes getGuildPath.
 * @returns {*|Promise<*>} Operation result.
 */
    getGuildPath(guildId) {
        if (!/^\d{1,32}$/.test(String(guildId))) throw new Error('A valid guild ID is required.');
        return path.join(this.dataDirectory, `${guildId}.json`);
    }

/**
 * Executes readGuild.
 * @returns {*|Promise<*>} Operation result.
 */
    readGuild(guildId) {
        const filePath = this.getGuildPath(guildId);
        if (!fs.existsSync(filePath)) return this.createGuildState(String(guildId));
        const state = JSON.parse(fs.readFileSync(filePath, 'utf8'));
        if (state.guild_id !== String(guildId) || !Array.isArray(state.scenarios) ||
            !Array.isArray(state.polls) || !state.access || typeof state.access !== 'object') {
            throw new Error(`Would You Rather data for guild ${guildId} is invalid.`);
        }
        state.config = { ...DEFAULT_CONFIG, ...(state.config || {}) };
        state.audit_logs ||= [];
        return state;
    }

/**
 * Executes writeGuild.
 * @returns {*|Promise<*>} Operation result.
 */
    async writeGuild(state) {
        if (sheetsStateMirror.isConfigured(state.guild_id)) {
            await sheetsStateMirror.writeSnapshot(
                `WouldYouRather/${state.guild_id}.json`,
                JSON.stringify(state),
                state.guild_id
            );
        }
        const filePath = this.getGuildPath(state.guild_id);
        fs.mkdirSync(path.dirname(filePath), { recursive: true });
        const tempPath = `${filePath}.${process.pid}.${randomUUID()}.tmp`;
        try {
            fs.writeFileSync(tempPath, JSON.stringify(state, null, 2), { encoding: 'utf8', mode: 0o600 });
            fs.renameSync(tempPath, filePath);
        } finally {
            if (fs.existsSync(tempPath)) fs.rmSync(tempPath, { force: true });
        }
        return state;
    }

    record(state, actorId, action, target, payload = {}) {
        state.audit_logs.push({
            log_id: randomUUID(),
            actor_discord_id: String(actorId || 'SYSTEM'),
            action_type: action,
            target_entity: target,
            payload,
            created_at: new Date(this.now()).toISOString()
        });
    }

    async setupGuild(guildId, actorId, options = {}) {
        const state = this.readGuild(guildId);
        const config = {
            default_channel_id: options.defaultChannelId ?? state.config.default_channel_id,
            k_factor: options.kFactor ?? state.config.k_factor,
            matchmaking_pool_size: options.matchmakingPoolSize ?? state.config.matchmaking_pool_size
        };
        this.validateConfig(config);
        state.config = config;
        if (actorId && !state.access[actorId]) {
            state.access[actorId] = { level: 'admin', added_by: 'GUILD_SETUP', notes: 'Initial guild administrator' };
        }
        this.record(state, actorId, 'SETUP_GUILD', `guild:${guildId}`, config);
        return this.writeGuild(state);
    }

/**
 * Executes syncGuild.
 * @returns {*|Promise<*>} Operation result.
 */
    async syncGuild(guildId, actorId) {
        const state = this.readGuild(guildId);
        this.validateConfig(state.config);
        const scenarioIds = new Set();
        for (const scenario of state.scenarios) {
            if (!scenario.scenario_id || scenarioIds.has(scenario.scenario_id) ||
                !Number.isFinite(scenario.elo_rating) || !['active', 'removed'].includes(scenario.status)) {
                throw new Error('Scenario data is inconsistent. Fix the local guild data before syncing.');
            }
            scenarioIds.add(scenario.scenario_id);
        }
        const pollIds = new Set();
        for (const poll of state.polls) {
            if (!poll.poll_id || pollIds.has(poll.poll_id) ||
                !['active', 'completed', 'invalid_quorum', 'cancelled'].includes(poll.status)) {
                throw new Error('Poll data is inconsistent. Fix the local guild data before syncing.');
            }
            pollIds.add(poll.poll_id);
        }
        this.record(state, actorId, 'SYNC_LOCAL_DATA', `guild:${guildId}`, {
            scenarios: state.scenarios.length,
            polls: state.polls.length
        });
        return this.writeGuild(state);
    }

/**
 * Executes validateConfig.
 * @returns {*|Promise<*>} Operation result.
 */
    validateConfig(config) {
        if (!Number.isInteger(config.k_factor) || config.k_factor < 1 || config.k_factor > 100) {
            throw new Error('K-factor must be an integer from 1 to 100.');
        }
        if (!Number.isInteger(config.matchmaking_pool_size) || config.matchmaking_pool_size < 1 ||
            config.matchmaking_pool_size > 25) {
            throw new Error('Matchmaking pool size must be an integer from 1 to 25.');
        }
    }

/**
 * Executes addScenario.
 * @returns {*|Promise<*>} Operation result.
 */
    async addScenario(guildId, actorId, prompt, initialRating = 1200) {
        const text = String(prompt || '').trim();
        if (!text || text.length > 250) throw new Error('Scenario prompts must contain 1–250 characters.');
        if (!Number.isInteger(initialRating) || initialRating < 100 || initialRating > 3000) {
            throw new Error('Initial Elo must be an integer from 100 to 3000.');
        }
        const state = this.readGuild(guildId);
        const scenario = {
            scenario_id: `wyr_${randomUUID().replace(/-/g, '').slice(0, 10)}`,
            prompt_text: text,
            elo_rating: initialRating,
            matches_played: 0,
            wins: 0,
            losses: 0,
            status: 'active',
            created_by: String(actorId),
            created_at: new Date(this.now()).toISOString()
        };
        state.scenarios.push(scenario);
        this.record(state, actorId, 'ADD_SCENARIO', `scenario:${scenario.scenario_id}`, { prompt: text });
        await this.writeGuild(state);
        return scenario;
    }

/**
 * Executes removeScenario.
 * @returns {*|Promise<*>} Operation result.
 */
    async removeScenario(guildId, actorId, scenarioId, reason = '') {
        const state = this.readGuild(guildId);
        const scenario = state.scenarios.find(item => item.scenario_id === scenarioId);
        if (!scenario || scenario.status !== 'active') throw new Error('That active scenario could not be found.');
        scenario.status = 'removed';
        scenario.removed_at = new Date(this.now()).toISOString();
        scenario.removed_by = String(actorId);
        this.record(state, actorId, 'REMOVE_SCENARIO', `scenario:${scenarioId}`, { reason });
        await this.writeGuild(state);
        return scenario;
    }

/**
 * Executes listScenarios.
 * @returns {*|Promise<*>} Operation result.
 */
    listScenarios(guildId, sort = 'elo_desc') {
        const scenarios = this.readGuild(guildId).scenarios.filter(item => item.status === 'active');
        const comparators = {
            elo_desc: (a, b) => b.elo_rating - a.elo_rating,
            elo_asc: (a, b) => a.elo_rating - b.elo_rating,
            newest: (a, b) => b.created_at.localeCompare(a.created_at)
        };
        return scenarios.sort(comparators[sort] || comparators.elo_desc);
    }

/**
 * Executes getScenarioChoices.
 * @returns {*|Promise<*>} Operation result.
 */
    getScenarioChoices(guildId, query = '') {
        const normalized = String(query).toLowerCase();
        return this.listScenarios(guildId)
            .filter(item => item.scenario_id.toLowerCase().includes(normalized) ||
                item.prompt_text.toLowerCase().includes(normalized))
            .slice(0, 25);
    }

/**
 * Executes startPoll.
 * @returns {*|Promise<*>} Operation result.
 */
    async startPoll(guildId, actorId, options) {
        const duration = Number(options.durationMinutes);
        const minVotes = Number(options.minVotes);
        if (!Number.isInteger(duration) || duration < 1 || duration > 10080) {
            throw new Error('Poll duration must be from 1 to 10080 minutes.');
        }
        if (!Number.isInteger(minVotes) || minVotes < 1) throw new Error('Minimum votes must be at least 1.');
        const state = this.readGuild(guildId);
        const { scenarioA, scenarioB } = this.matchmaker.choosePair(
            state.scenarios,
            options.scenarioAId,
            options.scenarioBId,
            state.config.matchmaking_pool_size
        );
        const createdAt = this.now();
        const poll = {
            poll_id: randomUUID().replace(/-/g, '').slice(0, 12),
            channel_id: String(options.channelId || state.config.default_channel_id || ''),
            message_id: null,
            scenario_a_id: scenarioA.scenario_id,
            scenario_b_id: scenarioB.scenario_id,
            min_votes: minVotes,
            duration_minutes: duration,
            expires_at: new Date(createdAt + duration * 60_000).toISOString(),
            status: 'active',
            votes: {},
            votes_a: 0,
            votes_b: 0,
            elo_delta: 0,
            created_by: String(actorId),
            created_at: new Date(createdAt).toISOString()
        };
        state.polls.push(poll);
        this.record(state, actorId, 'START_POLL', `poll:${poll.poll_id}`, {
            scenario_a_id: scenarioA.scenario_id,
            scenario_b_id: scenarioB.scenario_id,
            min_votes: minVotes,
            expires_at: poll.expires_at
        });
        await this.writeGuild(state);
        return { poll, scenarioA, scenarioB };
    }

/**
 * Executes attachPollMessage.
 * @returns {*|Promise<*>} Operation result.
 */
    async attachPollMessage(guildId, pollId, messageId, channelId) {
        const state = this.readGuild(guildId);
        const poll = this.requireActivePoll(state, pollId);
        poll.message_id = String(messageId);
        if (channelId) poll.channel_id = String(channelId);
        await this.writeGuild(state);
        this.schedulePoll(guildId, poll);
        return poll;
    }

/**
 * Executes getPoll.
 * @returns {*|Promise<*>} Operation result.
 */
    getPoll(guildId, pollId) {
        return this.readGuild(guildId).polls.find(poll => poll.poll_id === pollId) || null;
    }

/**
 * Executes listActivePolls.
 * @returns {*|Promise<*>} Operation result.
 */
    listActivePolls(guildId) {
        return this.readGuild(guildId).polls.filter(poll => poll.status === 'active');
    }

/**
 * Executes vote.
 * @returns {*|Promise<*>} Operation result.
 */
    async vote(guildId, pollId, userId, choice) {
        if (!['A', 'B'].includes(choice)) throw new Error('Vote must be A or B.');
        const state = this.readGuild(guildId);
        const poll = this.requireActivePoll(state, pollId);
        if (Date.parse(poll.expires_at) <= this.now()) {
            return { expired: true, poll: await this.closePollInState(state, poll, 'SYSTEM_EXPIRY') };
        }
        const previousVote = poll.votes[userId]?.choice;
        poll.votes[userId] = { choice, voted_at: new Date(this.now()).toISOString() };
        this.updateTallies(poll);
        await this.writeGuild(state);
        return { expired: false, previousVote, poll, ...this.getPollScenarios(state, poll) };
    }

/**
 * Executes endPoll.
 * @returns {*|Promise<*>} Operation result.
 */
    async endPoll(guildId, actorId, pollId) {
        const state = this.readGuild(guildId);
        const poll = this.requireActivePoll(state, pollId);
        await this.closePollInState(state, poll, actorId);
        this.cancelPollTimer(guildId, pollId);
        return { poll, ...this.getPollScenarios(state, poll) };
    }

/**
 * Executes cancelPoll.
 * @returns {*|Promise<*>} Operation result.
 */
    async cancelPoll(guildId, actorId, pollId, reason = '') {
        const state = this.readGuild(guildId);
        const poll = this.requireActivePoll(state, pollId);
        poll.status = 'cancelled';
        poll.closed_at = new Date(this.now()).toISOString();
        poll.results_message_synced = !poll.message_id;
        this.record(state, actorId, 'CANCEL_POLL', `poll:${poll.poll_id}`, { reason });
        await this.writeGuild(state);
        this.cancelPollTimer(guildId, pollId);
        return poll;
    }

/**
 * Executes closePollInState.
 * @returns {*|Promise<*>} Operation result.
 */
    async closePollInState(state, poll, actorId) {
        if (poll.status !== 'active') return poll;
        this.updateTallies(poll);
        const totalVotes = poll.votes_a + poll.votes_b;
        const scenarioA = state.scenarios.find(item => item.scenario_id === poll.scenario_a_id);
        const scenarioB = state.scenarios.find(item => item.scenario_id === poll.scenario_b_id);
        if (!scenarioA || !scenarioB) throw new Error('Poll references a missing scenario.');

        if (totalVotes < poll.min_votes) {
            poll.status = 'invalid_quorum';
            this.record(state, actorId, 'INVALIDATE_POLL', `poll:${poll.poll_id}`, {
                votes_a: poll.votes_a, votes_b: poll.votes_b, min_votes: poll.min_votes
            });
        } else {
            poll.status = 'completed';
            const result = this.matchmaker.calculateRatings(
                scenarioA.elo_rating,
                scenarioB.elo_rating,
                poll.votes_a,
                poll.votes_b,
                state.config.k_factor
            );
            scenarioA.elo_rating = result.ratingA;
            scenarioB.elo_rating = result.ratingB;
            scenarioA.matches_played++;
            scenarioB.matches_played++;
            if (result.winner === 'A') {
                scenarioA.wins++;
                scenarioB.losses++;
            } else if (result.winner === 'B') {
                scenarioB.wins++;
                scenarioA.losses++;
            }
            poll.elo_delta = result.deltaA;
            poll.winner = result.winner;
            poll.rating_changes = { A: result.deltaA, B: result.deltaB };
            this.record(state, actorId, 'ELO_UPDATE', `poll:${poll.poll_id}`, {
                scenario_a: { id: scenarioA.scenario_id, delta: result.deltaA, rating: result.ratingA },
                scenario_b: { id: scenarioB.scenario_id, delta: result.deltaB, rating: result.ratingB },
                winner: result.winner
            });
        }
        poll.closed_at = new Date(this.now()).toISOString();
        poll.results_message_synced = !poll.message_id;
        this.record(state, actorId, 'CLOSE_POLL', `poll:${poll.poll_id}`, {
            status: poll.status, votes_a: poll.votes_a, votes_b: poll.votes_b
        });
        await this.writeGuild(state);
        this.cancelPollTimer(state.guild_id, poll.poll_id);
        return poll;
    }

/**
 * Executes getPollScenarios.
 * @returns {*|Promise<*>} Operation result.
 */
    getPollScenarios(state, poll) {
        return {
            scenarioA: state.scenarios.find(item => item.scenario_id === poll.scenario_a_id),
            scenarioB: state.scenarios.find(item => item.scenario_id === poll.scenario_b_id)
        };
    }

/**
 * Executes requireActivePoll.
 * @returns {*|Promise<*>} Operation result.
 */
    requireActivePoll(state, pollId) {
        const poll = state.polls.find(item => item.poll_id === pollId);
        if (!poll || poll.status !== 'active') throw new Error('That poll is not active.');
        return poll;
    }

/**
 * Executes updateTallies.
 * @returns {*|Promise<*>} Operation result.
 */
    updateTallies(poll) {
        let votesA = 0;
        let votesB = 0;
        for (const vote of Object.values(poll.votes || {})) {
            if (vote.choice === 'A') votesA++;
            if (vote.choice === 'B') votesB++;
        }
        poll.votes_a = votesA;
        poll.votes_b = votesB;
    }

/**
 * Executes grantAccess.
 * @returns {*|Promise<*>} Operation result.
 */
    async grantAccess(guildId, actorId, userId, level, notes = '') {
        if (!['moderator', 'admin'].includes(level)) throw new Error('Access level must be moderator or admin.');
        const state = this.readGuild(guildId);
        const currentEntry = state.access[userId];
        if (currentEntry?.level === 'admin' && level !== 'admin' &&
            Object.values(state.access).filter(item => item.level === 'admin').length <= 1) {
            throw new Error('The last configured admin cannot be demoted.');
        }
        state.access[userId] = {
            level,
            added_by: String(actorId),
            notes: String(notes).slice(0, 250),
            created_at: new Date(this.now()).toISOString()
        };
        this.record(state, actorId, 'GRANT_ACCESS', `user:${userId}`, { level, notes });
        await this.writeGuild(state);
        return state.access[userId];
    }

/**
 * Executes revokeAccess.
 * @returns {*|Promise<*>} Operation result.
 */
    async revokeAccess(guildId, actorId, userId) {
        const state = this.readGuild(guildId);
        const entry = state.access[userId];
        if (!entry) throw new Error('That user does not have configured Would You Rather access.');
        if (entry.level === 'admin' && Object.values(state.access).filter(item => item.level === 'admin').length <= 1) {
            throw new Error('The last configured admin cannot be removed.');
        }
        delete state.access[userId];
        this.record(state, actorId, 'REVOKE_ACCESS', `user:${userId}`, { level: entry.level });
        await this.writeGuild(state);
        return entry;
    }

/**
 * Executes hasAccess.
 * @returns {*|Promise<*>} Operation result.
 */
    hasAccess(guildId, userId, ownerId, requiredLevel) {
        if (userId === ownerId || this.getBootstrapAdminIds().has(String(userId))) return true;
        const level = this.readGuild(guildId).access[userId]?.level;
        if (requiredLevel === 'admin') return level === 'admin';
        if (requiredLevel === 'moderator') return level === 'admin' || level === 'moderator';
        return true;
    }

/**
 * Executes getBootstrapAdminIds.
 * @returns {*|Promise<*>} Operation result.
 */
    getBootstrapAdminIds() {
        return new Set((process.env.BOOTSTRAP_ADMIN_IDS || '').split(',').map(id => id.trim()).filter(Boolean));
    }

/**
 * Executes getPollCounts.
 * @returns {*|Promise<*>} Operation result.
 */
    getPollCounts(poll) {
        this.updateTallies(poll);
        return { a: poll.votes_a, b: poll.votes_b, total: poll.votes_a + poll.votes_b };
    }

/**
 * Executes markResultsPublished.
 * @returns {*|Promise<*>} Operation result.
 */
    async markResultsPublished(guildId, pollId) {
        const state = this.readGuild(guildId);
        const poll = state.polls.find(item => item.poll_id === pollId);
        if (!poll || poll.status === 'active') return false;
        poll.results_message_synced = true;
        await this.writeGuild(state);
        return true;
    }

/**
 * Executes getGuildIds.
 * @returns {*|Promise<*>} Operation result.
 */
    getGuildIds() {
        if (!fs.existsSync(this.dataDirectory)) return [];
        return fs.readdirSync(this.dataDirectory)
            .filter(name => /^\d{1,32}\.json$/.test(name))
            .map(name => name.slice(0, -5));
    }

/**
 * Executes startScheduler.
 * @returns {*|Promise<*>} Operation result.
 */
    startScheduler(client) {
        if (this.client === client && this.sweepTimer) return;
        this.stopScheduler();
        this.schedulerPausedForAuthFailure = false;
        this.client = client;
        for (const guildId of this.getGuildIds()) {
            try {
                for (const poll of this.listActivePolls(guildId)) this.schedulePoll(guildId, poll);
            } catch (error) {
                require('../../../utils/logger').error('Unable to restore Would You Rather poll timers', {
                    guildId, error: error.message
                });
            }
        }
        void this.sweepExpiredPolls().catch(error =>
            require('../../../utils/logger').error('Unable to sweep Would You Rather polls', { error: error.message })
        );
        this.sweepTimer = setInterval(() => {
            void this.sweepExpiredPolls().catch(error =>
                require('../../../utils/logger').error('Unable to sweep Would You Rather polls', { error: error.message })
            );
        }, 60_000);
        this.sweepTimer.unref?.();
    }

/**
 * Executes schedulePoll.
 * @returns {*|Promise<*>} Operation result.
 */
    schedulePoll(guildId, poll) {
        if (poll.status !== 'active') return;
        const key = `${guildId}:${poll.poll_id}`;
        this.cancelPollTimer(guildId, poll.poll_id);
        const remaining = Math.max(0, Date.parse(poll.expires_at) - this.now());
        const timer = setTimeout(() => {
            this.timers.delete(key);
            if (remaining > MAX_TIMER_DELAY) this.schedulePoll(guildId, poll);
            else this.expirePoll(guildId, poll.poll_id);
        }, Math.min(remaining, MAX_TIMER_DELAY));
        timer.unref?.();
        this.timers.set(key, timer);
    }

/**
 * Executes refreshGuildPollTimers.
 * @returns {*|Promise<*>} Operation result.
 */
    refreshGuildPollTimers(guildId) {
        const normalizedGuildId = String(guildId);
        const prefix = `${normalizedGuildId}:`;
        for (const [key, timer] of this.timers) {
            if (!key.startsWith(prefix)) continue;
            clearTimeout(timer);
            this.timers.delete(key);
        }
        for (const poll of this.listActivePolls(normalizedGuildId)) {
            this.schedulePoll(normalizedGuildId, poll);
        }
    }

/**
 * Executes cancelPollTimer.
 * @returns {*|Promise<*>} Operation result.
 */
    cancelPollTimer(guildId, pollId) {
        const key = `${guildId}:${pollId}`;
        const timer = this.timers.get(key);
        if (timer) clearTimeout(timer);
        this.timers.delete(key);
    }

/**
 * Executes sweepExpiredPolls.
 * @returns {*|Promise<*>} Operation result.
 */
    async sweepExpiredPolls() {
        if (this.schedulerPausedForAuthFailure) return;
        for (const guildId of this.getGuildIds()) {
            let polls;
            try {
                polls = this.listActivePolls(guildId);
            } catch (error) {
                require('../../../utils/logger').error('Unable to sweep Would You Rather polls', {
                    guildId, error: error.message
                });
                continue;
            }
            for (const poll of polls) {
                if (Date.parse(poll.expires_at) <= this.now()) {
                    await this.expirePoll(guildId, poll.poll_id);
                    if (this.schedulerPausedForAuthFailure) return;
                } else {
                    this.schedulePoll(guildId, poll);
                }
            }
            const unpublished = this.readGuild(guildId).polls.filter(poll =>
                poll.status !== 'active' && !poll.results_message_synced && poll.channel_id && poll.message_id
            );
            for (const poll of unpublished) {
                const state = this.readGuild(guildId);
                this.updateExpiredMessage({ poll, ...this.getPollScenarios(state, poll) }, guildId)
                    .catch(error => require('../../../utils/logger').warn('Could not retry a Would You Rather results update', {
                        guildId, pollId: poll.poll_id, error: error.message
                    }));
            }
        }
    }

/**
 * Executes expirePoll.
 * @returns {*|Promise<*>} Operation result.
 */
    async expirePoll(guildId, pollId) {
        if (this.schedulerPausedForAuthFailure) return;
        let result;
        try {
            result = await this.endPoll(guildId, 'SYSTEM_EXPIRY', pollId);
        } catch (error) {
            if (['GOOGLE_OAUTH_INVALID_GRANT', 'GOOGLE_HOSTED_AUTH_NOT_CONFIGURED'].includes(error.code)) {
                if (!this.schedulerPausedForAuthFailure) {
                    this.schedulerPausedForAuthFailure = true;
                    this.stopScheduler();
                    require('../../../utils/logger').error(
                        'Paused Would You Rather expiry scheduler because Google host authentication must be corrected',
                        { guildId, pollId, error: error.message }
                    );
                }
                return;
            }
            if (error.message !== 'That poll is not active.') {
                require('../../../utils/logger').error('Unable to expire Would You Rather poll', {
                    guildId, pollId, error: error.message
                });
            }
            return;
        }
        if (this.client && result.poll.channel_id && result.poll.message_id) {
            this.updateExpiredMessage(result, guildId).catch(error =>
                require('../../../utils/logger').warn('Could not update an expired Would You Rather message', {
                    guildId, pollId, error: error.message
                })
            );
        }
    }

/**
 * Executes updateExpiredMessage.
 * @returns {*|Promise<*>} Operation result.
 */
    async updateExpiredMessage(result, guildId) {
        const key = `${guildId}:${result.poll.poll_id}`;
        if (this.messageUpdates.has(key)) return;
        this.messageUpdates.add(key);
        try {
            const channel = await this.client.channels.fetch(result.poll.channel_id);
            if (!channel?.messages) return;
            const message = await channel.messages.fetch(result.poll.message_id);
            await message.edit(this.renderPollMessage(result, false));
            await this.markResultsPublished(guildId, result.poll.poll_id);
        } finally {
            this.messageUpdates.delete(key);
        }
    }

/**
 * Executes stopScheduler.
 * @returns {*|Promise<*>} Operation result.
 */
    stopScheduler() {
        if (this.sweepTimer) clearInterval(this.sweepTimer);
        this.sweepTimer = null;
        for (const timer of this.timers.values()) clearTimeout(timer);
        this.timers.clear();
        this.client = null;
    }

    renderPollMessage({ poll, scenarioA, scenarioB }, active = poll.status === 'active') {
        const { EmbedBuilder, ActionRowBuilder, ButtonBuilder, ButtonStyle } = require('discord.js');
        const total = poll.votes_a + poll.votes_b;
        const buttonLabel = text => text.length <= 80 ? text : `${text.slice(0, 79).trimEnd()}…`;
        const buttons = [
            new ButtonBuilder()
                .setCustomId(`WouldYouRather:vote:${poll.poll_id}:A`)
                .setLabel(buttonLabel(scenarioA.prompt_text))
                .setStyle(active ? ButtonStyle.Primary : poll.winner === 'A' ? ButtonStyle.Success : ButtonStyle.Secondary)
                .setDisabled(!active),
            new ButtonBuilder()
                .setCustomId(`WouldYouRather:vote:${poll.poll_id}:B`)
                .setLabel(buttonLabel(scenarioB.prompt_text))
                .setStyle(!active && poll.winner === 'B' ? ButtonStyle.Success : ButtonStyle.Secondary)
                .setDisabled(!active)
        ];
        const description = active
            ? `${scenarioA.prompt_text}\n\n**OR**\n\n${scenarioB.prompt_text}`
            : poll.status === 'cancelled'
                ? `This poll was cancelled. **${total}** votes were recorded; scenario ratings were not changed.`
                : poll.status === 'invalid_quorum'
                    ? `Voting closed with **${total}/${poll.min_votes}** votes. There were not enough votes to update Elo.`
                    : `Voting closed with **${total}** votes. ${poll.winner ? `Option ${poll.winner} won.` : 'The poll was tied.'}\n` +
                        `Elo: A ${poll.rating_changes?.A >= 0 ? '+' : ''}${poll.rating_changes?.A ?? 0}, ` +
                        `B ${poll.rating_changes?.B >= 0 ? '+' : ''}${poll.rating_changes?.B ?? 0}.`;
        const embed = new EmbedBuilder()
            .setColor(active ? 0x5865f2 : poll.status === 'invalid_quorum' ? 0xed4245 : poll.status === 'cancelled' ? 0x747f8d : 0x57f287)
            .setTitle(active ? '🤔 Would You Rather…' : poll.status === 'invalid_quorum'
                ? '⚠️ Poll closed — insufficient votes'
                : poll.status === 'cancelled' ? '🚫 Poll cancelled' : '📊 Poll closed — results')
            .setDescription(description);
        if (active) {
            embed.addFields(
                { name: 'Minimum responses', value: String(poll.min_votes), inline: true },
                { name: 'Time remaining', value: `<t:${Math.floor(Date.parse(poll.expires_at) / 1000)}:R>`, inline: true }
            );
        } else {
            embed.addFields(
                { name: 'A Elo', value: String(scenarioA.elo_rating), inline: true },
                { name: 'B Elo', value: String(scenarioB.elo_rating), inline: true },
                { name: 'Minimum votes', value: String(poll.min_votes), inline: true },
                { name: 'Votes cast', value: String(total), inline: true }
            );
        }
        return { embeds: [embed], components: [new ActionRowBuilder().addComponents(buttons)] };
    }
}

module.exports = WouldYouRatherService;
