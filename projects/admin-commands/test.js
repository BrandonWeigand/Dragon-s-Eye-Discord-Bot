/**
 * @file projects/admin-commands/test.js
 * @summary Node test suite for this project.
 * @description Maintained source file in the DiscordBot v2 CommonJS application.
 */

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const adminCommand = require('./admin.discord-command');
const adminServiceModule = require('./services/AdminService');
const sheetsStateMirror = require('../../utils/google/sheets');
const googleOAuth = require('../../utils/google/oauth');
const googleCalendar = require('../../utils/google/calendar');

const existingCommandFiles = [
    './ping.discord-command',
    './server.discord-command',
    './permissions.discord-command',
    './user.discord-command'
];

/**
 * MemoryStorage application class.
 */
class MemoryStorage {
/**
 * Initializes a new instance.
 */
    constructor() {
        this.guilds = new Map();
    }

/**
 * Executes read.
 * @returns {*|Promise<*>} Operation result.
 */
    read(guildId) {
        const state = this.guilds.get(guildId);
        return state ? JSON.parse(JSON.stringify(state)) : null;
    }

/**
 * Executes write.
 * @returns {*|Promise<*>} Operation result.
 */
    write(guildId, state) {
        this.guilds.set(guildId, JSON.parse(JSON.stringify(state)));
    }
}

/**
 * Implements createService.
 * @returns {*} Operation result.
 */
function createService(options = {}) {
    let timestamp = Date.UTC(2026, 0, 1);
    let nextId = 0;
    return {
        service: new adminServiceModule.AdminService({
            storage: new MemoryStorage(),
            now: () => timestamp,
            idFactory: () => `test-id-${++nextId}`,
            ...options
        }),
/**
 * Executes advanceTime.
 * @returns {*|Promise<*>} Operation result.
 */
        advanceTime(milliseconds) {
            timestamp += milliseconds;
        }
    };
}

test('existing commands are preserved and admin command definitions register', () => {
    const existing = existingCommandFiles.map(file => require(file));
    assert.deepEqual(existing.map(command => command.data.name), ['ping', 'server', 'permissions', 'user']);
    assert.equal(adminCommand.data.name, 'admin');
    assert.equal(typeof adminCommand.execute, 'function');

    const definitions = adminCommand.data.toJSON();
    assert.deepEqual(definitions.options.map(option => option.name), [
        'ping',
        'announcement',
        'access',
        'setup',
        'google-auth',
        'data-sync',
        'sync'
    ]);
    assert.ok(definitions.options[2].options.some(option => option.name === 'add'));
    assert.ok(definitions.options[2].options.some(option => option.name === 'remove'));
    assert.ok(definitions.options[2].options.some(option => option.name === 'list'));
    assert.ok(definitions.options[3].options.some(option => option.name === 'google_sheet_url'));
    assert.deepEqual(
        definitions.options[5].options[0].choices.map(choice => choice.value),
        ['pull', 'push']
    );
    assert.deepEqual(
        definitions.options[4].options[0].choices.map(choice => choice.value),
        ['connect', 'status', 'disconnect']
    );
});

test('/admin google-auth is limited to the server owner and returns a private consent link', async () => {
    const originalCreateAuthorizationUrl = googleOAuth.createAuthorizationUrl;
    const createdFor = [];
    googleOAuth.createAuthorizationUrl = (guildId, userId) => {
        createdFor.push({ guildId, userId });
        return 'https://accounts.google.com/authorize?state=private';
    };
    const createInteraction = userId => ({
        guildId: '123',
        guild: { ownerId: 'owner' },
        user: { id: userId },
        options: {
            getSubcommandGroup: () => null,
            getSubcommand: () => 'google-auth',
            getString: () => 'connect'
        },
        inGuild: () => true,
        replies: [],
        async reply(payload) {
            this.replies.push(payload);
        }
    });

    try {
        const ownerInteraction = createInteraction('owner');
        await adminCommand.execute(ownerInteraction);
        assert.deepEqual(createdFor, [{ guildId: '123', userId: 'owner' }]);
        assert.match(ownerInteraction.replies[0].content, /https:\/\/accounts\.google\.com\/authorize/);
        assert.ok(ownerInteraction.replies[0].flags);

        const nonOwnerInteraction = createInteraction('other-user');
        await adminCommand.execute(nonOwnerInteraction);
        assert.equal(createdFor.length, 1);
        assert.match(nonOwnerInteraction.replies[0].content, /Only this server’s owner/);
    } finally {
        googleOAuth.createAuthorizationUrl = originalCreateAuthorizationUrl;
    }
});

