/**
 * @file projects/skillTree/test.js
 * @summary Node test suite for this project.
 * @description Maintained source file in the DiscordBot v2 CommonJS application.
 */

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const ProgressionService = require('./services/ProgressionService');
const SkillTreeAccess = require('./SkillTreeAccess');
const recommendCommand = require('./recommend.discord-command');
const adminCommand = require('./admin.discord-command');
const interactionEvent = require('../../events/interactionCreate.discord-event');
const sheetsStateMirror = require('../../utils/google/sheets');
const logger = require('../../utils/logger');

/**
 * SkillTreeTests application class.
 */
class SkillTreeTests {
/**
 * Executes createService.
 * @returns {*|Promise<*>} Operation result.
 */
    static createService(t) {
        const dataDirectory = fs.mkdtempSync(path.join(os.tmpdir(), 'skill-tree-tests-'));
        t.after(() => fs.rmSync(dataDirectory, { recursive: true, force: true }));
        return new ProgressionService(dataDirectory);
    }

/**
 * Executes addRootAndChild.
 * @returns {*|Promise<*>} Operation result.
 */
    static async addRootAndChild(service, guildId, actorId) {
        const root = await service.addAchievement(guildId, actorId, {
            title: 'Foundations',
            goalExp: 10,
            category: 'Core'
        });
        const child = await service.addAchievement(guildId, actorId, {
            title: 'Advanced Skill',
            goalExp: 20,
            category: 'Core'
        });
        await service.addDependency(guildId, actorId, child.achievement_id, root.achievement_id);
        return { root, child };
    }
}

test('Skill Tree command modules register distinct slash commands', () => {
    const commandFiles = [
        './tree.discord-command',
        './progress.discord-command',
        './recommend.discord-command',
        './grant.discord-command',
        './revoke.discord-command',
        './access.discord-command',
        './admin.discord-command'
    ];
    const commands = commandFiles.map(file => require(file));
    const names = commands.map(command => command.data.name);

    assert.deepEqual(names, ['tree', 'progress', 'recommend', 'grant', 'revoke', 'access', 'skilltree-admin']);
    assert.equal(new Set(names).size, names.length);
    assert.equal(require('../admin-commands/admin.discord-command').data.name, 'admin');
    assert.ok(!names.includes('admin'));
    for (const command of commands) {
        assert.equal(typeof command.execute, 'function');
        assert.ok(command.data.toJSON().description);
    }
});

test('achievements are isolated by guild and prerequisite cycles are rejected', async t => {
    const service = SkillTreeTests.createService(t);
    const { root, child } = await SkillTreeTests.addRootAndChild(service, '10001', '90001');
    const otherGuildAchievement = await service.addAchievement('10002', '90002', {
        title: 'Other guild node',
        goalExp: 5
    });

    assert.deepEqual(service.getAchievements('10001').map(item => item.achievement_id), [
        root.achievement_id,
        child.achievement_id
    ]);
    assert.equal(service.getAchievements('10002')[0].achievement_id, otherGuildAchievement.achievement_id);
    await assert.rejects(
        service.addDependency('10001', '90001', root.achievement_id, child.achievement_id),
        /cycle/
    );
});

test('achievement autocomplete matches a prerequisite title and returns its ID', async t => {
    const service = SkillTreeTests.createService(t);
    await service.addAchievement('10011', '90011', { title: 'Test 2', goalExp: 1 });
    const access = new SkillTreeAccess(service);
    let choices;
    await access.autocompleteAchievements({
        guildId: '10011',
        guild: { ownerId: '90011' },
        user: { id: '90011' },
        member: { roles: [] },
        options: { getFocused: () => 'Test 2' },
/**
 * Executes respond.
 * @returns {*|Promise<*>} Operation result.
 */
        async respond(value) {
            choices = value;
        }
    });

    assert.deepEqual(choices, [{ name: 'Test 2 (test_2)', value: 'test_2' }]);
});

