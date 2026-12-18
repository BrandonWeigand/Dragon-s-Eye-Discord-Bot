/**
 * @file utils/google/sheetsSchema.js
 * @summary Google integration utility for OAuth, Maps, Calendar, or Sheets features.
 * @description Maintained source file in the DiscordBot v2 CommonJS application.
 */

const tableSchemas = {
    admin_config: {
        keyFields: ['guild_id'],
        fields: ['version', 'defaultChannelId', 'embedColor', 'googleSheetId', 'updatedAt']
    },
    admin_access: {
        keyFields: ['userId'],
        fields: ['userId', 'level', 'addedBy', 'notes', 'createdAt', 'updatedAt']
    },
    admin_announcements: {
        keyFields: ['announcementId'],
        fields: ['announcementId', 'channelId', 'messageId', 'title', 'body', 'pingRoleId', 'authorId', 'createdAt']
    },
    admin_drafts: {
        keyFields: ['draftId'],
        fields: ['draftId', 'guildId', 'authorId', 'channelId', 'title', 'body', 'pingRoleId', 'createdAt', 'expiresAt', 'status']
    },
    admin_audit_logs: {
        keyFields: ['logId'],
        fields: ['logId', 'actorId', 'actionType', 'targetEntity', 'payload', 'createdAt'],
        jsonFields: ['payload']
    },
    wyr_config: {
        keyFields: ['guild_id'],
        fields: ['schema_version', 'default_channel_id', 'k_factor', 'matchmaking_pool_size']
    },
    wyr_scenarios: {
        keyFields: ['scenario_id'],
        fields: [
            'scenario_id', 'prompt_text', 'elo_rating', 'matches_played', 'wins', 'losses', 'status',
            'created_by', 'created_at', 'removed_at', 'removed_by'
        ]
    },
    wyr_polls: {
        keyFields: ['poll_id'],
        fields: [
            'poll_id', 'channel_id', 'message_id', 'scenario_a_id', 'scenario_b_id', 'min_votes',
            'duration_minutes', 'expires_at', 'status', 'votes_a', 'votes_b', 'elo_delta',
            'created_by', 'created_at', 'closed_at', 'results_message_synced', 'winner', 'rating_changes'
        ],
        jsonFields: ['rating_changes']
    },
    wyr_votes: {
        keyFields: ['poll_id', 'user_id'],
        fields: ['poll_id', 'user_id', 'choice', 'voted_at']
    },
    wyr_access: {
        keyFields: ['user_id'],
        fields: ['user_id', 'level', 'added_by', 'notes', 'created_at']
    },
    wyr_audit_logs: {
        keyFields: ['log_id'],
        fields: ['log_id', 'actor_discord_id', 'action_type', 'target_entity', 'payload', 'created_at'],
        jsonFields: ['payload']
    },
    skill_config: {
        keyFields: ['guild_id'],
        fields: ['version', 'mod_role_id', 'mod_channel_id', 'updated_at']
    },
    skill_achievements: {
        keyFields: ['achievement_id'],
        fields: ['achievement_id', 'title', 'description', 'goal_exp', 'category', 'icon_url', 'role_id']
    },
    skill_dependencies: {
        keyFields: ['edge_key'],
        fields: ['edge_key', 'achievement_id', 'prerequisite_id']
    },
    skill_user_achievements: {
        keyFields: ['progress_key'],
        fields: ['progress_key', 'discord_user_id', 'achievement_id', 'current_exp', 'status', 'unlocked_at']
    },
    skill_exp_recommendations: {
        keyFields: ['rec_id'],
        fields: [
            'rec_id', 'target_discord_id', 'achievement_id', 'recommended_exp', 'recommended_by',
            'status', 'reviewed_by', 'reason', 'created_at'
        ]
    },
    skill_action_logs: {
        keyFields: ['log_id'],
        fields: [
            'log_id', 'actor_discord_id', 'action_type', 'target_entity', 'payload_json', 'created_at'
        ]
    },
    skill_approved_users: {
        keyFields: ['discord_user_id'],
        fields: ['discord_user_id', 'access_level', 'added_by', 'notes', 'created_at']
    },
    meetup_config: {
        keyFields: ['guild_id'],
        fields: ['default_calendar_id', 'default_channel_id', 'weather_units', 'updated_at']
    },
    meetup_approved_users: {
        keyFields: ['discord_user_id'],
        fields: ['discord_user_id', 'access_level', 'notes', 'added_by', 'created_at']
    },
    meetup_event_links: {
        keyFields: ['meetup_id'],
        fields: ['meetup_id', 'event_id', 'calendar_id']
    },
    meetup_calendar_events: {
        keyFields: ['calendar_id', 'event_id'],
        fields: ['calendar_id', 'event_id', 'private_properties'],
        jsonFields: ['private_properties']
    }
};