test('/admin google-auth status identifies the active service account privately', async () => {
    const originalGetStatus = googleOAuth.getStatus;
    const originalGetAuthIdentity = googleCalendar.getAuthIdentity;
    googleOAuth.getStatus = () => 'host_managed';
    googleCalendar.getAuthIdentity = () => ({
        source: 'service_account',
        email: 'bot@example.iam.gserviceaccount.com'
    });
    const interaction = {
        guildId: '123',
        guild: { ownerId: 'owner' },
        user: { id: 'owner' },
        options: {
            getSubcommandGroup: () => null,
            getSubcommand: () => 'google-auth',
            getString: () => 'status'
        },
        inGuild: () => true,
        async reply(payload) { this.response = payload; }
    };
    try {
        await adminCommand.execute(interaction);
        assert.match(interaction.response.content, /bot@example\.iam\.gserviceaccount\.com/);
        assert.match(interaction.response.content, /\/admin google-auth action:connect/);
        assert.ok(interaction.response.flags);
    } finally {
        googleOAuth.getStatus = originalGetStatus;
        googleCalendar.getAuthIdentity = originalGetAuthIdentity;
    }
});

test('guild owners, bootstrap admins, and configured moderators receive the expected access', async () => {
    const { service } = createService({ env: { BOOTSTRAP_ADMIN_IDS: 'bootstrap-user, another-admin' } });
    await service.addAccess('guild-a', 'owner', 'mod-user', 'moderator');

    assert.equal(service.getAccessLevel('guild-a', 'owner', 'owner'), 'admin');
    assert.equal(service.getAccessLevel('guild-a', 'bootstrap-user'), 'admin');
    assert.equal(service.hasAccess('guild-a', 'mod-user', 'moderator'), true);
    assert.equal(service.hasAccess('guild-a', 'mod-user', 'admin'), false);
    assert.equal(service.getAccessLevel('guild-b', 'mod-user'), null);
});

test('/admin ping enforces its access level and records a check for moderators', async () => {
    const { service } = createService();
    const originalService = adminCommand.service;
    adminCommand.service = service;
    const replies = [];
    const interaction = {
        guildId: '123',
        guild: { ownerId: 'owner' },
        user: { id: 'member' },
        createdTimestamp: Date.now() - 50,
        client: { ws: { ping: 35 } },
        options: {
            getSubcommandGroup: () => null,
            getSubcommand: () => 'ping',
            getBoolean: () => null
        },
        inGuild: () => true,
/**
 * Executes reply.
 * @returns {*|Promise<*>} Operation result.
 */
        async reply(payload) {
            replies.push(payload);
        },
/**
 * Executes deferReply.
 * @returns {*|Promise<*>} Operation result.
 */
        async deferReply(payload) {
            replies.push(payload);
        },
/**
 * Executes editReply.
 * @returns {*|Promise<*>} Operation result.
 */
        async editReply(payload) {
            replies.push(payload);
        }
    };

    try {
        await adminCommand.execute(interaction);
        assert.match(replies[0].content, /do not have permission/);
        assert.equal(service.getState('123').auditLogs.length, 0);

        await service.addAccess('123', 'owner', 'member', 'moderator');
        replies.length = 0;
        await adminCommand.execute(interaction);
        assert.equal(replies.length, 2);
        assert.ok(replies[0].flags);
        assert.match(replies[1], /Websocket ping: \*\*35ms\*\*/);
        assert.match(replies[1], /Local storage: \*\*healthy\*\*/);
        assert.equal(service.getState('123').auditLogs.at(-1).actionType, 'PING_CHECK');
    } finally {
        adminCommand.service = originalService;
    }
});

test('access mutations are audited and cannot remove or demote the last configured admin', async () => {
    const { service } = createService();
    await service.addAccess('guild-a', 'owner', 'admin-one', 'admin', 'Initial admin');

    await assert.rejects(service.removeAccess('guild-a', 'owner', 'admin-one'), /last configured admin/);
    await assert.rejects(service.addAccess('guild-a', 'owner', 'admin-one', 'moderator'), /last configured admin/);
    assert.equal(service.listAccess('guild-a')[0].level, 'admin');

    await service.addAccess('guild-a', 'owner', 'admin-two', 'admin');
    assert.equal(await service.removeAccess('guild-a', 'owner', 'admin-one'), true);
    assert.deepEqual(service.listAccess('guild-a').map(entry => entry.userId), ['admin-two']);
    assert.deepEqual(service.getState('guild-a').auditLogs.map(entry => entry.actionType), [
        'GRANT_ACCESS',
        'GRANT_ACCESS',
        'REVOKE_ACCESS'
    ]);
});

