/**
 * @file tests/app.test.js
 * @summary Node test suite for shared application behavior.
 * @description Maintained source file in the DiscordBot v2 CommonJS application.
 */

const assert = require('node:assert/strict');
const fs = require('node:fs');
const test = require('node:test');
const os = require('node:os');
const path = require('node:path');
const AppPaths = require('../utils/appPaths');
const GoogleSheetsStateMirror = require('../utils/google/sheets').GoogleSheetsStateMirror;
const sheetsSchema = require('../utils/google/sheetsSchema');
const RestManager = require('../utils/restManager');
const sheetsStateMirror = require('../utils/google/sheets');
const logger = require('../utils/logger');
const { hydrateInteractionState, runGuildInteraction } = require('../utils/google/guildState');
const { getGoogleAuthPaths, getGoogleGuildTokenPath } = require('../utils/google/authPaths');
const GoogleOAuth = require('../utils/google/oauth').GoogleOAuth;
const googleTokenStore = require('../utils/google/tokenStore');
const GoogleCalendar = require('../utils/google/calendar').GoogleCalendar;
const startHealthServer = require('../utils/healthServer');
const startKeepAlive = require('../utils/keepAlive');

/**
 * Implements findProjectCommands.
 * @returns {*} Operation result.
 */
function findProjectCommands(directory) {
    return fs.readdirSync(directory, { withFileTypes: true }).flatMap(entry => {
        const fullPath = path.join(directory, entry.name);
        if (entry.isDirectory()) return findProjectCommands(fullPath);
        return entry.isFile() && entry.name.endsWith('.discord-command.js') ? [fullPath] : [];
    });
}

/**
 * MemoryCache application class.
 */
class MemoryCache {
/**
 * Initializes a new instance.
 */
    constructor() {
        this.entries = new Map();
    }

/**
 * Executes cacheDataKey.
 * @returns {*|Promise<*>} Operation result.
 */
    cacheDataKey(value) {
        return JSON.stringify(value);
    }

/**
 * Executes cacheGet.
 * @returns {*|Promise<*>} Operation result.
 */
    cacheGet(key) {
        return this.entries.get(key);
    }

/**
 * Executes cacheSet.
 * @returns {*|Promise<*>} Operation result.
 */
    cacheSet(key, value) {
        this.entries.set(key, value);
    }
}

/**
 * Implements createMemorySheetsApi.
 * @returns {*} Operation result.
 */
function createMemorySheetsApi() {
    const spreadsheets = new Map();
    const sheetIds = new Map();
    const parseRange = range => {
        const match = range.match(/^'((?:[^']|'')+)'!(?:([A-Z]+)(\d+))?/);
        if (!match) throw new Error(`Unexpected Sheets range: ${range}`);
        const title = match[1].replace(/''/g, "'");
        const column = match[2] || 'A';
        const row = Number(match[3] || 1);
        let columnNumber = 0;
        for (const character of column) columnNumber = columnNumber * 26 + character.charCodeAt(0) - 64;
        return { title, row, column: columnNumber };
    };
    const trimRows = rows => {
        const result = rows.map(row => {
            const copy = [...row];
            while (copy.length && copy[copy.length - 1] === '') copy.pop();
            return copy;
        });
        while (result.length && result[result.length - 1].every(value => value === '')) result.pop();
        return result;
    };
/**
 * Implements write.
 * @returns {*|Promise<*>} Operation result.
 */
    const write = (sheet, range, values) => {
        const { title, row, column } = parseRange(range);
        const grid = sheet.get(title) || [];
        sheet.set(title, grid);
        values.forEach((valueRow, rowOffset) => {
            if (!grid[row + rowOffset - 1]) grid[row + rowOffset - 1] = [];
            valueRow.forEach((value, columnOffset) => {
                grid[row + rowOffset - 1][column + columnOffset - 1] = value;
            });
        });
    };
    const apiClient = {
        async request(requestUrl, options = {}) {
            const url = new URL(requestUrl);
            const method = options.method || 'GET';
            const requestPath = decodeURIComponent(url.pathname);
            const id = requestPath.match(/\/spreadsheets\/([^/:]+)/)?.[1];
            if (requestPath.endsWith('/spreadsheets') && method === 'POST') {
                const body = JSON.parse(options.body);
                const spreadsheetId = `memory-${spreadsheets.size + 1}`;
                const tabs = new Map(body.sheets.map(tab => [tab.properties.title, []]));
                spreadsheets.set(spreadsheetId, tabs);
                sheetIds.set(spreadsheetId, new Map(body.sheets.map((tab, index) => [
                    tab.properties.title,
                    index + 1
                ])));
                return { spreadsheetId };
            }
            if (requestPath.endsWith(`/spreadsheets/${id}`) && !requestPath.includes('/values/')) {
                const tabs = spreadsheets.get(id) || new Map();
                let ids = sheetIds.get(id);
                if (!ids) {
                    ids = new Map();
                    sheetIds.set(id, ids);
                }
                for (const title of tabs.keys()) {
                    if (!ids.has(title)) ids.set(title, ids.size + 1);
                }
                return {
                    sheets: [...tabs.keys()].map(title => ({
                        properties: { title, sheetId: ids.get(title) }
                    }))
                };
            }
            const spreadsheet = spreadsheets.get(id);
            if (!spreadsheet) throw new Error(`Unknown test spreadsheet: ${id}`);
            if (requestPath.endsWith(':batchUpdate') && !requestPath.endsWith('/values:batchUpdate')) {
                for (const request of JSON.parse(options.body).requests) {
                    if (request.addSheet) {
                        const title = request.addSheet.properties.title;
                        if (!spreadsheet.has(title)) {
                            spreadsheet.set(title, []);
                            const ids = sheetIds.get(id);
                            ids.set(title, Math.max(0, ...ids.values()) + 1);
                        }
                    } else if (request.updateSheetProperties) {
                        const { sheetId, title } = request.updateSheetProperties.properties;
                        const ids = sheetIds.get(id);
                        const previousTitle = [...ids.entries()].find(([, currentId]) =>
                            currentId === sheetId
                        )?.[0];
                        if (previousTitle) {
                            const rows = spreadsheet.get(previousTitle);
                            spreadsheet.delete(previousTitle);
                            ids.delete(previousTitle);
                            spreadsheet.set(title, rows);
                            ids.set(title, sheetId);
                        }
                    } else if (request.deleteSheet) {
                        const ids = sheetIds.get(id);
                        const title = [...ids.entries()].find(([, currentId]) =>
                            currentId === request.deleteSheet.sheetId
                        )?.[0];
                        if (title) {
                            spreadsheet.delete(title);
                            ids.delete(title);
                        }
                    }
                }
                return {};
            }
            if (requestPath.includes('/values:batchUpdate')) {
                for (const update of JSON.parse(options.body).data) write(spreadsheet, update.range, update.values);
                return {};
            }
            if (requestPath.includes('/values:batchGet')) {
                return {
                    valueRanges: url.searchParams.getAll('ranges').map(range => {
                        const { title } = parseRange(range);
                        return { range, values: trimRows(spreadsheet.get(title) || []) };
                    })
                };
            }
            if (requestPath.includes('/values/')) {
                const range = requestPath.split('/values/')[1];
                const parsed = parseRange(range);
                if (method === 'GET') return { values: trimRows(spreadsheet.get(parsed.title) || []) };
                if (method === 'PUT') {
                    write(spreadsheet, range, JSON.parse(options.body).values);
                    return {};
                }
            }
            throw new Error(`Unexpected mock Sheets request: ${method} ${requestPath}`);
        }
    };
    return { apiClient, spreadsheets };
}