const tableNames = Object.keys(tableSchemas);
const numericFields = new Set([
    'version', 'schema_version', 'k_factor', 'matchmaking_pool_size', 'elo_rating',
    'matches_played', 'wins', 'losses', 'min_votes', 'duration_minutes', 'votes_a',
    'votes_b', 'elo_delta', 'goal_exp', 'current_exp', 'recommended_exp', 'expiresAt'
]);
const booleanFields = new Set(['results_message_synced']);
const nullableFields = new Set([
    'defaultChannelId', 'googleSheetId', 'updatedAt', 'pingRoleId', 'messageId',
    'message_id', 'removed_at', 'removed_by', 'closed_at', 'winner', 'rating_changes',
    'mod_role_id', 'mod_channel_id', 'updated_at', 'role_id', 'unlocked_at', 'reviewed_by'
]);

/**
 * Implements getHeaders.
 * @returns {*} Operation result.
 */
function getHeaders(tableName) {
    const schema = tableSchemas[tableName];
    if (!schema) throw new Error(`Unknown Google Sheets table "${tableName}".`);
    return ['guild_id', ...schema.fields, 'extra_json'];
}

/**
 * Implements encodeRecord.
 * @returns {*} Operation result.
 */
function encodeRecord(tableName, guildId, record) {
    const schema = tableSchemas[tableName];
    if (!schema) throw new Error(`Unknown Google Sheets table "${tableName}".`);
    const knownFields = new Set(['guild_id', ...schema.fields]);
    const extra = Object.fromEntries(Object.entries(record).filter(([key]) => !knownFields.has(key)));
    const values = [String(guildId)];
    for (const field of schema.fields) {
        const value = record[field];
        values.push(value === null || value === undefined
            ? ''
            : schema.jsonFields?.includes(field)
                ? JSON.stringify(value)
                : value);
    }
    values.push(Object.keys(extra).length ? JSON.stringify(extra) : '');
    return values;
}

/**
 * Implements decodeRecord.
 * @returns {*} Operation result.
 */
function decodeRecord(tableName, row) {
    const schema = tableSchemas[tableName];
    if (!schema) throw new Error(`Unknown Google Sheets table "${tableName}".`);
    const headers = getHeaders(tableName);
    const record = {};
    for (const field of schema.fields) {
        const index = headers.indexOf(field);
        const value = row[index];
        if (value === undefined || value === '') {
            record[field] = schema.jsonFields?.includes(field) || nullableFields.has(field) ||
                numericFields.has(field) || booleanFields.has(field)
                ? null
                : '';
        } else if (schema.jsonFields?.includes(field)) {
            try {
                record[field] = JSON.parse(value);
            } catch (error) {
                throw new Error(`Google Sheets table "${tableName}" has invalid JSON in "${field}": ${error.message}`);
            }
        } else if (numericFields.has(field)) {
            const number = Number(value);
            if (!Number.isFinite(number)) {
                throw new Error(`Google Sheets table "${tableName}" has invalid number in "${field}".`);
            }
            record[field] = number;
        } else if (booleanFields.has(field)) {
            if (value !== true && value !== false && value !== 'TRUE' && value !== 'FALSE') {
                throw new Error(`Google Sheets table "${tableName}" has invalid boolean in "${field}".`);
            }
            record[field] = value === true || value === 'TRUE';
        } else {
            record[field] = value;
        }
    }
    const extraValue = row[headers.indexOf('extra_json')];
    if (extraValue) {
        let extra;
        try {
            extra = JSON.parse(extraValue);
        } catch (error) {
            throw new Error(`Google Sheets table "${tableName}" has invalid extra_json: ${error.message}`);
        }
        if (!extra || typeof extra !== 'object' || Array.isArray(extra)) {
            throw new Error(`Google Sheets table "${tableName}" has invalid extra_json.`);
        }
        Object.assign(record, extra);
    }
    if (tableName === 'meetup_event_links') record.guild_id = row[0];
    return record;
}

