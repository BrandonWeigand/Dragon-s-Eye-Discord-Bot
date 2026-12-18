/**
 * @file projects/WouldYouRather/test.js
 * @summary Node test suite for this project.
 * @description Maintained source file in the DiscordBot v2 CommonJS application.
 */

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const test = require('node:test');
const command = require('./wyr.discord-command');
const interactionEvent = require('./events/interactionCreate.discord-event');
const EloMatchmaker = require('./services/EloMatchmaker');
const WouldYouRatherService = require('./services/WouldYouRatherService');
const sheetsStateMirror = require('../../utils/google/sheets');

/**
 * Implements createService.
 * @returns {*} Operation result.
 */
function createService(t, options = {}) {
    const dataDirectory = path.join(__dirname, `.test-data-${process.pid}-${randomUUID()}`);
    t.after(() => fs.rmSync(dataDirectory, { recursive: true, force: true }));
    return new WouldYouRatherService({ dataDirectory, ...options });
}

/**
 * Implements addScenarios.
 * @returns {*} Operation result.
 */
async function addScenarios(service, guildId, actorId = '90001') {
    const a = await service.addScenario(guildId, actorId, 'Always sing instead of speaking', 1200);
    const b = await service.addScenario(guildId, actorId, 'Only whisper for a year', 1200);
    return { a, b };
}

test('Would You Rather command registers a grouped /wyr command', () => {
    const definition = command.data.toJSON();
    assert.equal(definition.name, 'wyr');
    assert.ok(definition.options.some(option => option.name === 'scenario'));
    assert.ok(definition.options.some(option => option.name === 'poll'));
    assert.equal(typeof command.execute, 'function');
    assert.equal(typeof command.autocomplete, 'function');
});

test('Elo matchmaking chooses randomly from the closest rating band', () => {
    const scenarios = [
        { scenario_id: 'a', elo_rating: 1200, status: 'active' },
        { scenario_id: 'b', elo_rating: 1195, status: 'active' },
        { scenario_id: 'c', elo_rating: 1202, status: 'active' },
        { scenario_id: 'd', elo_rating: 1450, status: 'active' }
    ];
    const matchmaker = new EloMatchmaker(() => 0);

    assert.deepEqual(
        matchmaker.choosePair(scenarios, 'a', undefined, 2),
        { scenarioA: scenarios[0], scenarioB: scenarios[2] }
    );
    assert.deepEqual(
        matchmaker.choosePair(scenarios, undefined, 'a', 2),
        { scenarioA: scenarios[1], scenarioB: scenarios[0] }
    );
    assert.throws(() => matchmaker.choosePair(scenarios, 'a', 'a'), /different scenarios/);
});

test('guild state is isolated, durable, and scenario removal preserves history', async t => {
    const service = createService(t);
    const scenario = await service.addScenario('10001', '90001', 'A scenario');
    await service.addScenario('10002', '90002', 'Another guild scenario');

    const reloaded = new WouldYouRatherService({ dataDirectory: service.dataDirectory });
    assert.equal(reloaded.listScenarios('10001')[0].scenario_id, scenario.scenario_id);
    assert.equal(reloaded.listScenarios('10002').length, 1);
    await reloaded.removeScenario('10001', '90001', scenario.scenario_id, 'retired');
    assert.equal(reloaded.listScenarios('10001').length, 0);
    assert.equal(reloaded.readGuild('10001').scenarios[0].status, 'removed');
    assert.equal(reloaded.readGuild('10001').audit_logs.at(-1).action_type, 'REMOVE_SCENARIO');
});

test('votes can be changed and a quorum poll updates Elo and records results once', async t => {
    const service = createService(t);
    const { a, b } = await addScenarios(service, '10003');
    const { poll } = await service.startPoll('10003', '90001', {
        durationMinutes: 60, minVotes: 2, scenarioAId: a.scenario_id, scenarioBId: b.scenario_id
    });

    await service.vote('10003', poll.poll_id, '90002', 'A');
    const changed = await service.vote('10003', poll.poll_id, '90002', 'B');
    assert.equal(changed.previousVote, 'A');
    await service.vote('10003', poll.poll_id, '90003', 'A');
    const result = await service.endPoll('10003', '90001', poll.poll_id);

    assert.equal(result.poll.status, 'completed');
    assert.equal(result.poll.votes_a, 1);
    assert.equal(result.poll.votes_b, 1);
    assert.equal(result.scenarioA.matches_played, 1);
    assert.equal(result.scenarioA.elo_rating, 1200);
    await assert.rejects(service.endPoll('10003', '90001', poll.poll_id), /not active/);
});

