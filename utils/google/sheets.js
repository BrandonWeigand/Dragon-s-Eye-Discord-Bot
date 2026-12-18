/**
 * @file utils/google/sheets.js
 * @summary Google integration utility for OAuth, Maps, Calendar, or Sheets features.
 * @description Maintained source file in the DiscordBot v2 CommonJS application.
 */

const fs = require('node:fs');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const AppPaths = require('../appPaths');
const googleCalendar = require('./calendar');
const RestClient = require('../restManager');
const logger = require('../logger');
const sheetsSchema = require('./sheetsSchema');

const sheetsApiUrl = 'https://sheets.googleapis.com/v4';

/**
 * GoogleSheetsStateMirror application class.
 */
class GoogleSheetsStateMirror {
    constructor({
        env = process.env,
        authProvider = googleCalendar,
        apiClient = new RestClient(),
        spreadsheetConfigPath
    } = {}) {
        this.env = env;
        this.authProvider = authProvider;
        this.apiClient = apiClient;
        this.spreadsheetConfigPath = spreadsheetConfigPath ||
            path.join(new AppPaths(env).getCacheDirectory(), 'googleSheets', 'spreadsheet.json');
        this.guildSpreadsheetConfigPath = path.join(path.dirname(this.spreadsheetConfigPath), 'guild-spreadsheets.json');
        this.persistedSpreadsheetConfig = undefined;
        this.guildSpreadsheetIds = undefined;
        this.pendingSnapshots = new Map();
        this.syncPromise = null;
        this.sheetReadyPromises = new Map();
        this.warnedMissingSpreadsheet = false;
        this.warnedMissingGuildSpreadsheets = new Set();
    }

/**
 * Executes spreadsheetId.
 * @returns {*|Promise<*>} Operation result.
 */
    get spreadsheetId() {
        const configuredId = this.env.GOOGLE_SHEETS_SPREADSHEET_ID?.trim();
        if (configuredId) return configuredId;
        const config = this.readSpreadsheetConfig();
        return config?.spreadsheetId || '';
    }

/**
 * Executes readSpreadsheetConfig.
 * @returns {*|Promise<*>} Operation result.
 */
    readSpreadsheetConfig() {
        if (this.persistedSpreadsheetConfig !== undefined) return this.persistedSpreadsheetConfig;
        try {
            const config = JSON.parse(fs.readFileSync(this.spreadsheetConfigPath, 'utf8'));
            if (typeof config.spreadsheetId !== 'string' || !config.spreadsheetId.trim()) {
                throw new Error('Stored Google Sheets configuration has no spreadsheet ID.');
            }
            this.persistedSpreadsheetConfig = {
                spreadsheetId: config.spreadsheetId.trim(),
                title: typeof config.title === 'string' ? config.title : ''
            };
        } catch (error) {
            if (error.code === 'ENOENT') {
                this.persistedSpreadsheetConfig = null;
            } else {
                throw new Error(`Google Sheets configuration could not be read: ${error.message}`);
            }
        }
        return this.persistedSpreadsheetConfig;
    }

/**
 * Executes readGuildSpreadsheetIds.
 * @returns {*|Promise<*>} Operation result.
 */
    readGuildSpreadsheetIds() {
        if (this.guildSpreadsheetIds !== undefined) return this.guildSpreadsheetIds;
        let config;
        try {
            config = JSON.parse(fs.readFileSync(this.guildSpreadsheetConfigPath, 'utf8'));
            if (!config || typeof config !== 'object' || Array.isArray(config)) {
                throw new Error('Stored guild spreadsheet configuration must be an object.');
            }
        } catch (error) {
            if (error.code === 'ENOENT') {
                config = {};
            } else {
                throw new Error(`Guild Google Sheets configuration could not be read: ${error.message}`);
            }
        }

        const configuredMappings = this.env.GOOGLE_SHEETS_GUILD_SPREADSHEETS_JSON?.trim();
        if (configuredMappings) {
            let envMappings;
            try {
                envMappings = JSON.parse(configuredMappings);
            } catch (error) {
                throw new Error(`GOOGLE_SHEETS_GUILD_SPREADSHEETS_JSON is not valid JSON: ${error.message}`);
            }
            if (!envMappings || typeof envMappings !== 'object' || Array.isArray(envMappings)) {
                throw new Error('GOOGLE_SHEETS_GUILD_SPREADSHEETS_JSON must be a guild-ID-to-spreadsheet-ID object.');
            }
            config = { ...envMappings, ...config };
        }

        for (const [guildId, spreadsheetId] of Object.entries(config)) {
            if (!/^\d{1,24}$/.test(guildId) ||
                typeof spreadsheetId !== 'string' ||
                !/^[A-Za-z0-9_-]+$/.test(spreadsheetId)) {
                throw new Error('Stored guild spreadsheet configuration contains an invalid mapping.');
            }
        }
        this.guildSpreadsheetIds = config;
        return this.guildSpreadsheetIds;
    }

/**
 * Executes getGuildSpreadsheetId.
 * @returns {*|Promise<*>} Operation result.
 */
    getGuildSpreadsheetId(guildId) {
        return this.readGuildSpreadsheetIds()[String(guildId)] || '';
    }

/**
 * Executes getConfiguredGuildIds.
 * @returns {*|Promise<*>} Operation result.
 */
    getConfiguredGuildIds() {
        return Object.keys(this.readGuildSpreadsheetIds());
    }

/**
 * Executes spreadsheetName.
 * @returns {*|Promise<*>} Operation result.
 */
    get spreadsheetName() {
        return this.env.GOOGLE_SHEETS_SPREADSHEET_NAME?.trim() || '';
    }

/**
 * Executes isConfigured.
 * @returns {*|Promise<*>} Operation result.
 */
    isConfigured(guildId = null) {
        if (guildId !== null) return Boolean(this.getGuildSpreadsheetId(guildId));
        return Boolean(
            this.env.GOOGLE_SHEETS_SPREADSHEET_ID?.trim() ||
            this.spreadsheetName ||
            this.spreadsheetId ||
            Object.keys(this.readGuildSpreadsheetIds()).length
        );
    }