test('all project slash-command names are unique', () => {
    const commandFiles = findProjectCommands(path.join(__dirname, '../projects'));
    const names = commandFiles.map(file => require(file).data.name);

    assert.equal(new Set(names).size, names.length, `Duplicate slash-command names found: ${names.join(', ')}`);
});

test('Google OAuth file paths use configurable environment values', () => {
    const defaults = getGoogleAuthPaths({});
    assert.equal(
        defaults.credentialsPath,
        path.resolve(__dirname, '../credentials.json')
    );
    assert.equal(
        defaults.tokenPath,
        path.resolve(__dirname, '../.google-token.json')
    );

    const absoluteCredentials = path.join(os.tmpdir(), 'google-credentials.json');
    const configured = getGoogleAuthPaths({
        GOOGLE_CREDENTIALS_PATH: absoluteCredentials,
        GOOGLE_TOKEN_PATH: 'secrets/google-token.json'
    });

    assert.equal(configured.credentialsPath, absoluteCredentials);
    assert.equal(
        configured.tokenPath,
        path.resolve(__dirname, '../secrets/google-token.json')
    );
});

test('Google OAuth setup creates a signed per-server browser flow that survives a process restart', async t => {
    const tokenDirectory = fs.mkdtempSync(path.join(os.tmpdir(), 'google-guild-oauth-test-'));
    t.after(() => fs.rmSync(tokenDirectory, { recursive: true, force: true }));
    const redirectUri = 'https://bot.example.test/google/oauth/callback';
    const env = {
        GOOGLE_OAUTH_CLIENT_ID: 'web-client-id',
        GOOGLE_OAUTH_CLIENT_SECRET: 'web-client-secret',
        GOOGLE_OAUTH_REDIRECT_URI: redirectUri,
        GOOGLE_GUILD_TOKEN_DIR: tokenDirectory
    };
    let authorizationOptions;
    const clientFactory = () => ({
        generateAuthUrl(options) {
            authorizationOptions = options;
            const url = new URL('https://accounts.google.com/o/oauth2/auth');
            url.searchParams.set('state', options.state);
            return url.toString();
        },
        async getToken(code) {
            assert.equal(code, 'google-auth-code');
            return { tokens: { refresh_token: 'guild-refresh-token' } };
        }
    });
    const firstProcess = new GoogleOAuth({
        env,
        clientFactory,
        afterAuthorized: async () => {}
    });
    const authorizationUrl = new URL(firstProcess.createAuthorizationUrl('123', '456'));
    const state = authorizationUrl.searchParams.get('state');
    assert.equal(authorizationOptions.access_type, 'offline');
    assert.equal(authorizationOptions.prompt, 'consent');
    assert.ok(authorizationOptions.scope.includes('https://www.googleapis.com/auth/spreadsheets'));

    let savedTokens;
    const restartedProcess = new GoogleOAuth({
        env,
        clientFactory,
        saveTokens: async (guildId, tokens) => {
            savedTokens = { guildId, tokens };
        },
        afterAuthorized: async () => {}
    });
    const result = await restartedProcess.handleCallback(
        `${redirectUri}?code=google-auth-code&state=${encodeURIComponent(state)}`
    );
    assert.equal(result.statusCode, 200);
    assert.equal(savedTokens.guildId, '123');
    assert.equal(savedTokens.tokens.refresh_token, 'guild-refresh-token');

    const invalid = await restartedProcess.handleCallback(
        `${redirectUri}?code=google-auth-code&state=${encodeURIComponent(`${state}tampered`)}`
    );
    assert.equal(invalid.statusCode, 400);
});

test('Google OAuth token-exchange failures log a safe stage and provider diagnostics', async () => {
    const logEntries = [];
    const redirectUri = 'https://bot.example.test/google/oauth/callback';
    const env = {
        GOOGLE_OAUTH_CLIENT_ID: 'web-client-id',
        GOOGLE_OAUTH_CLIENT_SECRET: 'web-client-secret',
        GOOGLE_OAUTH_REDIRECT_URI: redirectUri
    };
    const oauth = new GoogleOAuth({
        env,
        clientFactory: () => ({
            generateAuthUrl: ({ state }) => `https://accounts.google.com/auth?state=${state}`,
            async getToken() {
                const error = new Error('Google rejected the token exchange');
                error.response = {
                    status: 400,
                    data: {
                        error: 'invalid_grant',
                        error_description: 'Authorization code expired'
                    }
                };
                throw error;
            }
        }),
        loggerInstance: {
            debug() {},
            info() {},
            warn(message, details) { logEntries.push({ level: 'warn', message, details }); },
            error(message, details) { logEntries.push({ level: 'error', message, details }); }
        },
        afterAuthorized: async () => {}
    });

    const authorizationUrl = new URL(oauth.createAuthorizationUrl('123', '456'));
    const result = await oauth.handleCallback(
        `${redirectUri}?code=one-time-code&state=${encodeURIComponent(authorizationUrl.searchParams.get('state'))}`
    );

    assert.equal(result.statusCode, 500);
    assert.equal(logEntries[0].details.guildId, '123');
    assert.equal(logEntries[0].details.stage, 'token_exchange_or_persistence');
    assert.equal(logEntries[0].details.httpStatus, 400);
    assert.equal(logEntries[0].details.googleError, 'invalid_grant');
    assert.doesNotMatch(JSON.stringify(logEntries), /one-time-code|web-client-secret/);
});

test('Google OAuth token paths are isolated by Discord server', () => {
    const tokenDirectory = path.join(os.tmpdir(), 'google-guild-token-paths');
    assert.equal(
        getGoogleGuildTokenPath({ GOOGLE_GUILD_TOKEN_DIR: tokenDirectory }, '123'),
        path.join(tokenDirectory, '123.json')
    );
    assert.notEqual(
        getGoogleGuildTokenPath({ GOOGLE_GUILD_TOKEN_DIR: tokenDirectory }, '123'),
        getGoogleGuildTokenPath({ GOOGLE_GUILD_TOKEN_DIR: tokenDirectory }, '456')
    );
    assert.throws(() => getGoogleGuildTokenPath({}, '../bad-id'), /valid Discord server ID/);
});

test('per-server Google refresh tokens are encrypted on disk and need the host secret to read', t => {
    const tokenDirectory = fs.mkdtempSync(path.join(os.tmpdir(), 'google-encrypted-token-test-'));
    t.after(() => fs.rmSync(tokenDirectory, { recursive: true, force: true }));
    const env = {
        GOOGLE_OAUTH_CLIENT_SECRET: 'test-secret',
        GOOGLE_GUILD_TOKEN_DIR: tokenDirectory
    };

    googleTokenStore.writeGuildTokens(env, '123', { refresh_token: 'private-refresh-token' });
    const stored = JSON.parse(fs.readFileSync(getGoogleGuildTokenPath(env, '123'), 'utf8'));
    assert.equal(stored.version, 1);
    assert.equal(Object.prototype.hasOwnProperty.call(stored, 'refresh_token'), false);
    assert.equal(
        googleTokenStore.readGuildTokens(env, '123').refresh_token,
        'private-refresh-token'
    );
    assert.throws(
        () => googleTokenStore.readGuildTokens({ ...env, GOOGLE_OAUTH_CLIENT_SECRET: 'other-secret' }, '123')
    );
});