test('WouldYouRather buttons record votes and refresh the live poll message', async t => {
    const service = createService(t);
    const { a, b } = await addScenarios(service, '10008');
    const { poll } = await service.startPoll('10008', '90001', {
        durationMinutes: 60, minVotes: 1, scenarioAId: a.scenario_id, scenarioBId: b.scenario_id
    });
    await service.attachPollMessage('10008', poll.poll_id, '70008', '60008');
    let updatedMessage;
    let privateReceipt;
    const interaction = {
        customId: `WouldYouRather:vote:${poll.poll_id}:A`,
        guildId: '10008',
        user: { id: '90002' },
        replied: false,
        deferred: false,
/**
 * Executes update.
 * @returns {*|Promise<*>} Operation result.
 */
        async update(payload) {
            updatedMessage = payload;
            this.replied = true;
        },
/**
 * Executes followUp.
 * @returns {*|Promise<*>} Operation result.
 */
        async followUp(payload) {
            privateReceipt = payload;
        }
    };

    await interactionEvent.handleVote(interaction, service);
    service.stopScheduler();
    assert.equal(service.getPoll('10008', poll.poll_id).votes['90002'].choice, 'A');
    assert.equal(updatedMessage.components[0].components[0].data.custom_id, `WouldYouRather:vote:${poll.poll_id}:A`);
    assert.equal(updatedMessage.components[0].components[0].data.label, a.prompt_text);
    assert.equal(updatedMessage.components[0].components[1].data.label, b.prompt_text);
    assert.equal(updatedMessage.embeds[0].data.description, `${a.prompt_text}\n\n**OR**\n\n${b.prompt_text}`);
    assert.deepEqual(updatedMessage.embeds[0].data.fields.map(field => field.name), [
        'Minimum responses',
        'Time remaining'
    ]);
    assert.equal(privateReceipt.content, `Your vote for "${a.prompt_text}" is recorded.`);
});

test('Would You Rather option labels fit Discord limits while the embed keeps full text', async t => {
    const service = createService(t);
    const longPrompt = 'Would you rather '.padEnd(250, 'x');
    const a = await service.addScenario('10010', '90010', longPrompt);
    const b = await service.addScenario('10010', '90010', 'Take the other option');
    const { poll } = await service.startPoll('10010', '90010', {
        durationMinutes: 60, minVotes: 1, scenarioAId: a.scenario_id, scenarioBId: b.scenario_id
    });

    const message = service.renderPollMessage({ poll, scenarioA: a, scenarioB: b });
    const firstButtonLabel = message.components[0].components[0].data.label;

    assert.equal(firstButtonLabel.length, 80);
    assert.ok(firstButtonLabel.endsWith('…'));
    assert.ok(message.embeds[0].data.description.includes(longPrompt));
});

test('polls below quorum close without changing scenario ratings or records', async t => {
    const service = createService(t);
    const { a, b } = await addScenarios(service, '10004');
    const { poll } = await service.startPoll('10004', '90001', {
        durationMinutes: 60, minVotes: 2, scenarioAId: a.scenario_id, scenarioBId: b.scenario_id
    });
    await service.vote('10004', poll.poll_id, '90002', 'A');
    const result = await service.endPoll('10004', '90001', poll.poll_id);

    assert.equal(result.poll.status, 'invalid_quorum');
    assert.equal(result.poll.votes_a, 1);
    assert.equal(result.scenarioA.elo_rating, 1200);
    assert.equal(result.scenarioA.matches_played, 0);
});