    async request(apiPath, options = {}, guildId = null) {
        const accessToken = await this.authProvider.getAccessToken(guildId);
        try {
            return await this.apiClient.request(`${sheetsApiUrl}${apiPath}`, {
                ...options,
                ttlMs: 0,
                headers: {
                    Accept: 'application/json',
                    Authorization: `Bearer ${accessToken}`,
                    ...(options.headers || {})
                }
            });
        } catch (error) {
            if (error.status !== 403) throw error;
            const providerMessage = error.providerMessage || error.message;
            const scopeDenied = /insufficient authentication scopes|insufficient.*scope/i.test(providerMessage);
            const guidance = scopeDenied
                ? 'The connected Google account may be missing the Sheets scope. A server owner can reconnect it with /admin google-auth action:connect.'
                : 'Share this exact spreadsheet with the Google account connected for this Discord server as Editor. Calendar Writer access is separate. Verify the configured spreadsheet ID.';
            const denied = new Error(
                `Google Sheets access was denied (403): ${providerMessage}. ${guidance} ` +
                'Also verify that the Google Sheets API is enabled. Render deployments do not require command-line setup.'
            );
            denied.status = error.status;
            denied.providerMessage = providerMessage;
            throw denied;
        }
    }

/**
 * Executes getTableRange.
 * @returns {*|Promise<*>} Operation result.
 */
    getTableRange(tableName, range) {
        return `'${tableName.replace(/'/g, "''")}'!${range}`;
    }

/**
 * Executes columnName.
 * @returns {*|Promise<*>} Operation result.
 */
    columnName(columnNumber) {
        let value = columnNumber;
        let name = '';
        while (value > 0) {
            const remainder = (value - 1) % 26;
            name = String.fromCharCode(65 + remainder) + name;
            value = Math.floor((value - 1) / 26);
        }
        return name;
    }

/**
 * Executes ensureDatabaseTabs.
 * @returns {*|Promise<*>} Operation result.
 */
    async ensureDatabaseTabs(targetSpreadsheetId = null, guildId = null) {
        if (!targetSpreadsheetId && !this.isConfigured()) return false;
        const readyKey = `${guildId || 'shared'}:${targetSpreadsheetId || 'default'}`;
        if (!this.sheetReadyPromises.has(readyKey)) {
            const ready = this.initializeDatabaseTabs(targetSpreadsheetId, guildId).catch(error => {
                this.sheetReadyPromises.delete(readyKey);
                throw error;
            });
            this.sheetReadyPromises.set(readyKey, ready);
        }
        return this.sheetReadyPromises.get(readyKey);
    }

/**
 * Executes ensureSpreadsheet.
 * @returns {*|Promise<*>} Operation result.
 */
    async ensureSpreadsheet(targetSpreadsheetId = null, guildId = null) {
        if (targetSpreadsheetId) return targetSpreadsheetId;
        if (this.spreadsheetId) return this.spreadsheetId;
        if (!this.spreadsheetName) {
            throw new Error('Set GOOGLE_SHEETS_SPREADSHEET_ID or GOOGLE_SHEETS_SPREADSHEET_NAME.');
        }

        const created = await this.request('/spreadsheets', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                properties: { title: this.spreadsheetName },
                sheets: sheetsSchema.tableNames.map(title => ({ properties: { title } }))
            })
        }, guildId);
        if (!created || typeof created.spreadsheetId !== 'string' || !created.spreadsheetId) {
            throw new Error('Google Sheets did not return an ID for the new spreadsheet.');
        }

        this.persistSpreadsheetConfig({
            spreadsheetId: created.spreadsheetId,
            title: this.spreadsheetName
        });
        logger.info('Google Sheets spreadsheet created', {
            title: this.spreadsheetName,
            spreadsheetId: created.spreadsheetId
        });
        return created.spreadsheetId;
    }

/**
 * Executes persistSpreadsheetConfig.
 * @returns {*|Promise<*>} Operation result.
 */
    persistSpreadsheetConfig(config) {
        const configDirectory = path.dirname(this.spreadsheetConfigPath);
        fs.mkdirSync(configDirectory, { recursive: true });
        const tempPath = `${this.spreadsheetConfigPath}.${process.pid}.${randomUUID()}.tmp`;
        try {
            fs.writeFileSync(tempPath, JSON.stringify(config, null, 2), { encoding: 'utf8', mode: 0o600 });
            fs.renameSync(tempPath, this.spreadsheetConfigPath);
        } finally {
            if (fs.existsSync(tempPath)) fs.rmSync(tempPath, { force: true });
        }
        this.persistedSpreadsheetConfig = config;
    }

/**
 * Executes persistGuildSpreadsheetIds.
 * @returns {*|Promise<*>} Operation result.
 */
    persistGuildSpreadsheetIds(config) {
        const configDirectory = path.dirname(this.guildSpreadsheetConfigPath);
        fs.mkdirSync(configDirectory, { recursive: true });
        const tempPath = `${this.guildSpreadsheetConfigPath}.${process.pid}.${randomUUID()}.tmp`;
        try {
            fs.writeFileSync(tempPath, JSON.stringify(config, null, 2), { encoding: 'utf8', mode: 0o600 });
            fs.renameSync(tempPath, this.guildSpreadsheetConfigPath);
        } finally {
            if (fs.existsSync(tempPath)) fs.rmSync(tempPath, { force: true });
        }
        this.guildSpreadsheetIds = config;
    }