test('Google Calendar loads distinct OAuth tokens for different Discord servers', t => {
    const tokenDirectory = fs.mkdtempSync(path.join(os.tmpdir(), 'google-guild-calendar-test-'));
    t.after(() => fs.rmSync(tokenDirectory, { recursive: true, force: true }));
    const env = {
        RENDER: 'true',
        GOOGLE_GUILD_TOKEN_DIR: tokenDirectory,
        GOOGLE_OAUTH_CLIENT_ID: 'web-client-id',
        GOOGLE_OAUTH_CLIENT_SECRET: 'web-client-secret',
        GOOGLE_OAUTH_REDIRECT_URI: 'https://bot.example.test/google/oauth/callback'
    };
    for (const [guildId, refreshToken] of [['123', 'guild-one-token'], ['456', 'guild-two-token']]) {
        googleTokenStore.writeGuildTokens(env, guildId, { refresh_token: refreshToken });
    }

    const calendar = new GoogleCalendar(env);
    const guildOneClient = calendar.loadAuthClient('123');
    const guildTwoClient = calendar.loadAuthClient('456');
    assert.notEqual(guildOneClient, guildTwoClient);
    assert.equal(guildOneClient.credentials.refresh_token, 'guild-one-token');
    assert.equal(guildTwoClient.credentials.refresh_token, 'guild-two-token');
    assert.equal(calendar.isConfiguredForGuild('123'), true);
});

test('browser authorization switches only the connected server from service account to OAuth', async t => {
    const tokenDirectory = fs.mkdtempSync(path.join(os.tmpdir(), 'google-identity-priority-'));
    t.after(() => fs.rmSync(tokenDirectory, { recursive: true, force: true }));
    const env = {
        RENDER: 'true',
        GOOGLE_GUILD_TOKEN_DIR: tokenDirectory,
        GOOGLE_OAUTH_CLIENT_ID: 'web-client-id',
        GOOGLE_OAUTH_CLIENT_SECRET: 'web-client-secret',
        GOOGLE_OAUTH_REDIRECT_URI: 'https://bot.example.test/google/oauth/callback',
        GOOGLE_SERVICE_ACCOUNT_JSON: JSON.stringify({
            type: 'service_account',
            client_email: 'bot@example.iam.gserviceaccount.com',
            private_key: 'test-private-key'
        })
    };
    const calendar = new GoogleCalendar(env);
    assert.deepEqual(calendar.getAuthIdentity('123'), {
        source: 'service_account',
        email: 'bot@example.iam.gserviceaccount.com'
    });

    const oauth = new GoogleOAuth({
        env,
        clientFactory: () => ({
            generateAuthUrl: ({ state }) => `https://accounts.google.com/auth?state=${state}`,
            getToken: async () => ({ tokens: { refresh_token: 'guild-refresh-token' } })
        }),
        afterAuthorized: async () => {}
    });
    const authorizationUrl = new URL(oauth.createAuthorizationUrl('123', '456'));
    const state = authorizationUrl.searchParams.get('state');
    const result = await oauth.handleCallback(`${env.GOOGLE_OAUTH_REDIRECT_URI}?code=test-code&state=${encodeURIComponent(state)}`);
    assert.equal(result.statusCode, 200);
    assert.deepEqual(calendar.getAuthIdentity('123'), { source: 'guild_oauth', email: null });
    assert.equal(calendar.loadAuthClient('123').credentials.refresh_token, 'guild-refresh-token');
    assert.equal(calendar.getAuthIdentity('456').source, 'service_account');
});

test('Google service-account credentials support noninteractive hosted setup', () => {
    const calendar = new GoogleCalendar({
        RENDER: 'true',
        GOOGLE_SERVICE_ACCOUNT_JSON: JSON.stringify({
            type: 'service_account',
            client_email: 'bot@example.iam.gserviceaccount.com',
            private_key: 'test-private-key'
        })
    });

    assert.equal(calendar.isConfigured(), true);
    assert.ok(calendar.loadAuthClient() instanceof require('google-auth-library').JWT);
});

test('Render workload identity uses Google ADC before long-lived keys', () => {
    const calendar = new GoogleCalendar({
        RENDER: 'true',
        GCP_WORKLOAD_IDENTITY_PROVIDER: 'projects/123/locations/global/workloadIdentityPools/pool/providers/render',
        GOOGLE_SERVICE_ACCOUNT_JSON: JSON.stringify({
            type: 'service_account',
            client_email: 'bot@example.iam.gserviceaccount.com',
            private_key: 'test-private-key'
        })
    });

    const authClient = calendar.loadAuthClient();
    assert.ok(authClient instanceof require('google-auth-library').GoogleAuth);
});

test('Render ignores local OAuth files when host identity configuration is missing', () => {
    const calendar = new GoogleCalendar({
        RENDER: 'true',
        GOOGLE_CREDENTIALS_PATH: 'credentials.json',
        GOOGLE_TOKEN_PATH: '.google-token.json'
    });

    assert.equal(calendar.isConfigured(), false);
    assert.throws(
        () => calendar.loadAuthClient(),
        error => error.code === 'GOOGLE_HOSTED_AUTH_NOT_CONFIGURED' &&
            /GOOGLE_SERVICE_ACCOUNT_JSON/.test(error.message)
    );
});

test('Google invalid_grant errors explain how to restore hosted authorization', async () => {
    const calendar = new GoogleCalendar();
    calendar.authClient = {
        async getAccessToken() {
            throw new Error('[{"error":"invalid_grant"}]');
        }
    };

    await assert.rejects(
        calendar.getAccessToken(),
        error => error.code === 'GOOGLE_OAUTH_INVALID_GRANT' &&
            /admin google-auth/.test(error.message)
    );
});

test('Google Calendar API failures log guild, auth source, HTTP status, and provider message', async () => {
    const logEntries = [];
    const calendar = new GoogleCalendar({
        RENDER: 'true',
        GOOGLE_SERVICE_ACCOUNT_JSON: JSON.stringify({
            type: 'service_account',
            client_email: 'bot@example.iam.gserviceaccount.com',
            private_key: 'test-private-key'
        })
    }, {
        apiClient: {
            async request() {
                const error = new Error('REST request failed with status 403 Forbidden');
                error.status = 403;
                error.providerMessage = 'The caller does not have permission';
                throw error;
            }
        },
        loggerInstance: {
            debug() {},
            info() {},
            warn() {},
            error(message, details) { logEntries.push({ message, details }); }
        }
    });
    calendar.authClient = { async getAccessToken() { return 'test-access-token'; } };

    await assert.rejects(
        calendar.request('/calendars/primary/events', {}, '123'),
        /status 403/
    );

    const apiFailure = logEntries.find(entry => entry.details.stage === 'calendar_api_request');
    assert.equal(apiFailure.details.guildId, '123');
    assert.equal(apiFailure.details.authSource, 'service_account');
    assert.equal(apiFailure.details.httpStatus, 403);
    assert.equal(apiFailure.details.providerMessage, 'The caller does not have permission');
    assert.doesNotMatch(JSON.stringify(logEntries), /test-access-token|test-private-key/);
});

test('Google ADC missing tokens fail with an explicit authorization error', async () => {
    const calendar = new GoogleCalendar();
    calendar.authClient = { async getAccessToken() { return null; } };

    await assert.rejects(calendar.getAccessToken(), /Failed to retrieve access token/);
});