test('announcement drafts are author-bound, single-use, cancellable, and audited on publish', async () => {
    const { service, advanceTime } = createService();
    const draft = await service.createDraft('guild-a', 'author', {
        channelId: 'channel',
        title: 'Update',
        body: 'Server news',
        pingRoleId: 'role'
    });

    assert.equal(await service.claimDraft('guild-a', draft.draftId, 'someone-else'), null);
    assert.equal((await service.claimDraft('guild-a', draft.draftId, 'author')).status, 'publishing');
    assert.equal(await service.claimDraft('guild-a', draft.draftId, 'author'), null);
    const published = await service.completeAnnouncement('guild-a', draft.draftId, 'author', 'message');
    assert.equal(published.messageId, 'message');
    assert.equal(published.pingRoleId, 'role');

    const cancelledDraft = await service.createDraft('guild-a', 'author', {
        channelId: 'channel',
        title: 'Cancel',
        body: 'Not posted'
    });
    assert.equal(await service.cancelDraft('guild-a', cancelledDraft.draftId, 'other-user'), false);
    assert.equal(await service.cancelDraft('guild-a', cancelledDraft.draftId, 'author'), true);
    assert.deepEqual(service.getState('guild-a').auditLogs.map(entry => entry.actionType), [
        'CREATE_ANNOUNCEMENT_DRAFT',
        'SEND_ANNOUNCEMENT',
        'CREATE_ANNOUNCEMENT_DRAFT',
        'CANCEL_ANNOUNCEMENT_DRAFT'
    ]);

    const expiringDraft = await service.createDraft('guild-a', 'author', {
        channelId: 'channel',
        title: 'Expired',
        body: 'Old preview'
    });
    advanceTime(10 * 60 * 1000);
    assert.equal(await service.claimDraft('guild-a', expiringDraft.draftId, 'author'), null);
    assert.equal((await service.sync('guild-a', 'author')).expiredDraftsRemoved, 1);
});

test('confirm button publishes once and records the posted Discord message', async () => {
    const { service } = createService();
    await service.addAccess('123', 'owner', 'author', 'moderator');
    const draft = await service.createDraft('123', 'author', {
        channelId: 'target-channel',
        title: 'Release notes',
        body: 'A new feature is available.'
    });
    const event = require('./announcementConfirm.discord-event');
    const originalService = event.service;
    event.service = service;
    const sentMessages = [];
    const edits = [];
    const channel = {
        id: 'target-channel',
        isTextBased: () => true,
        permissionsFor: () => ({ has: () => true }),
/**
 * Executes send.
 * @returns {*|Promise<*>} Operation result.
 */
        async send(payload) {
            sentMessages.push(payload);
            return { id: 'posted-message', url: 'https://discord.test/messages/posted-message' };
        }
    };
    const interaction = {
        customId: `adminCommands:announce_confirm:123:${draft.draftId}`,
        guildId: '123',
        user: { id: 'author', tag: 'author#0001' },
        guild: {
            ownerId: 'owner',
            members: { me: {} },
            channels: { async fetch() { return channel; } },
            roles: { async fetch() { return null; } }
        },
        isButton: () => true,
/**
 * Executes deferUpdate.
 * @returns {*|Promise<*>} Operation result.
 */
        async deferUpdate() {},
/**
 * Executes editReply.
 * @returns {*|Promise<*>} Operation result.
 */
        async editReply(payload) {
            edits.push(payload);
        }
    };

    try {
        await event.execute(interaction);
        assert.equal(sentMessages.length, 1);
        assert.equal(sentMessages[0].embeds[0].data.title, 'Release notes');
        assert.deepEqual(sentMessages[0].allowedMentions, { parse: [], roles: [] });
        assert.match(edits[0].content, /posted-message/);
        assert.equal(service.getState('123').announcements[0].messageId, 'posted-message');
        assert.equal(service.getState('123').drafts.length, 0);
    } finally {
        event.service = originalService;
    }
});