/**
 * Executes setGuildSpreadsheetId.
 * @returns {*|Promise<*>} Operation result.
 */
    async setGuildSpreadsheetId(guildId, spreadsheetId) {
        const normalizedGuildId = String(guildId);
        const normalizedSpreadsheetId = String(spreadsheetId).trim();
        if (!/^\d{1,24}$/.test(normalizedGuildId)) throw new Error('Invalid Discord server ID.');
        if (!/^[A-Za-z0-9_-]+$/.test(normalizedSpreadsheetId)) throw new Error('Invalid Google spreadsheet ID.');
        while (this.syncPromise) await this.syncPromise;

        const mappings = { ...this.readGuildSpreadsheetIds() };
        const conflictingGuildId = Object.entries(mappings).find(([id, configuredId]) =>
            id !== normalizedGuildId && configuredId === normalizedSpreadsheetId
        )?.[0];
        if (conflictingGuildId) {
            throw new Error(`This spreadsheet is already configured for Discord server ${conflictingGuildId}.`);
        }
        const previousId = mappings[normalizedGuildId];
        mappings[normalizedGuildId] = normalizedSpreadsheetId;
        this.persistGuildSpreadsheetIds(mappings);
        this.sheetReadyPromises.delete(normalizedSpreadsheetId);

        let setupResult;
        try {
            setupResult = await this.ensureDatabaseTabs(normalizedSpreadsheetId, normalizedGuildId);
        } catch (error) {
            if (previousId) mappings[normalizedGuildId] = previousId;
            else delete mappings[normalizedGuildId];
            this.persistGuildSpreadsheetIds(mappings);
            this.sheetReadyPromises.delete(normalizedSpreadsheetId);
            throw error;
        }
        return {
            spreadsheetId: normalizedSpreadsheetId,
            archivedTabs: setupResult?.archivedTabs || [],
            mergedTabs: setupResult?.mergedTabs || []
        };
    }

/**
 * Executes parseSpreadsheetUrl.
 * @returns {*|Promise<*>} Operation result.
 */
    parseSpreadsheetUrl(value) {
        let url;
        try {
            url = new URL(String(value).trim());
        } catch {
            throw new Error('Enter a valid Google Sheets share link.');
        }
        if (url.protocol !== 'https:' || url.hostname !== 'docs.google.com' ||
            url.port || url.username || url.password) {
            throw new Error('Enter a Google Sheets share link from https://docs.google.com.');
        }
        const match = url.pathname.match(/^\/spreadsheets\/(?:u\/\d+\/)?d\/([A-Za-z0-9_-]+)(?:\/|$)/);
        if (!match) throw new Error('The link must point to a Google spreadsheet.');
        return match[1];
    }

/**
 * Executes initializeDatabaseTabs.
 * @returns {*|Promise<*>} Operation result.
 */
    async initializeDatabaseTabs(targetSpreadsheetId = null, guildId = null) {
        const rawSpreadsheetId = await this.ensureSpreadsheet(targetSpreadsheetId, guildId);
        const spreadsheetId = encodeURIComponent(rawSpreadsheetId);
        const spreadsheet = await this.request(
            `/spreadsheets/${spreadsheetId}?fields=sheets(properties(sheetId,title))`,
            {},
            guildId
        );
        const existingTabs = new Map((spreadsheet.sheets || [])
            .filter(sheet => sheet.properties?.title)
            .map(sheet => [sheet.properties.title, sheet.properties]));
        const missingTabs = sheetsSchema.tableNames.filter(tableName => !existingTabs.has(tableName));
        if (missingTabs.length) {
            await this.request(`/spreadsheets/${spreadsheetId}:batchUpdate`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    requests: missingTabs.map(title => ({ addSheet: { properties: { title } } }))
                })
            }, guildId);
            for (const title of missingTabs) existingTabs.set(title, {});
        }

        const headers = await this.readTableValues(
            rawSpreadsheetId,
            sheetsSchema.tableNames,
            'A1',
            guildId
        );
        const headerUpdates = [];
        const incompatibleTabs = [];
        for (const tableName of sheetsSchema.tableNames) {
            const header = { values: headers.get(tableName) || [] };
            const expectedHeader = sheetsSchema.getHeaders(tableName);
            if (!header.values?.length || !header.values[0].length) {
                const range = encodeURIComponent(this.getTableRange(
                    tableName,
                    `A1:${this.columnName(expectedHeader.length)}1`
                ));
                headerUpdates.push({ range: decodeURIComponent(range), values: [expectedHeader] });
            } else if (expectedHeader.some((value, index) => header.values[0][index] !== value) ||
                header.values[0].length !== expectedHeader.length) {
                const actualHeader = header.values[0].map(value => String(value ?? ''));
                const properties = existingTabs.get(tableName);
                if (!Number.isInteger(properties?.sheetId)) {
                    throw new Error(`Could not safely archive the incompatible "${tableName}" sheet tab.`);
                }
                incompatibleTabs.push({
                    tableName,
                    sheetId: properties.sheetId,
                    actualHeader,
                    expectedHeader
                });
            }
        }
        const archivedTabs = [];
        const archiveRequests = [];
        for (const conflict of incompatibleTabs) {
            const backupBase = `${conflict.tableName}_backup`;
            let backupTitle = backupBase;
            let suffix = 2;
            while (existingTabs.has(backupTitle)) {
                backupTitle = `${backupBase}_${suffix++}`;
            }
            archivedTabs.push({ tableName: conflict.tableName, backupTitle });
            archiveRequests.push({
                updateSheetProperties: {
                    properties: { sheetId: conflict.sheetId, title: backupTitle },
                    fields: 'title'
                }
            }, {
                addSheet: { properties: { title: conflict.tableName } }
            });
            const range = encodeURIComponent(this.getTableRange(
                conflict.tableName,
                `A1:${this.columnName(conflict.expectedHeader.length)}1`
            ));
            headerUpdates.push({
                range: decodeURIComponent(range),
                values: [conflict.expectedHeader]
            });
            logger.warn('Archived Google Sheets tab with an incompatible table schema', {
                tableName: conflict.tableName,
                backupTitle,
                foundHeaders: conflict.actualHeader,
                expectedHeaders: conflict.expectedHeader
            });
            existingTabs.set(backupTitle, { sheetId: conflict.sheetId, title: backupTitle });
        }
        if (archiveRequests.length) {
            await this.request(`/spreadsheets/${spreadsheetId}:batchUpdate`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ requests: archiveRequests })
            }, guildId);
        }
        if (headerUpdates.length) {
            await this.request(`/spreadsheets/${spreadsheetId}/values:batchUpdate`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ valueInputOption: 'RAW', data: headerUpdates })
            }, guildId);
        }
        const mergedTabs = await this.mergeDuplicateTabs(rawSpreadsheetId, existingTabs, guildId);
        return { archivedTabs, mergedTabs };
    }