test('Discord-configured Google Sheets mappings override host defaults', t => {
    const configDirectory = fs.mkdtempSync(path.join(os.tmpdir(), 'sheets-env-config-test-'));
    t.after(() => fs.rmSync(configDirectory, { recursive: true, force: true }));
    fs.writeFileSync(path.join(configDirectory, 'guild-spreadsheets.json'), JSON.stringify({
        '123': 'file-sheet'
    }));

    const mirror = new GoogleSheetsStateMirror({
        env: {
            GOOGLE_SHEETS_GUILD_SPREADSHEETS_JSON: JSON.stringify({
                '123': 'env-sheet',
                '456': 'another-sheet'
            })
        },
        spreadsheetConfigPath: path.join(configDirectory, 'spreadsheet.json')
    });

    assert.deepEqual(mirror.readGuildSpreadsheetIds(), {
        '123': 'file-sheet',
        '456': 'another-sheet'
    });
});

test('Google Sheets API requests use the OAuth identity for the requested Discord server', async () => {
    const requestedGuildIds = [];
    const mirror = new GoogleSheetsStateMirror({
        authProvider: {
            async getAccessToken(guildId) {
                requestedGuildIds.push(guildId);
                return 'test-access-token';
            }
        },
        apiClient: {
            async request() {
                return { ok: true };
            }
        }
    });

    await mirror.request('/spreadsheets/server-sheet', {}, '123');
    assert.deepEqual(requestedGuildIds, ['123']);
});

test('Render health endpoint responds over HTTP', async t => {
    const server = await startHealthServer({ port: 0, host: '127.0.0.1' });
    t.after(() => new Promise(resolve => server.close(resolve)));

    const response = await fetch(`http://127.0.0.1:${server.address().port}/healthz`);
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), { status: 'ok' });
});

test('configured keep-alive pings its URL every 45 seconds and stops cleanly', async () => {
    let scheduledCallback;
    let scheduledInterval;
    let cancelledTimer;
    let request;
    const warnings = [];
    const stop = startKeepAlive({
        url: 'https://example.test/healthz',
        logger: { warn: (...args) => warnings.push(args) },
        fetchImpl: async (url, options) => {
            request = { url: url.toString(), method: options.method };
            return { ok: false, status: 503, body: null };
        },
        schedule(callback, interval) {
            scheduledCallback = callback;
            scheduledInterval = interval;
            return { unref() {} };
        },
        cancel(timer) {
            cancelledTimer = timer;
        }
    });

    assert.equal(scheduledInterval, 45_000);
    scheduledCallback();
    await new Promise(resolve => setImmediate(resolve));
    assert.deepEqual(request, {
        url: 'https://example.test/healthz',
        method: 'GET'
    });
    assert.equal(warnings[0][0], 'Keep-alive ping returned a non-success HTTP status');
    assert.deepEqual(warnings[0][1], {
        host: 'example.test',
        status: 503
    });

    stop();
    assert.ok(cancelledTimer);
});

test('keep-alive reports aborted requests as endpoint timeouts', async () => {
    let scheduledCallback;
    const warnings = [];
    const stop = startKeepAlive({
        url: 'https://example.test/healthz',
        logger: { warn: (...args) => warnings.push(args) },
        fetchImpl: async () => {
            throw new DOMException('This operation was aborted', 'AbortError');
        },
        schedule(callback) {
            scheduledCallback = callback;
            return { unref() {} };
        },
        cancel() {}
    });

    scheduledCallback();
    await new Promise(resolve => setImmediate(resolve));
    assert.deepEqual(warnings[0], [
        'Keep-alive ping timed out',
        { host: 'example.test', timeoutMs: 10_000 }
    ]);
    stop();
});

test('logger keeps Discord API errors readable and redacts interaction tokens', () => {
    const error = new Error('Unknown interaction');
    Object.assign(error, {
        code: 10062,
        status: 404,
        method: 'POST',
        url: 'https://discord.com/api/v10/interactions/123456789/secret-interaction-token/callback?token=also-secret'
    });

    const safe = logger._sanitize([error, { access_token: 'oauth-secret' }]);
    const output = JSON.stringify(safe);

    assert.equal(safe[0].message, 'Unknown interaction');
    assert.equal(safe[0].code, 10062);
    assert.match(safe[0].url, /\/interactions\/123456789\/\[REDACTED\]/);
    assert.doesNotMatch(output, /secret-interaction-token|also-secret|oauth-secret/);
});

test('REST manager caches successful GET responses', async () => {
    const cache = new MemoryCache();
    let requestCount = 0;
    const rest = new RestManager(cache, async () => {
        requestCount++;
        return {
            ok: true,
            headers: { get: () => 'application/json' },
            json: async () => ({ request: requestCount })
        };
    });

    assert.deepEqual(await rest.request('https://example.test/data'), { request: 1 });
    assert.deepEqual(await rest.request('https://example.test/data'), { request: 1 });
    assert.equal(requestCount, 1);
});

test('REST manager shares concurrent GET requests with identical headers', async () => {
    const cache = new MemoryCache();
    let requestCount = 0;
    const rest = new RestManager(cache, async () => {
        requestCount++;
        await new Promise(resolve => setTimeout(resolve, 10));
        return {
            ok: true,
            headers: { get: () => 'application/json' },
            json: async () => ({ request: requestCount })
        };
    });

    const [first, second] = await Promise.all([
        rest.request('https://example.test/data', { headers: { Accept: 'application/json' } }),
        rest.request('https://example.test/data', { headers: { Accept: 'application/json' } })
    ]);

    assert.deepEqual(first, { request: 1 });
    assert.deepEqual(second, { request: 1 });
    assert.equal(requestCount, 1);
});

test('REST manager keeps cached responses separate for different request headers', async () => {
    const cache = new MemoryCache();
    let requestCount = 0;
    const rest = new RestManager(cache, async () => {
        requestCount++;
        return {
            ok: true,
            headers: { get: () => 'application/json' },
            json: async () => ({ request: requestCount })
        };
    });

    assert.deepEqual(
        await rest.request('https://example.test/data', { headers: { Accept: 'application/json' } }),
        { request: 1 }
    );
    assert.deepEqual(
        await rest.request('https://example.test/data', { headers: { Accept: 'application/vnd.example+json' } }),
        { request: 2 }
    );
    assert.equal(requestCount, 2);
});

test('REST manager does not cache requests that change data', async () => {
    const cache = new MemoryCache();
    let requestCount = 0;
    const rest = new RestManager(cache, async () => {
        requestCount++;
        return {
            ok: true,
            headers: { get: () => 'application/json' },
            json: async () => ({ request: requestCount })
        };
    });

    await rest.request('https://example.test/data', { method: 'POST', body: '{}' });
    await rest.request('https://example.test/data', { method: 'POST', body: '{}' });
    assert.equal(requestCount, 2);
});

test('REST manager rejects non-HTTP protocols', async () => {
    const rest = new RestManager(new MemoryCache(), async () => {
        throw new Error('fetch should not be called');
    });

    await assert.rejects(rest.request('file:///data'), /HTTP or HTTPS/);
});

test('REST manager exposes API error details without discarding the status code', async () => {
    const rest = new RestManager(new MemoryCache(), async () => ({
        ok: false,
        status: 403,
        statusText: 'Forbidden',
        json: async () => ({ error: { message: 'insufficient authentication scopes' } })
    }));

    await assert.rejects(
        rest.request('https://example.test/data'),
        error => error.status === 403 && error.providerMessage === 'insufficient authentication scopes'
    );
});