test('setup, ping, sync, and JSON persistence retain guild-isolated settings and audit entries', async () => {
    const dataDirectory = path.join(__dirname, `.test-data-${process.pid}`);
    fs.rmSync(dataDirectory, { recursive: true, force: true });
    try {
        const storage = new adminServiceModule.JsonGuildStorage(dataDirectory);
        const service = new adminServiceModule.AdminService({
            storage,
            now: () => Date.UTC(2026, 0, 1),
            idFactory: (() => {
                let id = 0;
                return () => `persisted-${++id}`;
            })()
        });

        await assert.rejects(service.setup('123', 'owner', { embedColor: 'red' }), /six-digit hex/);
        const config = await service.setup('123', 'owner', {
            defaultChannelId: 'channel-a',
            embedColor: '#aabbcc',
            googleSheetId: 'sheet-id-123'
        });
        await service.setup('123', 'owner', {
            defaultChannelId: 'channel-a',
            embedColor: '#aabbcc'
        });
        await service.recordPing('123', 'admin', { elapsedMs: 21, websocketPing: 30 });
        await service.addAccess('123', 'owner', 'mod', 'moderator');
        await service.sync('123', 'owner');

        const reloaded = new adminServiceModule.AdminService({ storage });
        assert.deepEqual(reloaded.getState('123').config, config);
        assert.equal(reloaded.getState('123').config.googleSheetId, 'sheet-id-123');
        assert.equal(reloaded.getState('123').auditLogs.at(-1).actionType, 'SYNC_LOCAL_DATA');
        assert.equal(reloaded.getState('123').announcements.length, 0);
        assert.equal(reloaded.getState('456').auditLogs.length, 0);
        assert.equal(reloaded.getState('123').auditLogs.filter(entry => entry.actionType === 'PING_CHECK').length, 1);
    } finally {
        fs.rmSync(dataDirectory, { recursive: true, force: true });
    }
});

test('/admin setup validates and saves the Google Sheet link for only the current server', async () => {
    const { service } = createService();
    const originalService = adminCommand.service;
    const originalSheets = adminCommand.sheetsStateMirror;
    const replies = [];
    const setupSteps = [];
    let selectedGuildSpreadsheet;
    adminCommand.service = service;
    adminCommand.sheetsStateMirror = {
/**
 * Executes parseSpreadsheetUrl.
 * @returns {*|Promise<*>} Operation result.
 */
        parseSpreadsheetUrl(url) {
            assert.equal(url, 'https://docs.google.com/spreadsheets/d/sheet-id-123/edit');
            return 'sheet-id-123';
        },
/**
 * Executes setGuildSpreadsheetId.
 * @returns {*|Promise<*>} Operation result.
 */
        async setGuildSpreadsheetId(guildId, spreadsheetId) {
            selectedGuildSpreadsheet = { guildId, spreadsheetId };
            setupSteps.push('set');
            return {
                spreadsheetId,
                mergedTabs: [{ tableName: 'admin_config', backupTitle: 'admin_config_backup' }]
            };
        },
        async hasGuildData() {
            setupSteps.push('check-data');
            return true;
        },
        async pullGuildState(guildId) {
            assert.equal(guildId, '123');
            setupSteps.push('pull');
        },
/**
 * Executes mirrorGuildState.
 * @returns {*|Promise<*>} Operation result.
 */
        async mirrorGuildState(guildId) {
            assert.equal(guildId, '123');
            setupSteps.push('mirror');
        }
    };
    const interaction = {
        guildId: '123',
        guild: { ownerId: 'owner' },
        user: { id: 'owner' },
        options: {
            getSubcommandGroup: () => null,
            getSubcommand: () => 'setup',
            getChannel: () => null,
/**
 * Executes getString.
 * @returns {*|Promise<*>} Operation result.
 */
            getString(name) {
                return name === 'google_sheet_url'
                    ? 'https://docs.google.com/spreadsheets/d/sheet-id-123/edit'
                    : null;
            }
        },
        inGuild: () => true,
/**
 * Executes deferReply.
 * @returns {*|Promise<*>} Operation result.
 */
        async deferReply(payload) {
            replies.push(payload);
        },
/**
 * Executes editReply.
 * @returns {*|Promise<*>} Operation result.
 */
        async editReply(payload) {
            replies.push(payload);
        },
/**
 * Executes reply.
 * @returns {*|Promise<*>} Operation result.
 */
        async reply(payload) {
            replies.push(payload);
        }
    };

    try {
        await adminCommand.execute(interaction);
        assert.deepEqual(selectedGuildSpreadsheet, { guildId: '123', spreadsheetId: 'sheet-id-123' });
        assert.equal(service.getState('123').config.googleSheetId, 'sheet-id-123');
        assert.equal(service.getState('456').config.googleSheetId, null);
        assert.deepEqual(setupSteps, ['set', 'check-data', 'pull', 'mirror']);
        assert.ok(replies[0].flags);
        assert.match(replies[1].content, /Google Sheets: \[connected\]/);
        assert.match(replies[1].content, /Merged backup tab.*admin_config_backup/);
        assert.match(replies[1].content, /Restored this server’s existing Google Sheets state/);
    } finally {
        adminCommand.service = originalService;
        adminCommand.sheetsStateMirror = originalSheets;
    }
});