/**
 * Executes mergeDuplicateTabs.
 * @returns {*|Promise<*>} Operation result.
 */
    async mergeDuplicateTabs(spreadsheetId, existingTabs, guildId = null) {
        const mergedTabs = [];
        for (const tableName of sheetsSchema.tableNames) {
            const prefix = `${tableName}_backup`;
            const backupTitles = [...existingTabs.keys()].filter(title =>
                title === prefix || new RegExp(`^${prefix}_\\d+$`).test(title)
            );
            if (!backupTitles.length) continue;

            const titles = [tableName, ...backupTitles];
            const tableValues = await this.readTableValues(spreadsheetId, titles, 'A:Z', guildId);
            const expectedHeader = sheetsSchema.getHeaders(tableName);
            const keyFields = sheetsSchema.tableSchemas[tableName].keyFields;
            const mergedRows = new Map();
            let canonicalRowCount = 0;

/**
 * Implements normalizeRow.
 * @returns {*|Promise<*>} Operation result.
 */
            const normalizeRow = (row, header, sourceTitle) => {
                if (!row?.length || row.every(value => value === '')) return null;
                const indexes = new Map(header.map((field, index) => [String(field), index]));
                const requiredFields = ['guild_id', ...keyFields];
                if (requiredFields.some(field => !indexes.has(field))) {
                    throw new Error(
                        `Cannot merge "${sourceTitle}" because it is missing required columns: ` +
                        requiredFields.filter(field => !indexes.has(field)).join(', ')
                    );
                }

                const values = expectedHeader.map(field => {
                    const index = indexes.get(field);
                    return index === undefined ? '' : row[index] ?? '';
                });
                const extraIndex = expectedHeader.indexOf('extra_json');
                const extras = {};
                if (indexes.has('extra_json') && row[indexes.get('extra_json')]) {
                    try {
                        const parsed = JSON.parse(row[indexes.get('extra_json')]);
                        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
                            throw new Error('extra_json must contain a JSON object.');
                        }
                        Object.assign(extras, parsed);
                    } catch (error) {
                        throw new Error(`Cannot merge "${sourceTitle}": invalid extra_json (${error.message}).`);
                    }
                }
                for (const [field, index] of indexes) {
                    if (!expectedHeader.includes(field) && field && row[index] !== '' && row[index] !== undefined) {
                        extras[field] = row[index];
                    }
                }
                if (extraIndex >= 0 && Object.keys(extras).length) {
                    values[extraIndex] = JSON.stringify(extras);
                }

                const keyParts = ['guild_id', ...keyFields].map(field => values[expectedHeader.indexOf(field)]);
                if (keyParts.some(value => value === '' || value === null || value === undefined)) {
                    throw new Error(`Cannot merge "${sourceTitle}" because a row is missing its guild or key value.`);
                }
                return { key: keyParts.map(String).join('\u0000'), values };
            };

/**
 * Implements mergeRows.
 * @returns {*|Promise<*>} Operation result.
 */
            const mergeRows = (rows, header, sourceTitle, preferExisting) => {
                for (const row of rows) {
                    const normalized = normalizeRow(row, header, sourceTitle);
                    if (!normalized) continue;
                    const existing = mergedRows.get(normalized.key);
                    if (!existing) {
                        mergedRows.set(normalized.key, normalized.values);
                        continue;
                    }
                    const preferred = preferExisting ? existing : normalized.values;
                    const fallback = preferExisting ? normalized.values : existing;
                    const combined = preferred.map((value, index) =>
                        value === '' || value === null || value === undefined ? fallback[index] : value
                    );
                    const extraIndex = expectedHeader.indexOf('extra_json');
                    if (extraIndex >= 0 && preferred[extraIndex] && fallback[extraIndex]) {
                        combined[extraIndex] = JSON.stringify({
                            ...JSON.parse(fallback[extraIndex]),
                            ...JSON.parse(preferred[extraIndex])
                        });
                    }
                    mergedRows.set(normalized.key, combined);
                }
            };

            const canonicalValues = tableValues.get(tableName) || [];
            const canonicalHeader = (canonicalValues[0] || []).map(value => String(value ?? ''));
            if (canonicalHeader.length !== expectedHeader.length ||
                expectedHeader.some((field, index) => canonicalHeader[index] !== field)) {
                throw new Error(`Cannot merge duplicate "${tableName}" tabs because its current header is invalid.`);
            }
            canonicalRowCount = canonicalValues.length - 1;
            mergeRows(canonicalValues.slice(1), canonicalHeader, tableName, true);

            for (const backupTitle of backupTitles) {
                const backupValues = tableValues.get(backupTitle) || [];
                const backupHeader = (backupValues[0] || []).map(value => String(value ?? ''));
                if (!backupHeader.length) continue;
                mergeRows(backupValues.slice(1), backupHeader, backupTitle, true);
            }

            const endColumn = this.columnName(expectedHeader.length);
            const rows = [...mergedRows.values()];
            const rowCount = Math.max(canonicalRowCount + 1, rows.length + 1, 1);
            const values = [expectedHeader, ...rows];
            while (values.length < rowCount) values.push(expectedHeader.map(() => ''));
            await this.request(`/spreadsheets/${encodeURIComponent(spreadsheetId)}/values:batchUpdate`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    valueInputOption: 'RAW',
                    data: [{
                        range: this.getTableRange(tableName, `A1:${endColumn}${rowCount}`),
                        values
                    }]
                })
            }, guildId);
            await this.request(`/spreadsheets/${encodeURIComponent(spreadsheetId)}:batchUpdate`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    requests: backupTitles.map(title => ({
                        deleteSheet: { sheetId: existingTabs.get(title).sheetId }
                    }))
                })
            }, guildId);
            for (const backupTitle of backupTitles) {
                existingTabs.delete(backupTitle);
                mergedTabs.push({ tableName, backupTitle });
            }
            logger.info('Merged duplicate Google Sheets backup tabs', {
                tableName,
                backupTitles,
                recordCount: rows.length
            });
        }
        return mergedTabs;
    }

    mirrorSnapshot(stateKey, state, { guildId = null } = {}) {
        const key = String(stateKey);
        if (guildId !== null) return this.queueSnapshot(key, state, String(guildId));

        if (key === 'meetup/guilds.json' && state && typeof state === 'object') {
            return Promise.all(Object.entries(state).map(([id, config]) =>
                this.queueSnapshot(key, { [id]: config }, id)
            ));
        }
        if (key === 'meetup/links.json' && state && typeof state === 'object') {
            const linksByGuild = new Map();
            for (const id of Object.keys(this.readGuildSpreadsheetIds())) {
                linksByGuild.set(id, {});
            }
            for (const [meetupId, reference] of Object.entries(state)) {
                if (!reference?.guildId) continue;
                if (!linksByGuild.has(reference.guildId)) linksByGuild.set(reference.guildId, {});
                linksByGuild.get(reference.guildId)[meetupId] = reference;
            }
            return Promise.all([...linksByGuild].map(([id, links]) =>
                this.queueSnapshot(key, links, id)
            ));
        }

        const guildMatch = key.match(/^(?:admin-commands|WouldYouRather|skillTree)\/(\d+)\.json$/);
        if (guildMatch) return this.queueSnapshot(key, state, guildMatch[1]);
        return this.queueSnapshot(key, state, null);
    }