test('default cache and log paths use platform cache locations without undefined segments', () => {
    const appPaths = new AppPaths({}, process.platform, os.homedir());
    const cacheDirectory = appPaths.getCacheDirectory();
    const logFilePath = appPaths.getLogFilePath();

    assert.ok(path.isAbsolute(cacheDirectory));
    assert.ok(path.isAbsolute(logFilePath));
    assert.doesNotMatch(cacheDirectory, /(?:^|[\\/])undefined(?:[\\/]|$)/i);
    assert.doesNotMatch(logFilePath, /(?:^|[\\/])undefined(?:[\\/]|$)/i);
});

test('TMP_PATH keeps application cache and log files under the configured root', () => {
    const appPaths = new AppPaths({
        TMP_PATH: 'C:\\app-data',
        APP_ID: 'test-app'
    });
    assert.equal(
        appPaths.getCacheDirectory(),
        path.resolve('C:\\app-data', 'discord-bot-test-app', 'cache')
    );
    assert.equal(
        appPaths.getLogFilePath(),
        path.resolve('C:\\app-data', 'discord-bot-test-app', 'bot.log')
    );
});

test('Google Sheets mirror stores normalized records in separate tabs and splits poll votes', async t => {
    const configDirectory = fs.mkdtempSync(path.join(os.tmpdir(), 'sheets-state-test-'));
    t.after(() => fs.rmSync(configDirectory, { recursive: true, force: true }));
    const spreadsheetConfigPath = path.join(configDirectory, 'spreadsheet.json');
    fs.writeFileSync(path.join(configDirectory, 'guild-spreadsheets.json'), JSON.stringify({
        '123': 'test-sheet'
    }));
    const { apiClient, spreadsheets } = createMemorySheetsApi();
    spreadsheets.set('test-sheet', new Map());
    const mirror = new GoogleSheetsStateMirror({
        env: {},
        authProvider: { getAccessToken: async () => 'test-token' },
        apiClient,
        spreadsheetConfigPath
    });

    await mirror.mirrorSnapshot('WouldYouRather/123.json', {
        schema_version: 1,
        guild_id: '123',
        config: { default_channel_id: 'channel', k_factor: 32, matchmaking_pool_size: 5 },
        scenarios: [{ scenario_id: 'wyr_a', prompt_text: 'Tea or coffee?', elo_rating: 1200, status: 'active' }],
        polls: [{
            poll_id: 'poll-1',
            scenario_a_id: 'wyr_a',
            scenario_b_id: 'wyr_b',
            status: 'active',
            votes: { user1: { choice: 'A', voted_at: '2026-01-01T00:00:00.000Z' } }
        }],
        access: { user2: { level: 'admin', added_by: 'user1', notes: '' } },
        audit_logs: [{ log_id: 'log-1', payload: { reason: 'setup' } }]
    });

    const tabs = spreadsheets.get('test-sheet');
    assert.deepEqual(tabs.get('wyr_scenarios')[0], sheetsSchema.getHeaders('wyr_scenarios'));
    assert.equal(tabs.get('wyr_scenarios')[1][0], '123');
    assert.equal(tabs.get('wyr_polls')[1][0], '123');
    assert.deepEqual(tabs.get('wyr_votes')[1].slice(1, 5), [
        'poll-1', 'user1', 'A', '2026-01-01T00:00:00.000Z'
    ]);
    assert.equal(tabs.get('wyr_audit_logs')[1][5], '{"reason":"setup"}');
    assert.equal(tabs.has('admin_config'), true);
    assert.equal(tabs.has('BotState'), false);

    const restored = await mirror.readGuildSnapshots('123');
    const pollState = restored.snapshots.find(([key]) => key === 'WouldYouRather/123.json')[1];
    assert.equal(pollState.config.k_factor, 32);
    assert.equal(pollState.scenarios[0].elo_rating, 1200);
    assert.deepEqual(pollState.polls[0].votes, {
        user1: { choice: 'A', voted_at: '2026-01-01T00:00:00.000Z' }
    });
    assert.deepEqual(pollState.audit_logs[0].payload, { reason: 'setup' });
});

test('Google Sheets share links are restricted to valid docs.google.com spreadsheet URLs', () => {
    const mirror = new GoogleSheetsStateMirror({ env: {} });

    assert.equal(
        mirror.parseSpreadsheetUrl('https://docs.google.com/spreadsheets/d/sheet_ID-123/edit?usp=sharing'),
        'sheet_ID-123'
    );
    assert.equal(
        mirror.parseSpreadsheetUrl('https://docs.google.com/spreadsheets/u/0/d/sheet_ID-123/edit'),
        'sheet_ID-123'
    );
    for (const url of [
        'not a URL',
        'http://docs.google.com/spreadsheets/d/sheet_ID-123/edit',
        'https://docs.google.com.evil.test/spreadsheets/d/sheet_ID-123/edit',
        'https://drive.google.com/spreadsheets/d/sheet_ID-123/edit',
        'https://docs.google.com/document/d/sheet_ID-123/edit'
    ]) {
        assert.throws(() => mirror.parseSpreadsheetUrl(url), /Google Sheets|spreadsheet/);
    }
});

test('Google Sheets setup preserves the legacy BotState tab while creating normalized tables', async t => {
    const configDirectory = fs.mkdtempSync(path.join(os.tmpdir(), 'sheets-legacy-test-'));
    t.after(() => fs.rmSync(configDirectory, { recursive: true, force: true }));
    const legacyRows = [
        ['state_key', 'chunk_index', 'updated_at', 'state_chunk'],
        ['skillTree/123.json', '0', '2026-01-01T00:00:00.000Z', '{"guild_id":"123"}']
    ];
    const { apiClient, spreadsheets } = createMemorySheetsApi();
    spreadsheets.set('legacy-sheet', new Map([['BotState', legacyRows.map(row => [...row])]]));
    const mirror = new GoogleSheetsStateMirror({
        env: {},
        authProvider: { getAccessToken: async () => 'test-token' },
        apiClient,
        spreadsheetConfigPath: path.join(configDirectory, 'spreadsheet.json')
    });

    await mirror.setGuildSpreadsheetId('123', 'legacy-sheet');

    assert.deepEqual(spreadsheets.get('legacy-sheet').get('BotState'), legacyRows);
    assert.equal(spreadsheets.get('legacy-sheet').has('skill_achievements'), true);
});

test('Google Sheets setup migrates incompatible tabs and preserves their data', async t => {
    const configDirectory = fs.mkdtempSync(path.join(os.tmpdir(), 'sheets-header-test-'));
    t.after(() => fs.rmSync(configDirectory, { recursive: true, force: true }));
    const existingRows = [
        ['guild_id', 'old_setting'],
        ['123', 'keep this value']
    ];
    const { apiClient, spreadsheets } = createMemorySheetsApi();
    spreadsheets.set('conflicting-sheet', new Map([
        ['admin_config', existingRows.map(row => [...row])]
    ]));
    const mirror = new GoogleSheetsStateMirror({
        env: {},
        authProvider: { getAccessToken: async () => 'test-token' },
        apiClient,
        spreadsheetConfigPath: path.join(configDirectory, 'spreadsheet.json')
    });

    const setup = await mirror.setGuildSpreadsheetId('123', 'conflicting-sheet');
    const tabs = spreadsheets.get('conflicting-sheet');
    assert.deepEqual(setup.archivedTabs, [{
        tableName: 'admin_config',
        backupTitle: 'admin_config_backup'
    }]);
    assert.equal(tabs.has('admin_config_backup'), false);
    assert.deepEqual(tabs.get('admin_config')[0], sheetsSchema.getHeaders('admin_config'));
    assert.equal(tabs.get('admin_config')[1][0], '123');
    assert.equal(tabs.get('admin_config')[1].at(-1), '{"old_setting":"keep this value"}');
    assert.equal(mirror.getGuildSpreadsheetId('123'), 'conflicting-sheet');
});