/**
 * Implements makeProjectRows.
 * @returns {*} Operation result.
 */
function makeProjectRows(tableName, guildId, records) {
    const rows = records.map(record => encodeRecord(tableName, guildId, record));
    assertUniqueRows(tableName, rows);
    return rows;
}

/**
 * Implements assertUniqueRows.
 * @returns {*} Operation result.
 */
function assertUniqueRows(tableName, rows) {
    const schema = tableSchemas[tableName];
    const headers = getHeaders(tableName);
    const keyIndexes = schema.keyFields.map(field => headers.indexOf(field));
    const seen = new Set();
    for (const row of rows) {
        const keyParts = keyIndexes.map(index => String(row[index] ?? ''));
        if (keyParts.some(part => !part)) {
            throw new Error(`Google Sheets table "${tableName}" has a row without its required key.`);
        }
        const key = keyParts.join('\u0000');
        if (seen.has(key)) throw new Error(`Google Sheets table "${tableName}" contains a duplicate key.`);
        seen.add(key);
    }
}

/**
 * Implements snapshotTables.
 * @returns {*} Operation result.
 */
function snapshotTables(stateKey, state, guildId) {
    const guild = String(guildId);
    const tables = new Map();
/**
 * Implements set.
 * @returns {*|Promise<*>} Operation result.
 */
    const set = (tableName, records) => tables.set(tableName, makeProjectRows(tableName, guild, records));
    const guildStateMatch = stateKey.match(/^(admin-commands|WouldYouRather|skillTree)\/(\d+)\.json$/);

    if (guildStateMatch && guildStateMatch[2] !== guild) {
        throw new Error(`Snapshot "${stateKey}" does not belong to guild ${guild}.`);
    }
    if (!guildStateMatch) {
        if (stateKey === 'meetup/guilds.json') {
            const config = state?.[guild];
            if (!config) return tables;
            const { approved_users: approvedUsers = [], guild_id: _guildId, ...fields } = config;
            set('meetup_config', [fields]);
            set('meetup_approved_users', approvedUsers);
            return tables;
        }
        if (stateKey === 'meetup/links.json') {
            set('meetup_event_links', Object.entries(state || {}).map(([meetupId, link]) => ({
                meetup_id: meetupId,
                ...link
            })).filter(link => String(link.guild_id || link.guildId || '') === guild)
                .map(link => ({
                    meetup_id: link.meetup_id,
                    event_id: link.eventId ?? link.event_id,
                    calendar_id: link.calendarId ?? link.calendar_id,
                    guild_id: guild
                })));
            return tables;
        }
        const eventMatch = stateKey.match(/^meetup\/calendar-events\/([^/]+)\/([^/]+)$/);
        if (eventMatch) {
            set('meetup_calendar_events', [{
                calendar_id: state?.calendar_id || eventMatch[1],
                event_id: state?.event_id || eventMatch[2],
                private_properties: state?.private_properties || {}
            }]);
            return tables;
        }
        throw new Error(`Google Sheets does not support snapshot "${stateKey}".`);
    }

    if (guildStateMatch[1] === 'admin-commands') {
        set('admin_config', [{ version: state.version, ...state.config }]);
        set('admin_access', state.access || []);
        set('admin_announcements', state.announcements || []);
        set('admin_drafts', state.drafts || []);
        set('admin_audit_logs', state.auditLogs || []);
    } else if (guildStateMatch[1] === 'WouldYouRather') {
        set('wyr_config', [{ schema_version: state.schema_version, ...state.config }]);
        set('wyr_scenarios', state.scenarios || []);
        const polls = state.polls || [];
        set('wyr_polls', polls.map(({ votes = {}, ...poll }) => poll));
        set('wyr_votes', polls.flatMap(poll => Object.entries(poll.votes || {}).map(([userId, vote]) => ({
            poll_id: poll.poll_id,
            user_id: userId,
            ...vote
        }))));
        set('wyr_access', Object.entries(state.access || {}).map(([userId, access]) => ({
            user_id: userId,
            ...access
        })));
        set('wyr_audit_logs', state.audit_logs || []);
    } else {
        set('skill_config', [{ version: state.version, ...state.config }]);
        set('skill_achievements', state.achievements || []);
        set('skill_dependencies', state.achievement_dependencies || []);
        set('skill_user_achievements', state.user_achievements || []);
        set('skill_exp_recommendations', state.exp_recommendations || []);
        set('skill_action_logs', state.system_action_logs || []);
        set('skill_approved_users', state.approved_users || []);
    }
    return tables;
}