/**
 * Executes queueSnapshot.
 * @returns {*|Promise<*>} Operation result.
 */
    queueSnapshot(stateKey, state, guildId) {
        if (guildId !== null) {
            if (!this.isConfigured(guildId)) {
                if (!this.warnedMissingGuildSpreadsheets.has(guildId)) {
                    this.warnedMissingGuildSpreadsheets.add(guildId);
                    logger.warn('Google Sheets mirror is not configured for this Discord server', { guildId });
                }
                return Promise.resolve();
            }
        } else if (!this.spreadsheetId && !this.spreadsheetName) {
            return Promise.resolve();
        }

        const queueKey = `${guildId === null ? 'global' : guildId}:${stateKey}`;
        this.pendingSnapshots.set(queueKey, {
            stateKey,
            serializedState: JSON.stringify(state),
            guildId
        });
        return this.scheduleFlush();
    }

/**
 * Executes scheduleFlush.
 * @returns {*|Promise<*>} Operation result.
 */
    scheduleFlush() {
        if (this.syncPromise) return this.syncPromise;
        this.syncPromise = this.flushSnapshots().catch(error => {
            logger.error('Google Sheets state mirror queue failed', { error: error.message });
        }).finally(() => {
            this.syncPromise = null;
            if (this.pendingSnapshots.size) this.scheduleFlush();
        });
        return this.syncPromise;
    }

/**
 * Executes flushSnapshots.
 * @returns {*|Promise<*>} Operation result.
 */
    async flushSnapshots() {
        while (this.pendingSnapshots.size) {
            const [queueKey, snapshot] = this.pendingSnapshots.entries().next().value;
            this.pendingSnapshots.delete(queueKey);
            try {
                await this.writeSnapshot(snapshot.stateKey, snapshot.serializedState, snapshot.guildId);
            } catch (error) {
                logger.error('Google Sheets state mirror update failed', {
                    stateKey: snapshot.stateKey,
                    guildId: snapshot.guildId,
                    error: error.message
                });
            }
        }
    }

/**
 * Executes writeSnapshot.
 * @returns {*|Promise<*>} Operation result.
 */
    async writeSnapshot(stateKey, serializedState, guildId = null) {
        if (guildId === null) throw new Error(`Snapshot "${stateKey}" is missing a guild ID.`);
        const targetId = this.getGuildSpreadsheetId(guildId);
        if (!targetId) throw new Error(`No Google spreadsheet is configured for guild ${guildId}.`);
        let state;
        try {
            state = JSON.parse(serializedState);
        } catch (error) {
            throw new Error(`Snapshot "${stateKey}" is not valid JSON: ${error.message}`);
        }
        const tables = sheetsSchema.snapshotTables(stateKey, state, guildId);
        const isCalendarEvent = stateKey.startsWith('meetup/calendar-events/');
        try {
            await this.writeDatabaseTables(targetId, tables, {
                upsert: isCalendarEvent,
                guildId: String(guildId)
            });
        } catch (error) {
            error.code = error.code || 'GOOGLE_SHEETS_WRITE_FAILED';
            throw error;
        }
    }

/**
 * Executes readTableValues.
 * @returns {*|Promise<*>} Operation result.
 */
    async readTableValues(spreadsheetId, tableNames, range, guildId = null) {
        const query = new URLSearchParams({ valueRenderOption: 'UNFORMATTED_VALUE' });
        for (const tableName of tableNames) {
            query.append('ranges', this.getTableRange(tableName, range));
        }
        const response = await this.request(
            `/spreadsheets/${encodeURIComponent(spreadsheetId)}/values:batchGet?${query.toString()}`,
            {},
            guildId
        );
        return new Map(tableNames.map((tableName, index) => [
            tableName,
            response.valueRanges?.[index]?.values || []
        ]));
    }