test('Google Sheets setup merges duplicate backup tabs, deduplicates rows, and removes backups', async t => {
    const configDirectory = fs.mkdtempSync(path.join(os.tmpdir(), 'sheets-backup-merge-test-'));
    t.after(() => fs.rmSync(configDirectory, { recursive: true, force: true }));
    const scenarioHeader = sheetsSchema.getHeaders('wyr_scenarios');
    const scenario = sheetsSchema.encodeRecord('wyr_scenarios', '123', {
        scenario_id: 'scenario-1',
        prompt_text: 'Updated canonical prompt',
        status: 'removed'
    });
    const backupScenario = sheetsSchema.encodeRecord('wyr_scenarios', '123', {
        scenario_id: 'scenario-1',
        prompt_text: 'Older backup prompt',
        status: 'active'
    });
    const olderScenario = sheetsSchema.encodeRecord('wyr_scenarios', '456', {
        scenario_id: 'scenario-2',
        prompt_text: 'Another guild scenario',
        status: 'active'
    });
    const { apiClient, spreadsheets } = createMemorySheetsApi();
    spreadsheets.set('duplicate-sheet', new Map([
        ['wyr_scenarios', [scenarioHeader, scenario]],
        ['wyr_scenarios_backup', [scenarioHeader, backupScenario]],
        ['wyr_scenarios_backup_2', [scenarioHeader, olderScenario]]
    ]));
    fs.writeFileSync(path.join(configDirectory, 'guild-spreadsheets.json'), JSON.stringify({
        '123': 'duplicate-sheet'
    }));
    const mirror = new GoogleSheetsStateMirror({
        env: {},
        authProvider: { getAccessToken: async () => 'test-token' },
        apiClient,
        spreadsheetConfigPath: path.join(configDirectory, 'spreadsheet.json')
    });

    await mirror.ensureDatabaseTabs('duplicate-sheet');

    const tabs = spreadsheets.get('duplicate-sheet');
    assert.equal(tabs.has('wyr_scenarios_backup'), false);
    assert.equal(tabs.has('wyr_scenarios_backup_2'), false);
    assert.deepEqual(tabs.get('wyr_scenarios').slice(1), [
        scenario,
        olderScenario
    ]);
});

test('Google Sheets mirror routes normalized tables only to each guild’s configured spreadsheet', async t => {
    const configDirectory = fs.mkdtempSync(path.join(os.tmpdir(), 'sheets-guild-test-'));
    t.after(() => fs.rmSync(configDirectory, { recursive: true, force: true }));
    const spreadsheetConfigPath = path.join(configDirectory, 'spreadsheet.json');
    const { apiClient, spreadsheets } = createMemorySheetsApi();
    spreadsheets.set('sheet-one', new Map());
    spreadsheets.set('sheet-two', new Map());
    fs.writeFileSync(path.join(configDirectory, 'guild-spreadsheets.json'), JSON.stringify({
        '111': 'sheet-one',
        '222': 'sheet-two'
    }));
    const mirror = new GoogleSheetsStateMirror({
        env: {},
        authProvider: { getAccessToken: async () => 'test-token' },
        apiClient,
        spreadsheetConfigPath
    });

    await Promise.all([
        mirror.mirrorSnapshot('admin-commands/111.json', {
            guildId: '111',
            config: {},
            access: [{ userId: 'one' }],
            announcements: [],
            drafts: [],
            auditLogs: []
        }),
        mirror.mirrorSnapshot('skillTree/222.json', {
            guild_id: '222',
            config: {},
            achievements: [],
            achievement_dependencies: [],
            user_achievements: [],
            exp_recommendations: [],
            system_action_logs: [],
            approved_users: [{ discord_user_id: 'two' }]
        })
    ]);

    assert.equal(spreadsheets.get('sheet-one').get('admin_access')[1][0], '111');
    assert.equal(spreadsheets.get('sheet-one').get('skill_approved_users').length, 1);
    assert.equal(spreadsheets.get('sheet-two').get('skill_approved_users')[1][0], '222');
    assert.equal(spreadsheets.get('sheet-two').get('admin_access').length, 1);
});

test('Google Sheets pull reconstructs normalized records and push replaces local tables', async t => {
    const configDirectory = fs.mkdtempSync(path.join(os.tmpdir(), 'sheets-sync-test-'));
    t.after(() => fs.rmSync(configDirectory, { recursive: true, force: true }));
    const env = {
        TMP_PATH: configDirectory,
        APP_ID: 'sheets-sync-test'
    };
    const cacheDirectory = new AppPaths(env).getCacheDirectory();
    const spreadsheetConfigPath = path.join(configDirectory, 'config', 'spreadsheet.json');
    fs.mkdirSync(path.dirname(spreadsheetConfigPath), { recursive: true });

    const localSkillTree = path.join(cacheDirectory, 'skillTree', '123.json');
    const otherGuildSkillTree = path.join(cacheDirectory, 'skillTree', '456.json');
    const staleWouldYouRather = path.join(cacheDirectory, 'wouldYouRather', '123.json');
    const localMeetupLinks = path.join(cacheDirectory, 'meetup', 'links.json');
    fs.mkdirSync(path.dirname(localSkillTree), { recursive: true });
    fs.mkdirSync(path.dirname(otherGuildSkillTree), { recursive: true });
    fs.mkdirSync(path.dirname(staleWouldYouRather), { recursive: true });
    fs.mkdirSync(path.dirname(localMeetupLinks), { recursive: true });
    fs.writeFileSync(staleWouldYouRather, JSON.stringify({ guild_id: '123', stale: true }));
    fs.writeFileSync(localSkillTree, JSON.stringify({
        version: 1,
        guild_id: '123',
        config: {},
        achievements: [],
        user_achievements: [],
        approved_users: [],
        local_only: true
    }));
    fs.writeFileSync(otherGuildSkillTree, JSON.stringify({
        version: 1,
        guild_id: '456',
        config: {},
        achievements: [],
        user_achievements: [],
        approved_users: [],
        keep: true
    }));
    fs.writeFileSync(localMeetupLinks, JSON.stringify({
        oldGuildLink: { eventId: 'old-event', calendarId: 'calendar', guildId: '123' },
        otherGuildLink: { eventId: 'other-event', calendarId: 'calendar', guildId: '456' }
    }));

    const remoteSkillTree = {
        version: 1,
        guild_id: '123',
        config: {},
        achievements: [],
        user_achievements: [],
        approved_users: [],
        pulled: true
    };
    const remoteMeetupLinks = {
        importedGuildLink: { eventId: 'imported-event', calendarId: 'calendar', guildId: '123' }
    };
    const { apiClient, spreadsheets } = createMemorySheetsApi();
    const requests = [];
    const originalRequest = apiClient.request.bind(apiClient);
    apiClient.request = async (url, options) => {
        requests.push({ url: new URL(url), method: options?.method || 'GET' });
        return originalRequest(url, options);
    };
    spreadsheets.set('sync-sheet', new Map());
    fs.writeFileSync(path.join(path.dirname(spreadsheetConfigPath), 'guild-spreadsheets.json'), JSON.stringify({
        '123': 'sync-sheet'
    }));
    const mirror = new GoogleSheetsStateMirror({
        env,
        authProvider: { getAccessToken: async () => 'test-token' },
        apiClient,
        spreadsheetConfigPath
    });

    await mirror.mirrorSnapshot('skillTree/123.json', remoteSkillTree);
    await mirror.mirrorSnapshot('meetup/links.json', remoteMeetupLinks);
    const sheetTables = spreadsheets.get('sync-sheet');
    sheetTables.get('skill_achievements').push(sheetsSchema.encodeRecord(
        'skill_achievements',
        '456',
        { achievement_id: 'foreign', title: 'Other guild' }
    ));
    requests.length = 0;
    const pulled = await mirror.pullGuildState('123');
    assert.equal(requests.length, 1);
    assert.match(requests[0].url.pathname, /\/values:batchGet$/);
    const pulledSkillTree = JSON.parse(fs.readFileSync(localSkillTree, 'utf8'));
    assert.equal(pulledSkillTree.guild_id, '123');
    assert.deepEqual(pulledSkillTree.config, {
        mod_role_id: null,
        mod_channel_id: null,
        updated_at: null
    });
    assert.equal(pulledSkillTree.version, 1);
    assert.deepEqual(pulledSkillTree.achievements, []);
    assert.deepEqual(JSON.parse(fs.readFileSync(otherGuildSkillTree, 'utf8')).keep, true);
    assert.deepEqual(JSON.parse(fs.readFileSync(localMeetupLinks, 'utf8')), {
        otherGuildLink: { eventId: 'other-event', calendarId: 'calendar', guildId: '456' },
        ...remoteMeetupLinks
    });
    assert.equal(fs.existsSync(staleWouldYouRather), false);
    assert.equal(pulled.fileCount, 5);
    assert.equal(pulled.ignoredRowCount, 1);

    const changedLocalSkillTree = {
        ...pulledSkillTree,
        achievements: [{ achievement_id: 'first', title: 'Changed', goal_exp: 20 }]
    };
    fs.writeFileSync(localSkillTree, JSON.stringify(changedLocalSkillTree));
    const pushed = await mirror.pushGuildState('123');
    const tabs = spreadsheets.get('sync-sheet');
    const skillRows = tabs.get('skill_achievements').slice(1);
    assert.deepEqual(skillRows.find(row => row[0] === '123').slice(0, 3), ['123', 'first', 'Changed']);
    assert.deepEqual(skillRows.find(row => row[0] === '456').slice(0, 3), ['456', 'foreign', 'Other guild']);
    assert.deepEqual(tabs.get('meetup_event_links')[1].slice(0, 4), [
        '123', 'importedGuildLink', 'imported-event', 'calendar'
    ]);
    assert.equal(pushed.snapshotCount, 2);

    fs.writeFileSync(localSkillTree, JSON.stringify({
        ...changedLocalSkillTree,
        achievements: []
    }));
    await mirror.pushGuildState('123');
    assert.deepEqual(tabs.get('skill_achievements').slice(1).filter(row => row[0]).map(row => row[0]), ['456']);
});