test('recommendation without a review channel logs configuration and points to Skill Tree setup', async t => {
    const service = SkillTreeTests.createService(t);
    const originalService = recommendCommand.service;
    const originalWarn = logger.warn;
    const logs = [];
    const replies = [];
    recommendCommand.service = service;
    logger.warn = (message, details) => logs.push({ message, details });
    try {
        await recommendCommand.execute({
            guildId: '10012',
            guild: { ownerId: '90012' },
            user: { id: '90012' },
            member: { roles: [] },
            options: {},
/**
 * Executes reply.
 * @returns {*|Promise<*>} Operation result.
 */
            async reply(payload) {
                replies.push(payload);
            }
        });

        assert.match(replies[0].content, /\/skilltree-admin setup/);
        assert.match(replies[0].content, /\/admin setup.*only connects Google Sheets/);
        assert.equal(logs[0].details.guildId, '10012');
        assert.equal(logs[0].details.userId, '90012');
        assert.equal(logs[0].details.moderationChannelId, null);
        assert.equal(logs[0].details.achievementCount, 0);
    } finally {
        recommendCommand.service = originalService;
        logger.warn = originalWarn;
    }
});

test('EXP is blocked until prerequisites complete and unlocks dependent achievements', async t => {
    const service = SkillTreeTests.createService(t);
    const { root, child } = await SkillTreeTests.addRootAndChild(service, '10003', '90003');

    await assert.rejects(
        service.grantExp('10003', '90003', '90004', child.achievement_id, 1),
        error => error.code === 'SKILL_TREE_ACHIEVEMENT_LOCKED' &&
            /locked until its prerequisites/.test(error.message)
    );
    await assert.rejects(
        service.createRecommendation('10003', '90003', '90004', child.achievement_id, 1),
        error => error.code === 'SKILL_TREE_ACHIEVEMENT_LOCKED' &&
            /locked until its prerequisites/.test(error.message)
    );
    const rootGrant = await service.grantExp('10003', '90003', '90004', root.achievement_id, 10);
    assert.equal(rootGrant.progress.status, 'completed');
    const childGrant = await service.grantExp('10003', '90003', '90004', child.achievement_id, 5);
    assert.equal(childGrant.progress.status, 'in_progress');
    assert.equal(childGrant.progress.current_exp, 5);

    const revoke = await service.revokeAchievement('10003', '90003', '90004', root.achievement_id, 'Correction');
    assert.equal(revoke.progress.status, 'in_progress');
    const progress = await service.getUserProgress('10003', '90004');
    assert.equal(progress.find(item => item.achievement_id === child.achievement_id).status, 'locked');
});

test('locked achievement command errors are returned as actionable messages', async () => {
    const originalIsConfigured = sheetsStateMirror.isConfigured;
    const replies = [];
    sheetsStateMirror.isConfigured = () => false;
    try {
        await interactionEvent.execute({
            guildId: '10013',
            commandName: 'grant',
            customId: undefined,
            user: { id: '90013', tag: 'tester' },
            options: { getSubcommand: () => null },
            client: {
                commands: new Map([['grant', {
/**
 * Executes execute.
 * @returns {*|Promise<*>} Operation result.
 */
                    async execute() {
                        const error = new Error('This achievement is locked until its prerequisites are completed.');
                        error.code = 'SKILL_TREE_ACHIEVEMENT_LOCKED';
                        throw error;
                    }
                }]])
            },
            isAutocomplete: () => false,
            isChatInputCommand: () => true,
            isStringSelectMenu: () => false,
            isButton: () => false,
            replied: false,
            deferred: true,
/**
 * Executes reply.
 * @returns {*|Promise<*>} Operation result.
 */
            async reply(payload) { replies.push(payload); },
/**
 * Executes editReply.
 * @returns {*|Promise<*>} Operation result.
 */
            async editReply(payload) { replies.push(payload); },
/**
 * Executes followUp.
 * @returns {*|Promise<*>} Operation result.
 */
            async followUp(payload) { replies.push(payload); }
        });
        assert.match(replies[0].content, /locked until its prerequisites are completed/);
        assert.ok(!replies[0].content.includes('Command execution error'));
    } finally {
        sheetsStateMirror.isConfigured = originalIsConfigured;
    }
});