/**
 * Executes readTableRows.
 * @returns {*|Promise<*>} Operation result.
 */
    async readTableRows(spreadsheetId, tableNames, guildId = null) {
        const values = await this.readTableValues(spreadsheetId, tableNames, 'A:Z', guildId);
        return new Map(tableNames.map(tableName => {
            const rows = values.get(tableName);
            const expectedHeader = sheetsSchema.getHeaders(tableName);
            if (!rows.length || expectedHeader.some((value, index) => rows[0][index] !== value) ||
                rows[0].length !== expectedHeader.length) {
                throw new Error(`The "${tableName}" sheet tab has unexpected headers.`);
            }
            return [tableName, rows.slice(1)];
        }));
    }

    async writeDatabaseTables(spreadsheetId, tables, { upsert = false, guildId } = {}) {
        await this.ensureDatabaseTabs(spreadsheetId, guildId);
        const existingRowsByTable = await this.readTableRows(spreadsheetId, [...tables.keys()], guildId);
        const data = await Promise.all([...tables].map(async ([tableName, records]) => {
            const headers = sheetsSchema.getHeaders(tableName);
            const existingRows = existingRowsByTable.get(tableName);
            const preservedRows = existingRows.filter(row => row?.[0] && row[0] !== guildId);
            let rows = [...preservedRows, ...records];
            if (upsert) {
                const keyIndexes = tableName === 'meetup_calendar_events' ? [1, 2] : [0];
                const existing = new Map(existingRows
                    .filter(row => row?.[0] === guildId)
                    .map(row => [keyIndexes.map(index => row[index]).join(':'), row]));
                for (const row of records) existing.set(keyIndexes.map(index => row[index]).join(':'), row);
                rows = [...preservedRows, ...existing.values()];
            }
            const requiredRowCount = Math.max(existingRows.length + 1, rows.length + 1);
            const values = [headers, ...rows];
            while (values.length < requiredRowCount) values.push(headers.map(() => ''));
            const endColumn = this.columnName(headers.length);
            return {
                range: this.getTableRange(tableName, `A1:${endColumn}${requiredRowCount}`),
                values
            };
        }));
        if (!data.length) return;
        await this.request(`/spreadsheets/${encodeURIComponent(spreadsheetId)}/values:batchUpdate`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ valueInputOption: 'RAW', data })
        }, guildId);
    }

/**
 * Executes collectExistingSnapshots.
 * @returns {*|Promise<*>} Operation result.
 */
    collectExistingSnapshots() {
        const cacheDirectory = new AppPaths(this.env).getCacheDirectory();
        const snapshots = [];
        for (const [directoryName, stateKeyPrefix] of [
            ['admin-commands', 'admin-commands'],
            ['wouldYouRather', 'WouldYouRather'],
            ['skillTree', 'skillTree']
        ]) {
            const directory = path.join(cacheDirectory, directoryName);
            if (!fs.existsSync(directory)) continue;
            for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
                if (!entry.isFile() || !/^\d{1,32}\.json$/.test(entry.name)) continue;
                const filePath = path.join(directory, entry.name);
                snapshots.push([
                    `${stateKeyPrefix}/${entry.name}`,
                    JSON.parse(fs.readFileSync(filePath, 'utf8'))
                ]);
            }
        }

        const meetupDirectory = path.join(cacheDirectory, 'meetup');
        for (const fileName of ['guilds.json', 'links.json']) {
            const filePath = path.join(meetupDirectory, fileName);
            if (fs.existsSync(filePath)) {
                snapshots.push([
                    `meetup/${fileName}`,
                    JSON.parse(fs.readFileSync(filePath, 'utf8'))
                ]);
            }
        }
        return snapshots;
    }

/**
 * Executes mirrorGuildState.
 * @returns {*|Promise<*>} Operation result.
 */
    async mirrorGuildState(guildId) {
        const normalizedGuildId = String(guildId);
        if (!this.isConfigured(normalizedGuildId)) return;
        const snapshots = this.getGuildSnapshots(normalizedGuildId);
        for (const [stateKey, state] of snapshots) {
            await this.writeSnapshot(stateKey, JSON.stringify(state), normalizedGuildId);
        }
    }

/**
 * Executes runExclusiveSync.
 * @returns {*|Promise<*>} Operation result.
 */
    async runExclusiveSync(operation) {
        while (this.syncPromise) await this.syncPromise;
        let release;
        const gate = new Promise(resolve => {
            release = resolve;
        });
        this.syncPromise = gate;
        try {
            return await operation();
        } finally {
            if (this.syncPromise === gate) this.syncPromise = null;
            release();
            if (this.pendingSnapshots.size) this.scheduleFlush();
        }
    }

/**
 * Executes pushGuildState.
 * @returns {*|Promise<*>} Operation result.
 */
    async pushGuildState(guildId) {
        const normalizedGuildId = String(guildId);
        if (!this.isConfigured(normalizedGuildId)) {
            throw new Error(`No Google spreadsheet is configured for guild ${normalizedGuildId}.`);
        }
        return this.runExclusiveSync(async () => {
            const snapshots = this.getGuildSnapshots(normalizedGuildId);
            for (const [stateKey, state] of snapshots) {
                try {
                    await this.writeSnapshot(stateKey, JSON.stringify(state), normalizedGuildId);
                } catch (error) {
                    throw new Error(`Could not push "${stateKey}" to Google Sheets: ${error.message}`);
                }
            }
            return { snapshotCount: snapshots.length };
        });
    }

/**
 * Executes readGuildSnapshots.
 * @returns {*|Promise<*>} Operation result.
 */
    async readGuildSnapshots(guildId) {
        const normalizedGuildId = String(guildId);
        const spreadsheetId = this.getGuildSpreadsheetId(normalizedGuildId);
        if (!spreadsheetId) {
            throw new Error(`No Google spreadsheet is configured for guild ${normalizedGuildId}.`);
        }
        await this.ensureDatabaseTabs(spreadsheetId, normalizedGuildId);
        const tableRows = await this.readTableRows(spreadsheetId, sheetsSchema.tableNames, normalizedGuildId);
        return sheetsSchema.restoreGuildSnapshots(normalizedGuildId, tableRows);
    }

    async hasGuildData(guildId) {
        const normalizedGuildId = String(guildId);
        const spreadsheetId = this.getGuildSpreadsheetId(normalizedGuildId);
        if (!spreadsheetId) {
            throw new Error(`No Google spreadsheet is configured for guild ${normalizedGuildId}.`);
        }
        await this.ensureDatabaseTabs(spreadsheetId, normalizedGuildId);
        const tableRows = await this.readTableRows(
            spreadsheetId,
            sheetsSchema.tableNames,
            normalizedGuildId
        );
        return [...tableRows.values()].some(rows =>
            rows.some(row => String(row?.[0] ?? '') === normalizedGuildId)
        );
    }