test('cancelled polls do not apply Elo or win/loss records', async t => {
    const service = createService(t);
    const { a, b } = await addScenarios(service, '10009');
    const { poll } = await service.startPoll('10009', '90001', {
        durationMinutes: 60, minVotes: 1, scenarioAId: a.scenario_id, scenarioBId: b.scenario_id
    });
    await service.vote('10009', poll.poll_id, '90002', 'A');
    const cancelled = await service.cancelPoll('10009', '90001', poll.poll_id, 'test');
    const state = service.readGuild('10009');

    assert.equal(cancelled.status, 'cancelled');
    assert.equal(state.scenarios[0].elo_rating, 1200);
    assert.equal(state.scenarios[0].matches_played, 0);
    assert.equal(state.audit_logs.at(-1).action_type, 'CANCEL_POLL');
});

test('access hierarchy protects the last admin and supports bootstrap admins', async t => {
    const service = createService(t);
    await service.setupGuild('10005', '90001');
    await service.grantAccess('10005', '90001', '90002', 'moderator');

    assert.equal(service.hasAccess('10005', '90002', 'guild-owner', 'moderator'), true);
    assert.equal(service.hasAccess('10005', '90002', 'guild-owner', 'admin'), false);
    await assert.rejects(service.grantAccess('10005', '90001', '90001', 'moderator'), /last configured admin/);
    await assert.rejects(service.revokeAccess('10005', '90001', '90001'), /last configured admin/);
});

test('expiry sweep closes overdue persisted polls and scheduler can stop cleanly', async t => {
    let now = Date.parse('2026-01-01T00:00:00.000Z');
    const service = createService(t, { now: () => now });
    const { a, b } = await addScenarios(service, '10006');
    const { poll } = await service.startPoll('10006', '90001', {
        durationMinutes: 1, minVotes: 1, scenarioAId: a.scenario_id, scenarioBId: b.scenario_id
    });
    await service.attachPollMessage('10006', poll.poll_id, '70001', '60001');
    now += 60_001;

    service.startScheduler({ channels: { fetch: async () => null } });
    await service.sweepExpiredPolls();
    assert.equal(service.getPoll('10006', poll.poll_id).status, 'invalid_quorum');
    service.stopScheduler();
    assert.equal(service.sweepTimer, null);
    assert.equal(service.timers.size, 0);
});

test('expiry scheduler pauses after a permanent Google authentication failure', async t => {
    const service = createService(t);
    let attempts = 0;
    service.endPoll = async () => {
        attempts++;
        const error = new Error('Google OAuth refresh token is no longer valid.');
        error.code = 'GOOGLE_OAUTH_INVALID_GRANT';
        throw error;
    };
    service.startScheduler({ channels: { fetch: async () => null } });

    await service.expirePoll('10007', 'expired-poll');
    await service.sweepExpiredPolls();

    assert.equal(attempts, 1);
    assert.equal(service.schedulerPausedForAuthFailure, true);
    assert.equal(service.sweepTimer, null);
    assert.equal(service.timers.size, 0);
});

test('admin setup and sync validate local storage without external service bindings', async t => {
    const service = createService(t);
    const setup = await service.setupGuild('10007', '90001', {
        defaultChannelId: '60007', kFactor: 24, matchmakingPoolSize: 3
    });
    const synced = await service.syncGuild('10007', '90001');

    assert.equal(setup.config.k_factor, 24);
    assert.equal(setup.config.default_channel_id, '60007');
    assert.equal(synced.config.matchmaking_pool_size, 3);
    assert.equal(synced.audit_logs.at(-1).action_type, 'SYNC_LOCAL_DATA');
});

test('configured Sheets write failures do not update the local Would You Rather cache', async t => {
    const service = createService(t);
    const originalIsConfigured = sheetsStateMirror.isConfigured;
    const originalWriteSnapshot = sheetsStateMirror.writeSnapshot;
    sheetsStateMirror.isConfigured = () => true;
    sheetsStateMirror.writeSnapshot = async () => {
        const error = new Error('test Sheets outage');
        error.code = 'GOOGLE_SHEETS_WRITE_FAILED';
        throw error;
    };
    try {
        await assert.rejects(service.addScenario('10011', '90011', 'A scenario'), /test Sheets outage/);
        assert.equal(service.listScenarios('10011').length, 0);
    } finally {
        sheetsStateMirror.isConfigured = originalIsConfigured;
        sheetsStateMirror.writeSnapshot = originalWriteSnapshot;
    }
});