test('Google Sheets state mirror creates and remembers a titled spreadsheet', async t => {
    const configDirectory = fs.mkdtempSync(path.join(os.tmpdir(), 'sheets-state-test-'));
    t.after(() => fs.rmSync(configDirectory, { recursive: true, force: true }));
    const spreadsheetConfigPath = path.join(configDirectory, 'spreadsheet.json');
    const { apiClient, spreadsheets } = createMemorySheetsApi();
    const mirror = new GoogleSheetsStateMirror({
        env: {
            GOOGLE_SHEETS_SPREADSHEET_NAME: 'DiscordBot Test Data'
        },
        authProvider: { getAccessToken: async () => 'test-token' },
        apiClient,
        spreadsheetConfigPath
    });

    await mirror.ensureDatabaseTabs();

    assert.equal(mirror.spreadsheetId, 'memory-1');
    assert.equal(JSON.parse(fs.readFileSync(spreadsheetConfigPath, 'utf8')).spreadsheetId, 'memory-1');
    assert.equal(spreadsheets.get('memory-1').has('admin_config'), true);
    assert.equal(spreadsheets.get('memory-1').has('meetup_calendar_events'), true);
    assert.equal(spreadsheets.get('memory-1').has('BotState'), false);

    const restoredMirror = new GoogleSheetsStateMirror({
        env: { GOOGLE_SHEETS_SPREADSHEET_NAME: 'DiscordBot Test Data' },
        apiClient,
        spreadsheetConfigPath
    });
    assert.equal(restoredMirror.spreadsheetId, 'memory-1');
});

test('Google Sheets 403 diagnostics identify the required configuration checks', async () => {
    const mirror = new GoogleSheetsStateMirror({
        env: { GOOGLE_SHEETS_SPREADSHEET_ID: 'test-sheet' },
        authProvider: { getAccessToken: async () => 'test-token' },
        apiClient: {
/**
 * Executes request.
 * @returns {*|Promise<*>} Operation result.
 */
            async request() {
                const error = new Error('REST request failed with status 403 Forbidden: insufficient authentication scopes');
                error.status = 403;
                error.providerMessage = 'insufficient authentication scopes';
                throw error;
            }
        }
    });

    test('startup hydration continues after a guild Sheets read fails', async () => {
        const mirror = new GoogleSheetsStateMirror();
        mirror.guildSpreadsheetIds = { '123': 'sheet-one', '456': 'sheet-two' };
        const pulled = [];
        mirror.pullGuildState = async guildId => {
            pulled.push(guildId);
            if (guildId === '123') throw new Error('test Sheets quota exceeded');
        };

        const failures = await mirror.hydrateConfiguredGuilds();

        assert.deepEqual(pulled, ['123', '456']);
        assert.equal(failures.length, 1);
        assert.equal(failures[0].guildId, '123');
        assert.match(failures[0].error.message, /quota exceeded/);
    });

    test('startup hydration stops issuing reads after a Sheets quota response', async () => {
        const mirror = new GoogleSheetsStateMirror();
        mirror.guildSpreadsheetIds = { '123': 'sheet-one', '456': 'sheet-two' };
        const pulled = [];
        mirror.pullGuildState = async guildId => {
            pulled.push(guildId);
            const error = new Error('test Sheets quota exceeded');
            error.status = 429;
            throw error;
        };

        const failures = await mirror.hydrateConfiguredGuilds();

        assert.deepEqual(pulled, ['123']);
        assert.deepEqual(failures.map(failure => failure.guildId), ['123', '456']);
    });

    await assert.rejects(
        mirror.request('/spreadsheets/test-sheet'),
        /insufficient authentication scopes.*Google account.*Sheets scope.*google-auth action:connect/
    );
});

test('Google Sheets permission errors explain per-server account Editor access without CLI setup', async () => {
    const mirror = new GoogleSheetsStateMirror({
        env: {
            GOOGLE_SERVICE_ACCOUNT_JSON: JSON.stringify({
                type: 'service_account',
                client_email: 'bot@example.iam.gserviceaccount.com'
            })
        },
        authProvider: { getAccessToken: async () => 'test-token' },
        apiClient: {
            async request() {
                const error = new Error('REST request failed with status 403 Forbidden');
                error.status = 403;
                error.providerMessage = 'The caller does not have permission';
                throw error;
            }
        }
    });

    await assert.rejects(
        mirror.request('/spreadsheets/test-sheet'),
        error => {
            assert.equal(error.status, 403);
            assert.match(error.message, /Share this exact spreadsheet.*Editor/);
            assert.match(error.message, /Google account connected for this Discord server/);
            assert.match(error.message, /Calendar Writer access is separate/);
            assert.match(error.message, /do not require command-line setup/);
            return true;
        }
    );
});