test('prerequisite evaluation works regardless of achievement insertion order', async t => {
    const service = SkillTreeTests.createService(t);
    const dependent = await service.addAchievement('10008', '90008', {
        title: 'Advanced First',
        goalExp: 2
    });
    const prerequisite = await service.addAchievement('10008', '90008', {
        title: 'Foundation Later',
        goalExp: 1
    });
    await service.addDependency('10008', '90008', dependent.achievement_id, prerequisite.achievement_id);
    await service.grantExp('10008', '90008', '90009', prerequisite.achievement_id, 1);
    const progress = await service.getUserProgress('10008', '90009');

    assert.equal(progress.find(item => item.achievement_id === dependent.achievement_id).status, 'in_progress');
});

test('prerequisites cannot be changed after members begin progress in a node', async t => {
    const service = SkillTreeTests.createService(t);
    const first = await service.addAchievement('10009', '90009', { title: 'First', goalExp: 1 });
    const second = await service.addAchievement('10009', '90009', { title: 'Second', goalExp: 1 });
    await service.getUserProgress('10009', '90010');

    await assert.rejects(
        service.addDependency('10009', '90009', second.achievement_id, first.achievement_id),
        /before members start progressing/
    );
});

test('recommendation approval applies EXP once and records its reviewer', async t => {
    const service = SkillTreeTests.createService(t);
    const { root } = await SkillTreeTests.addRootAndChild(service, '10004', '90004');
    const recommendation = await service.createRecommendation(
        '10004',
        '90005',
        '90006',
        root.achievement_id,
        10,
        'Completed the training'
    );

    const result = await service.resolveRecommendation('10004', '90007', recommendation.rec_id, true);
    assert.equal(result.recommendation.status, 'approved');
    assert.equal(result.recommendation.reviewed_by, '90007');
    assert.equal(result.result.progress.status, 'completed');
    await assert.rejects(
        service.resolveRecommendation('10004', '90008', recommendation.rec_id, false),
        /already been reviewed/
    );
});

test('last configured administrator cannot be removed', async t => {
    const service = SkillTreeTests.createService(t);
    await service.setupGuild('10005', { mod_channel_id: '20005' }, '90005');

    await assert.rejects(
        service.removeAccess('10005', '90005', '90005'),
        /last configured/
    );
    await assert.rejects(
        service.setAccess('10005', '90005', '90005', 'moderator'),
        /last configured/
    );
});

test('completing an achievement creates and assigns its cosmetic role', async t => {
    const service = SkillTreeTests.createService(t);
    const achievement = await service.addAchievement('10006', '90006', {
        title: 'Role Grant',
        goalExp: 1
    });
    const result = await service.grantExp('10006', '90006', '90007', achievement.achievement_id, 1);
    const roles = new Map();
    const guild = {
        id: '10006',
        roles: {
            cache: {
                get: id => roles.get(id),
                find: predicate => [...roles.values()].find(predicate)
            },
/**
 * Executes create.
 * @returns {*|Promise<*>} Operation result.
 */
            async create(options) {
                const role = { id: '30006', name: options.name };
                roles.set(role.id, role);
                return role;
            }
        }
    };
    const memberRoleIds = new Set();
    const member = {
        id: '90007',
        roles: {
            cache: { has: id => memberRoleIds.has(id) },
/**
 * Executes add.
 * @returns {*|Promise<*>} Operation result.
 */
            async add(role) { memberRoleIds.add(role.id); },
/**
 * Executes remove.
 * @returns {*|Promise<*>} Operation result.
 */
            async remove(roleId) { memberRoleIds.delete(roleId); }
        }
    };

    assert.deepEqual(await service.syncMemberRoles(guild, member, result.changes), []);
    assert.ok(memberRoleIds.has('30006'));
    assert.equal(service.getAchievements('10006')[0].role_id, '30006');

    const revoke = await service.revokeAchievement('10006', '90006', '90007', achievement.achievement_id);
    assert.deepEqual(await service.syncMemberRoles(guild, member, revoke.changes), []);
    assert.equal(memberRoleIds.has('30006'), false);
});