/**
 * Executes validateGuildSnapshot.
 * @returns {*|Promise<*>} Operation result.
 */
    validateGuildSnapshot(stateKey, state, guildId) {
        if (!state || typeof state !== 'object' || Array.isArray(state)) {
            throw new Error(`Google Sheets snapshot "${stateKey}" must contain a JSON object.`);
        }
        if (stateKey.startsWith('admin-commands/')) {
            if (state.guildId !== guildId || !state.config || typeof state.config !== 'object' ||
                Array.isArray(state.config) || !Array.isArray(state.access) ||
                !Array.isArray(state.announcements) || !Array.isArray(state.drafts) ||
                !Array.isArray(state.auditLogs)) {
                throw new Error(`Google Sheets snapshot "${stateKey}" has an invalid admin state structure.`);
            }
        } else if (stateKey.startsWith('WouldYouRather/')) {
            if (state.guild_id !== guildId || !state.config || typeof state.config !== 'object' ||
                Array.isArray(state.config) || !Array.isArray(state.scenarios) ||
                !Array.isArray(state.polls) || !state.access || typeof state.access !== 'object' ||
                Array.isArray(state.access)) {
                throw new Error(`Google Sheets snapshot "${stateKey}" has an invalid Would You Rather state structure.`);
            }
        } else if (stateKey.startsWith('skillTree/')) {
            if (state.guild_id !== guildId || !state.config || typeof state.config !== 'object' ||
                Array.isArray(state.config) || !Array.isArray(state.achievements) ||
                !Array.isArray(state.user_achievements) || !Array.isArray(state.approved_users)) {
                throw new Error(`Google Sheets snapshot "${stateKey}" has an invalid Skill Tree state structure.`);
            }
        } else if (stateKey === 'meetup/guilds.json') {
            if (!state[guildId] || state[guildId].guild_id !== guildId ||
                !Array.isArray(state[guildId].approved_users)) {
                throw new Error('Google Sheets Meetup configuration does not contain valid data for this server.');
            }
            return { [guildId]: state[guildId] };
        } else if (stateKey === 'meetup/links.json') {
            for (const [meetupId, reference] of Object.entries(state)) {
                if (reference?.guildId !== guildId || typeof reference.eventId !== 'string' ||
                    typeof reference.calendarId !== 'string') {
                    throw new Error(`Google Sheets Meetup link "${meetupId}" is not valid for this server.`);
                }
            }
            return state;
        }
        return state;
    }

/**
 * Executes readLocalJson.
 * @returns {*|Promise<*>} Operation result.
 */
    readLocalJson(filePath, fallback) {
        try {
            return JSON.parse(fs.readFileSync(filePath, 'utf8'));
        } catch (error) {
            if (error.code === 'ENOENT') return fallback;
            throw new Error(`Could not read local state at "${filePath}": ${error.message}`);
        }
    }

/**
 * Executes writeLocalJson.
 * @returns {*|Promise<*>} Operation result.
 */
    writeLocalJson(filePath, state) {
        fs.mkdirSync(path.dirname(filePath), { recursive: true });
        const tempPath = `${filePath}.${process.pid}.${randomUUID()}.tmp`;
        try {
            fs.writeFileSync(tempPath, JSON.stringify(state, null, 2), { encoding: 'utf8', mode: 0o600 });
            fs.renameSync(tempPath, filePath);
        } finally {
            if (fs.existsSync(tempPath)) fs.rmSync(tempPath, { force: true });
        }
    }

/**
 * Executes prepareGuildImport.
 * @returns {*|Promise<*>} Operation result.
 */
    prepareGuildImport(guildId, snapshots) {
        const cacheDirectory = new AppPaths(this.env).getCacheDirectory();
        const files = new Map();
        const snapshotKeys = new Set(snapshots.map(([stateKey]) => stateKey));
        const directories = {
            'admin-commands': 'admin-commands',
            WouldYouRather: 'wouldYouRather',
            skillTree: 'skillTree'
        };
        for (const [stateKey, state] of snapshots) {
            const validated = this.validateGuildSnapshot(stateKey, state, guildId);
            const guildStateMatch = stateKey.match(/^(admin-commands|WouldYouRather|skillTree)\/\d+\.json$/);
            if (guildStateMatch) {
                if (guildStateMatch[1] === 'admin-commands') {
                    validated.config.googleSheetId = this.getGuildSpreadsheetId(guildId);
                }
                files.set(
                    path.join(cacheDirectory, directories[guildStateMatch[1]], `${guildId}.json`),
                    validated
                );
            } else if (stateKey === 'meetup/guilds.json') {
                const filePath = path.join(cacheDirectory, 'meetup', 'guilds.json');
                const currentGuilds = this.readLocalJson(filePath, {});
                if (!currentGuilds || typeof currentGuilds !== 'object' || Array.isArray(currentGuilds)) {
                    throw new Error('Local Meetup guild configuration must be a JSON object.');
                }
                files.set(filePath, {
                    ...currentGuilds,
                    ...validated
                });
            } else if (stateKey === 'meetup/links.json') {
                const filePath = path.join(cacheDirectory, 'meetup', 'links.json');
                const currentLinks = this.readLocalJson(filePath, {});
                if (!currentLinks || typeof currentLinks !== 'object' || Array.isArray(currentLinks)) {
                    throw new Error('Local Meetup links must be a JSON object.');
                }
                const mergedLinks = Object.fromEntries(Object.entries(currentLinks).filter(([, reference]) =>
                    String(reference?.guildId || '') !== guildId
                ));
                files.set(filePath, { ...mergedLinks, ...validated });
            }
        }
        for (const [prefix, directory] of Object.entries(directories)) {
            const stateKey = `${prefix}/${guildId}.json`;
            if (!snapshotKeys.has(stateKey)) {
                files.set(path.join(cacheDirectory, directory, `${guildId}.json`), null);
            }
        }
        if (!snapshotKeys.has('meetup/guilds.json')) {
            const filePath = path.join(cacheDirectory, 'meetup', 'guilds.json');
            const currentGuilds = this.readLocalJson(filePath, {});
            const { [guildId]: _removed, ...otherGuilds } = currentGuilds;
            files.set(filePath, otherGuilds);
        }
        if (!snapshotKeys.has('meetup/links.json')) {
            const filePath = path.join(cacheDirectory, 'meetup', 'links.json');
            const currentLinks = this.readLocalJson(filePath, {});
            files.set(filePath, Object.fromEntries(Object.entries(currentLinks).filter(([, reference]) =>
                String(reference?.guildId || '') !== guildId
            )));
        }
        return files;
    }