test('configured guild interactions hydrate from Sheets and block when hydration fails', async () => {
    const originalIsConfigured = sheetsStateMirror.isConfigured;
    const originalPullGuildState = sheetsStateMirror.pullGuildState;
    const calls = [];
    sheetsStateMirror.isConfigured = guildId => guildId === '123';
    sheetsStateMirror.pullGuildState = async guildId => {
        calls.push(guildId);
    };
    const interaction = { guildId: '123', customId: 'meetup:test', isChatInputCommand: () => false };
    try {
        await hydrateInteractionState(interaction);
        assert.deepEqual(calls, ['123']);

        const failingInteraction = { guildId: '123', customId: 'meetup:test', isChatInputCommand: () => false };
        sheetsStateMirror.pullGuildState = async () => {
            throw new Error('test Sheets outage');
        };
        await assert.rejects(
            hydrateInteractionState(failingInteraction),
            error => error.code === 'SHEETS_STATE_UNAVAILABLE' && /test Sheets outage/.test(error.message)
        );
    } finally {
        sheetsStateMirror.isConfigured = originalIsConfigured;
        sheetsStateMirror.pullGuildState = originalPullGuildState;
    }
});

test('Google auth recovery commands remain usable when Sheets hydration fails', async () => {
    const originalIsConfigured = sheetsStateMirror.isConfigured;
    const originalPullGuildState = sheetsStateMirror.pullGuildState;
    let pulls = 0;
    sheetsStateMirror.isConfigured = () => true;
    sheetsStateMirror.pullGuildState = async () => {
        pulls++;
        throw new Error('test Sheets outage');
    };
    const interaction = subcommand => ({
        guildId: '123',
        commandName: 'admin',
        options: { getSubcommand: () => subcommand },
        isChatInputCommand: () => true
    });
    try {
        await hydrateInteractionState(interaction('google-auth'));
        assert.equal(pulls, 0);
        await assert.rejects(hydrateInteractionState(interaction('setup')), { code: 'SHEETS_STATE_UNAVAILABLE' });
        assert.equal(pulls, 1);
    } finally {
        sheetsStateMirror.isConfigured = originalIsConfigured;
        sheetsStateMirror.pullGuildState = originalPullGuildState;
    }
});

test('Sheets hydration error falls back to a follow-up when Discord already acknowledged the interaction', async () => {
    const originalIsConfigured = sheetsStateMirror.isConfigured;
    const originalPullGuildState = sheetsStateMirror.pullGuildState;
    const originalError = logger.error;
    const originalWarn = logger.warn;
    const calls = [];
    sheetsStateMirror.isConfigured = () => true;
    sheetsStateMirror.pullGuildState = async () => {
        throw new Error('test Sheets outage');
    };
    logger.error = () => {};
    logger.warn = (message, details) => calls.push({ type: 'warn', message, details });
    const interaction = {
        guildId: '123',
        commandName: 'test',
        user: { id: '456' },
        options: { getSubcommand: () => null },
        isAutocomplete: () => false,
        isChatInputCommand: () => true,
        isStringSelectMenu: () => false,
        isButton: () => false,
        deferred: false,
        replied: false,
        async reply() {
            calls.push({ type: 'reply' });
            const error = new Error('Interaction has already been acknowledged.');
            error.code = 40060;
            throw error;
        },
        async followUp(payload) {
            calls.push({ type: 'followUp', payload });
        }
    };

    try {
        await require('../events/interactionCreate.discord-event').execute(interaction);
        assert.deepEqual(calls.map(call => call.type), ['reply', 'warn', 'followUp']);
        assert.match(calls[2].payload.content, /test Sheets outage/);
    } finally {
        sheetsStateMirror.isConfigured = originalIsConfigured;
        sheetsStateMirror.pullGuildState = originalPullGuildState;
        logger.error = originalError;
        logger.warn = originalWarn;
    }
});

test('autocomplete interactions use the hydrated cache without waiting for Sheets', async () => {
    const originalIsConfigured = sheetsStateMirror.isConfigured;
    const originalPullGuildState = sheetsStateMirror.pullGuildState;
    const calls = [];
    sheetsStateMirror.isConfigured = guildId => guildId === '123';
    sheetsStateMirror.pullGuildState = async guildId => calls.push(guildId);
    let response;
    const command = {
/**
 * Executes autocomplete.
 * @returns {*|Promise<*>} Operation result.
 */
        async autocomplete(interaction) {
            await interaction.respond([{ name: 'Test 2 (test_2)', value: 'test_2' }]);
        }
    };
    const interaction = {
        guildId: '123',
        commandName: 'skilltree-admin',
        client: { commands: new Map([['skilltree-admin', command]]) },
        user: { id: '456' },
        isAutocomplete: () => true,
        isChatInputCommand: () => false,
/**
 * Executes respond.
 * @returns {*|Promise<*>} Operation result.
 */
        async respond(choices) {
            response = choices;
        }
    };
    try {
        await require('../events/interactionCreate.discord-event').execute(interaction);
        assert.deepEqual(calls, []);
        assert.deepEqual(response, [{ name: 'Test 2 (test_2)', value: 'test_2' }]);
    } finally {
        sheetsStateMirror.isConfigured = originalIsConfigured;
        sheetsStateMirror.pullGuildState = originalPullGuildState;
    }
});

test('slash command failures are logged with guild, user, subcommand, and stack context', async () => {
    const originalIsConfigured = sheetsStateMirror.isConfigured;
    const originalError = logger.error;
    const logs = [];
    const failure = new Error('test command failure');
    sheetsStateMirror.isConfigured = () => false;
    logger.error = (message, details) => logs.push({ message, details });
    const interaction = {
        guildId: '123',
        channelId: '456',
        commandName: 'skilltree-admin',
        user: { id: '789', tag: 'test-user' },
        client: {
            commands: new Map([['skilltree-admin', {
/**
 * Executes execute.
 * @returns {*|Promise<*>} Operation result.
 */
                async execute() {
                    throw failure;
                }
            }]])
        },
        options: { getSubcommand: () => 'setup' },
        isAutocomplete: () => false,
        isChatInputCommand: () => true,
        isStringSelectMenu: () => false,
        isButton: () => false,
/**
 * Executes reply.
 * @returns {*|Promise<*>} Operation result.
 */
        async reply() {}
    };
    try {
        await require('../events/interactionCreate.discord-event').execute(interaction);
        const log = logs.find(entry => entry.message.includes('Error executing /skilltree-admin'));
        assert.ok(log);
        assert.equal(log.details.guildId, '123');
        assert.equal(log.details.userId, '789');
        assert.equal(log.details.channelId, '456');
        assert.equal(log.details.subcommand, 'setup');
        assert.equal(log.details.error, failure.message);
        assert.match(log.details.stack, /test command failure/);
    } finally {
        sheetsStateMirror.isConfigured = originalIsConfigured;
        logger.error = originalError;
    }
});

test('guild interactions are serialized so state changes cannot race', async () => {
    const interaction = { guildId: '123', isAutocomplete: () => false };
    let releaseFirst;
    const firstGate = new Promise(resolve => {
        releaseFirst = resolve;
    });
    const calls = [];
    const first = runGuildInteraction(interaction, async () => {
        calls.push('first-start');
        await firstGate;
        calls.push('first-end');
    });
    const second = runGuildInteraction({ ...interaction }, async () => {
        calls.push('second');
    });
    await new Promise(resolve => setImmediate(resolve));
    assert.deepEqual(calls, ['first-start']);
    releaseFirst();
    await Promise.all([first, second]);
    assert.deepEqual(calls, ['first-start', 'first-end', 'second']);
});