test('adding a Skill Tree achievement creates and maps its server role', async t => {
    const service = SkillTreeTests.createService(t);
    const originalService = adminCommand.service;
    const roles = new Map();
    const replies = [];
    adminCommand.service = service;
    try {
        await adminCommand.execute({
            guildId: '10014',
            guild: {
                id: '10014',
                ownerId: '90014',
                roles: {
                    cache: {
                        get: id => roles.get(id),
                        find: predicate => [...roles.values()].find(predicate)
                    },
/**
 * Executes create.
 * @returns {*|Promise<*>} Operation result.
 */
                    async create(options) {
                        const role = { id: '30014', name: options.name };
                        roles.set(role.id, role);
                        return role;
                    }
                }
            },
            user: { id: '90014' },
            options: {
                getSubcommand: () => 'add_node',
                getString: name => name === 'title' ? 'Test Achievement' : null,
                getInteger: () => 10
            },
/**
 * Executes deferReply.
 * @returns {*|Promise<*>} Operation result.
 */
            async deferReply() {},
/**
 * Executes editReply.
 * @returns {*|Promise<*>} Operation result.
 */
            async editReply(content) { replies.push(content); },
/**
 * Executes reply.
 * @returns {*|Promise<*>} Operation result.
 */
            async reply() {}
        });
        assert.equal(roles.get('30014').name, 'Test Achievement');
        assert.equal(service.getAchievements('10014')[0].role_id, '30014');
        assert.match(replies[0], /mapped role <@&30014>/);
    } finally {
        adminCommand.service = originalService;
    }
});

test('Skill Tree setup persists per guild across service restarts', async t => {
    const service = SkillTreeTests.createService(t);
    await service.setupGuild('10015', {
        mod_channel_id: '20015',
        mod_role_id: '30015'
    }, '90015');

    const restartedService = new ProgressionService(service.dataDirectory);
    assert.equal(restartedService.readGuild('10015').config.mod_channel_id, '20015');
    assert.equal(restartedService.readGuild('10015').config.mod_role_id, '30015');
    assert.equal(restartedService.readGuild('10016').config.mod_channel_id, null);
});

test('access hierarchy includes guild owners and configured moderator roles', async t => {
    const service = SkillTreeTests.createService(t);
    await service.setupGuild('10007', { mod_role_id: '40007' }, '90007');

    assert.equal(service.hasAccess('10007', '90007', '90007', 'admin'), true);
    assert.equal(service.hasAccess('10007', '90008', '90007', 'moderator', ['40007']), true);
    assert.equal(service.hasAccess('10007', '90009', '90007', 'user'), false);
});

test('configured Sheets write failures do not update the local Skill Tree cache', async t => {
    const service = SkillTreeTests.createService(t);
    const originalIsConfigured = sheetsStateMirror.isConfigured;
    const originalWriteSnapshot = sheetsStateMirror.writeSnapshot;
    sheetsStateMirror.isConfigured = () => true;
    sheetsStateMirror.writeSnapshot = async () => {
        const error = new Error('test Sheets outage');
        error.code = 'GOOGLE_SHEETS_WRITE_FAILED';
        throw error;
    };
    try {
        await assert.rejects(
            service.addAchievement('10010', '90010', { title: 'Unstored', goalExp: 1 }),
            /test Sheets outage/
        );
        assert.deepEqual(service.getAchievements('10010'), []);
    } finally {
        sheetsStateMirror.isConfigured = originalIsConfigured;
        sheetsStateMirror.writeSnapshot = originalWriteSnapshot;
    }
});