/**
 * Executes pullGuildState.
 * @returns {*|Promise<*>} Operation result.
 */
    async pullGuildState(guildId) {
        const normalizedGuildId = String(guildId);
        if (!this.isConfigured(normalizedGuildId)) {
            throw new Error(`No Google spreadsheet is configured for guild ${normalizedGuildId}.`);
        }
        return this.runExclusiveSync(async () => {
            const { snapshots, ignoredRowCount } = await this.readGuildSnapshots(normalizedGuildId);
            const files = this.prepareGuildImport(normalizedGuildId, snapshots);
            for (const [filePath, state] of files) {
                if (state === null) {
                    if (fs.existsSync(filePath)) fs.rmSync(filePath, { force: true });
                } else {
                    this.writeLocalJson(filePath, state);
                }
            }

            for (const key of this.pendingSnapshots.keys()) {
                if (key.startsWith(`${normalizedGuildId}:`)) this.pendingSnapshots.delete(key);
            }
            return {
                snapshotCount: snapshots.length,
                fileCount: files.size,
                ignoredRowCount
            };
        });
    }

/**
 * Executes readLocalStateFile.
 * @returns {*|Promise<*>} Operation result.
 */
    readLocalStateFile(filePath) {
        try {
            return JSON.parse(fs.readFileSync(filePath, 'utf8'));
        } catch (error) {
            if (error.code === 'ENOENT') return null;
            throw new Error(`Could not read local state at "${filePath}": ${error.message}`);
        }
    }

/**
 * Executes getGuildSnapshots.
 * @returns {*|Promise<*>} Operation result.
 */
    getGuildSnapshots(guildId) {
        const normalizedGuildId = String(guildId);
        const cacheDirectory = new AppPaths(this.env).getCacheDirectory();
        const snapshots = [];
        for (const [directoryName, stateKeyPrefix] of [
            ['admin-commands', 'admin-commands'],
            ['wouldYouRather', 'WouldYouRather'],
            ['skillTree', 'skillTree']
        ]) {
            const filePath = path.join(cacheDirectory, directoryName, `${normalizedGuildId}.json`);
            const state = this.readLocalStateFile(filePath);
            if (state) snapshots.push([`${stateKeyPrefix}/${normalizedGuildId}.json`, state]);
        }

        const meetupDirectory = path.join(cacheDirectory, 'meetup');
        const guildsPath = path.join(meetupDirectory, 'guilds.json');
        const guildConfig = this.readLocalStateFile(guildsPath);
        if (guildConfig?.[normalizedGuildId]) {
            snapshots.push(['meetup/guilds.json', { [normalizedGuildId]: guildConfig[normalizedGuildId] }]);
        }

        const linksPath = path.join(meetupDirectory, 'links.json');
        const links = this.readLocalStateFile(linksPath);
        if (links) {
            const guildLinks = Object.fromEntries(Object.entries(links).filter(([, reference]) =>
                String(reference?.guildId || '') === normalizedGuildId
            ));
            if (guildConfig?.[normalizedGuildId] || Object.keys(guildLinks).length) {
                snapshots.push(['meetup/links.json', guildLinks]);
            }
        }
        return snapshots;
    }

/**
 * Executes mirrorExistingState.
 * @returns {*|Promise<*>} Operation result.
 */
    async mirrorExistingState() {
        if (!this.isConfigured()) {
            if (!this.warnedMissingSpreadsheet) {
                this.warnedMissingSpreadsheet = true;
                logger.warn(
                    'Google Sheets state mirror is disabled; configure a sheet with /admin setup or set ' +
                    'GOOGLE_SHEETS_SPREADSHEET_ID for global state.'
                );
            }
            return;
        }

        const snapshots = this.collectExistingSnapshots();
        await Promise.all(snapshots.map(([key, state]) => this.mirrorSnapshot(key, state)));
        logger.info('Existing local project state queued for Google Sheets mirroring', {
            records: snapshots.length
        });
    }

/**
 * Executes hydrateConfiguredGuilds.
 * @returns {*|Promise<*>} Operation result.
 */
    async hydrateConfiguredGuilds() {
        const failures = [];
        const guildIds = this.getConfiguredGuildIds();
        for (let index = 0; index < guildIds.length; index++) {
            const guildId = guildIds[index];
            try {
                await this.pullGuildState(guildId);
            } catch (error) {
                failures.push({ guildId, error });
                logger.error('Google Sheets startup hydration failed', {
                    guildId,
                    error: error.message
                });
                if (error.status === 429) {
                    for (const remainingGuildId of guildIds.slice(index + 1)) {
                        failures.push({ guildId: remainingGuildId, error });
                    }
                    if (index + 1 < guildIds.length) {
                        logger.warn('Skipping remaining startup hydration after Google Sheets quota was exceeded', {
                            guildIds: guildIds.slice(index + 1)
                        });
                    }
                    break;
                }
            }
        }
        return failures;
    }
}

const sheetsStateMirror = new GoogleSheetsStateMirror();
module.exports = sheetsStateMirror;
module.exports.GoogleSheetsStateMirror = GoogleSheetsStateMirror;