test('/admin data-sync selects a guild-scoped push or pull operation', async () => {
    const { service } = createService();
    const originalService = adminCommand.service;
    const originalSheets = adminCommand.sheetsStateMirror;
    const wyrService = require('../WouldYouRather/services/service');
    const originalRefreshTimers = wyrService.refreshGuildPollTimers;
    const replies = [];
    const calls = [];
    adminCommand.service = service;
    adminCommand.sheetsStateMirror = {
/**
 * Executes pushGuildState.
 * @returns {*|Promise<*>} Operation result.
 */
        async pushGuildState(guildId) {
            calls.push(['push', guildId]);
            return { snapshotCount: 3 };
        },
/**
 * Executes pullGuildState.
 * @returns {*|Promise<*>} Operation result.
 */
        async pullGuildState(guildId) {
            calls.push(['pull', guildId]);
            return { fileCount: 2, snapshotCount: 2, ignoredRowCount: 1 };
        }
    };
    wyrService.refreshGuildPollTimers = guildId => calls.push(['refresh-timers', guildId]);

/**
 * Implements run.
 * @returns {*} Operation result.
 */
    async function run(direction) {
        await adminCommand.execute({
            guildId: '123',
            guild: { ownerId: 'owner' },
            user: { id: 'owner' },
            options: {
                getSubcommandGroup: () => null,
                getSubcommand: () => 'data-sync',
                getString: name => name === 'direction' ? direction : null
            },
            inGuild: () => true,
/**
 * Executes deferReply.
 * @returns {*|Promise<*>} Operation result.
 */
            async deferReply(payload) {
                replies.push(payload);
            },
/**
 * Executes editReply.
 * @returns {*|Promise<*>} Operation result.
 */
            async editReply(payload) {
                replies.push(payload);
            }
        });

    }

    try {
        await run('push');
        await run('pull');
        assert.deepEqual(calls, [
            ['push', '123'],
            ['pull', '123'],
            ['refresh-timers', '123']
        ]);
        assert.match(replies[1], /Pushed 3 local project data set/);
        assert.match(replies[3], /Pulled 2 local state file/);
        assert.match(replies[3], /1 row\(s\) for other servers ignored/);
        assert.ok(replies[0].flags);
        assert.ok(replies[2].flags);
    } finally {
        adminCommand.service = originalService;
        adminCommand.sheetsStateMirror = originalSheets;
        wyrService.refreshGuildPollTimers = originalRefreshTimers;
    }
});

test('configured Sheets write failures do not update the local admin cache', async t => {
    const directory = fs.mkdtempSync(path.join(__dirname, '.admin-sheets-failure-'));
    t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
    const storage = new adminServiceModule.JsonGuildStorage(directory);
    const service = new adminServiceModule.AdminService({ storage });
    const originalIsConfigured = sheetsStateMirror.isConfigured;
    const originalWriteSnapshot = sheetsStateMirror.writeSnapshot;
    sheetsStateMirror.isConfigured = () => true;
    sheetsStateMirror.writeSnapshot = async () => {
        const error = new Error('test Sheets outage');
        error.code = 'GOOGLE_SHEETS_WRITE_FAILED';
        throw error;
    };
    try {
        await assert.rejects(service.setup('123', 'owner'), /test Sheets outage/);
        assert.equal(storage.read('123'), null);
    } finally {
        sheetsStateMirror.isConfigured = originalIsConfigured;
        sheetsStateMirror.writeSnapshot = originalWriteSnapshot;
    }
});

test('existing ping command continues to report roundtrip and websocket latency', async () => {
    const command = require('./ping.discord-command');
    const replies = [];
    const interaction = {
        createdTimestamp: 1000,
        client: { ws: { ping: 42 } },
/**
 * Executes reply.
 * @returns {*|Promise<*>} Operation result.
 */
        async reply(payload) {
            replies.push(payload);
        },
        async fetchReply() {
            return { createdTimestamp: 1125 };
        },
/**
 * Executes editReply.
 * @returns {*|Promise<*>} Operation result.
 */
        async editReply(payload) {
            replies.push(payload);
        }
    };

    await command.execute(interaction);
    assert.equal(replies[0].content, 'Pinging...');
    assert.equal('fetchReply' in replies[0], false);
    assert.match(replies[1], /125ms/);
    assert.match(replies[1], /42ms/);
});