/**
 * Implements readTableRecords.
 * @returns {*} Operation result.
 */
function readTableRecords(tableName, rows, guildId) {
    const records = [];
    const matchingRows = [];
    let ignoredRowCount = 0;
    for (const row of rows || []) {
        if (!row?.length || row.every(value => value === '')) continue;
        if (String(row[0]) !== String(guildId)) {
            ignoredRowCount++;
            continue;
        }
        matchingRows.push(row);
        records.push(decodeRecord(tableName, row));
    }
    assertUniqueRows(tableName, matchingRows);
    return { records, ignoredRowCount };
}

/**
 * Implements restoreGuildSnapshots.
 * @returns {*} Operation result.
 */
function restoreGuildSnapshots(guildId, tableRows) {
    const tables = {};
    let ignoredRowCount = 0;
    for (const tableName of tableNames) {
        const { records, ignoredRowCount: ignored } = readTableRecords(
            tableName,
            tableRows.get(tableName) || [],
            guildId
        );
        tables[tableName] = records;
        ignoredRowCount += ignored;
    }

    const snapshots = [];
    const adminConfig = tables.admin_config[0];
    if (adminConfig) {
        const { version, ...config } = adminConfig;
        snapshots.push([`admin-commands/${guildId}.json`, {
            version: version === null ? 1 : Number(version),
            guildId: String(guildId),
            config,
            access: tables.admin_access,
            announcements: tables.admin_announcements,
            drafts: tables.admin_drafts,
            auditLogs: tables.admin_audit_logs
        }]);
    }

    const wyrConfig = tables.wyr_config[0];
    if (wyrConfig) {
        const { schema_version: schemaVersion, ...config } = wyrConfig;
        const polls = tables.wyr_polls.map(poll => {
            const votes = Object.fromEntries(tables.wyr_votes
                .filter(vote => vote.poll_id === poll.poll_id)
                .map(({ user_id: userId, poll_id: _pollId, ...vote }) => [userId, vote]));
            return { ...poll, votes };
        });
        const access = Object.fromEntries(tables.wyr_access.map(({ user_id: userId, ...entry }) => [userId, entry]));
        snapshots.push([`WouldYouRather/${guildId}.json`, {
            schema_version: schemaVersion === null ? 1 : Number(schemaVersion),
            guild_id: String(guildId),
            config,
            scenarios: tables.wyr_scenarios,
            polls,
            access,
            audit_logs: tables.wyr_audit_logs
        }]);
    }

    const skillConfig = tables.skill_config[0];
    if (skillConfig) {
        const { version, ...config } = skillConfig;
        snapshots.push([`skillTree/${guildId}.json`, {
            version: version === null ? 1 : Number(version),
            guild_id: String(guildId),
            config,
            achievements: tables.skill_achievements,
            achievement_dependencies: tables.skill_dependencies,
            user_achievements: tables.skill_user_achievements,
            exp_recommendations: tables.skill_exp_recommendations,
            system_action_logs: tables.skill_action_logs,
            approved_users: tables.skill_approved_users
        }]);
    }

    const meetupConfig = tables.meetup_config[0];
    if (meetupConfig) {
        snapshots.push(['meetup/guilds.json', {
            [guildId]: { ...meetupConfig, guild_id: String(guildId), approved_users: tables.meetup_approved_users }
        }]);
    }
    if (meetupConfig || tables.meetup_event_links.length) {
        snapshots.push(['meetup/links.json', Object.fromEntries(tables.meetup_event_links.map(link => [
            link.meetup_id,
            {
                eventId: link.event_id,
                calendarId: link.calendar_id,
                guildId: link.guild_id
            }
        ]))]);
    }
    return { snapshots, ignoredRowCount };
}

module.exports = {
    tableNames,
    tableSchemas,
    getHeaders,
    encodeRecord,
    decodeRecord,
    snapshotTables,
    readTableRecords,
    restoreGuildSnapshots
};
