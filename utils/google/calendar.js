/**
 * @file utils/google/calendar.js
 * @summary Google integration utility for OAuth, Maps, Calendar, or Sheets features.
 * @description Maintained source file in the DiscordBot v2 CommonJS application.
 */

const fs = require('node:fs');
const path = require('node:path');
const { GoogleAuth, JWT, OAuth2Client } = require('google-auth-library');
const RestClient = require('../restManager');
const logger = require('../logger');
const { getGoogleAuthPaths, getGoogleGuildTokenPath } = require('./authPaths');
const googleTokenStore = require('./tokenStore');

const restClient = new RestClient();
const calendarApiUrl = 'https://www.googleapis.com/calendar/v3';
const defaultCalendarName = "Dragon's Eye Calendar";
const googleScopes = [
    'https://www.googleapis.com/auth/calendar',
    'https://www.googleapis.com/auth/spreadsheets'
];

/**
 * Provides authenticated access to Google Calendar and parses event URLs.
 * Local OAuth files, per-guild browser OAuth, and host-managed identities are supported.
 */
class GoogleCalendar {
    /**
     * Creates a Google Calendar client.
     * @param {NodeJS.ProcessEnv|object} env - Environment values used for calendar configuration.
     */
    constructor(env = process.env, {
        apiClient = restClient,
        loggerInstance = logger
    } = {}) {
        this.env = env;
        this.apiClient = apiClient;
        this.logger = loggerInstance;
        this.authClient = null;
        this.guildAuthClients = new Map();
        this._calendarId = null;
        this.calendarPromise = null;
        this.guildCalendarIds = new Map();
        this.guildCalendarPromises = new Map();
        const authPaths = getGoogleAuthPaths(env);
        this.credentialsPath = authPaths.credentialsPath;
        this.tokenPath = authPaths.tokenPath;
    }

    /**
     * Returns the configured or resolved source calendar ID.
     * @returns {string|null} Google Calendar ID, or null until one is resolved.
     */
    get calendarId() {
        const configuredId = this.env.GOOGLE_CALENDAR_ID;
        if (configuredId && configuredId.toLowerCase() !== 'primary') return configuredId;
        return this._calendarId;
    }

    /**
     * Returns the display name for a bot-managed calendar.
     * @returns {string} Configured calendar name or the application default.
     */
    get calendarName() {
        return this.env.GOOGLE_CALENDAR_NAME || defaultCalendarName;
    }

    /**
     * Indicates whether this process is running in Render.
     * @returns {boolean} True when Render's runtime marker is enabled.
     */
    isRenderRuntime() {
        return this.env.RENDER?.trim().toLowerCase() === 'true';
    }

    /**
     * Checks for a host-managed Google identity.
     * @returns {boolean} True when workload identity or service-account auth is configured.
     */
    hasHostedAuthConfiguration() {
        return Boolean(
            this.env.GCP_WORKLOAD_IDENTITY_PROVIDER?.trim() ||
            this.env.GOOGLE_APPLICATION_CREDENTIALS?.trim() ||
            this.env.GOOGLE_SERVICE_ACCOUNT_JSON?.trim()
        );
    }

    /**
     * Decodes a Google Calendar event ID or source-calendar reference.
     * @param {string} encodedEvent - Base64url-encoded Google Calendar reference.
     * @returns {string} Decoded event reference.
     */
    decodeEventReference(encodedEvent) {
        const normalized = encodedEvent.replace(/-/g, '+').replace(/_/g, '/');
        const padding = '='.repeat((4 - normalized.length % 4) % 4);
        return Buffer.from(normalized + padding, 'base64').toString('utf8');
    }

    /**
     * Parses an event URL copied from Google Calendar.
     * @param {string} value - Google Calendar event URL.
     * @returns {{eventId: string, calendarId: string, url: string}} Parsed event reference.
     * @throws {Error} If the URL is malformed or does not identify both event and calendar.
     */
    parseEventReference(value) {
        let url;
        try {
            url = new URL(value);
        } catch {
            throw new Error('Enter a valid Google Calendar event URL.');
        }

        if (url.protocol !== 'https:' || url.hostname !== 'calendar.google.com' ||
            !url.pathname.includes('/event')) {
            throw new Error('Use an event link copied from Google Calendar, not a calendar homepage or an Add-to-Calendar template URL without an event ID.');
        }

        const encodedEvent = url.searchParams.get('tmeid') || url.searchParams.get('eid');
        if (!encodedEvent) {
            throw new Error('This Google Calendar URL does not include an event ID. Use the event’s published or share link.');
        }

        const decoded = this.decodeEventReference(encodedEvent);
        const separator = decoded.indexOf(' ');
        const eventId = separator < 0 ? decoded : decoded.slice(0, separator);
        const embeddedCalendarId = separator < 0 ? '' : decoded.slice(separator + 1);
        const calendarId = url.searchParams.get('tmsrc') || embeddedCalendarId;

        if (!eventId || !calendarId) {
            throw new Error('This Google Calendar link is missing its event or source calendar ID. Copy the event link again from Google Calendar.');
        }

        return { eventId, calendarId, url: url.toString() };
    }

    /**
     * Checks whether host credentials or local OAuth files are configured.
     * Render requires a host-managed identity and ignores local OAuth files.
     * @returns {boolean} True when a supported credential source is configured.
     */
    isConfigured() {
        if (this.isRenderRuntime()) {
            return this.hasHostedAuthConfiguration();
        }
        return Boolean(
            this.hasHostedAuthConfiguration() ||
            (fs.existsSync(this.credentialsPath) && fs.existsSync(this.tokenPath))
        );
    }

    /**
     * Checks whether a Discord server has an OAuth token or an existing shared auth source.
     * @param {string} guildId - Discord server ID.
     * @returns {boolean} True when this server can make Google API requests.
     */
    isConfiguredForGuild(guildId) {
        let guildTokenIsUsable = false;
        try {
            const tokenPath = getGoogleGuildTokenPath(this.env, guildId);
            if (fs.existsSync(tokenPath)) {
                const tokens = googleTokenStore.readGuildTokens(this.env, guildId);
                guildTokenIsUsable = Boolean(tokens.refresh_token);
            }
        } catch (error) {
            this.logger.warn('Google OAuth token could not be validated for Discord server', {
                guildId: String(guildId),
                stage: 'guild_token_validation',
                error: error.message
            });
            guildTokenIsUsable = false;
        }
        return guildTokenIsUsable || this.isConfigured();
    }

    getAuthSource(guildId = null) {
        if (guildId !== null) {
            try {
                if (fs.existsSync(getGoogleGuildTokenPath(this.env, guildId))) return 'guild_oauth';
            } catch {
                return 'invalid_guild_token_path';
            }
        }
        if (this.env.GCP_WORKLOAD_IDENTITY_PROVIDER?.trim() ||
            this.env.GOOGLE_APPLICATION_CREDENTIALS?.trim()) return 'workload_identity';
        if (this.env.GOOGLE_SERVICE_ACCOUNT_JSON?.trim()) return 'service_account';
        if (!this.isRenderRuntime() &&
            fs.existsSync(this.credentialsPath) &&
            fs.existsSync(this.tokenPath)) return 'desktop_oauth';
        return 'not_configured';
    }

    getAuthIdentity(guildId = null) {
        const source = this.getAuthSource(guildId);
        const email = source === 'service_account' ? this.loadAuthClient(guildId).email : null;
        return { source, email };
    }

    getGoogleErrorDetails(error) {
        const responseData = error.response?.data;
        return {
            errorCode: error.code,
            httpStatus: error.response?.status || error.status,
            googleError: responseData?.error,
            googleErrorDescription: responseData?.error_description,
            providerMessage: error.providerMessage
        };
    }

    /**
     * Resolves OAuth client credentials for browser-authorized guild accounts.
     * @returns {{clientId: string, clientSecret: string, redirectUri: string}} OAuth client configuration.
     */
    getWebOAuthConfiguration() {
        const clientId = this.env.GOOGLE_OAUTH_CLIENT_ID?.trim();
        const clientSecret = this.env.GOOGLE_OAUTH_CLIENT_SECRET?.trim();
        const redirectUri = this.env.GOOGLE_OAUTH_REDIRECT_URI?.trim();
        if (!clientId || !clientSecret || !redirectUri) {
            throw new Error(
                'Set GOOGLE_OAUTH_CLIENT_ID, GOOGLE_OAUTH_CLIENT_SECRET, and ' +
                'GOOGLE_OAUTH_REDIRECT_URI in the host settings before connecting a server.'
            );
        }
        return { clientId, clientSecret, redirectUri };
    }

    /**
     * Loads a guild-specific OAuth client and persists rotated refresh tokens.
     * @param {string} guildId - Discord server ID.
     * @returns {OAuth2Client} Authenticated OAuth client.
     */
    loadGuildAuthClient(guildId) {
        const normalizedGuildId = String(guildId);
        if (this.guildAuthClients.has(normalizedGuildId)) {
            return this.guildAuthClients.get(normalizedGuildId);
        }
        const tokenPath = getGoogleGuildTokenPath(this.env, normalizedGuildId);
        let tokens;
        try {
            tokens = googleTokenStore.readGuildTokens(this.env, normalizedGuildId);
        } catch (error) {
            this.logger.error('Unable to read Google OAuth token for Discord server', {
                guildId: normalizedGuildId,
                stage: 'guild_token_read',
                error: error.message
            });
            throw error;
        }
        if (!tokens.refresh_token) {
            throw new Error(`Google authorization for Discord server ${normalizedGuildId} has no refresh token. Run /admin google-auth to reconnect.`);
        }
        const { clientId, clientSecret, redirectUri } = this.getWebOAuthConfiguration();
        const authClient = new OAuth2Client(clientId, clientSecret, redirectUri);
        authClient.setCredentials(tokens);
        authClient.on('tokens', refreshedTokens => {
            try {
                const currentTokens = googleTokenStore.readGuildTokens(this.env, normalizedGuildId);
                googleTokenStore.writeGuildTokens(this.env, normalizedGuildId, { ...currentTokens, ...refreshedTokens });
            } catch (error) {
                this.logger.error('Unable to persist refreshed Google OAuth tokens', {
                    guildId: normalizedGuildId,
                    stage: 'guild_token_refresh_persist',
                    error: error.message
                });
                throw error;
            }
            this.logger.debug('Google OAuth access token refreshed', {
                guildId: normalizedGuildId,
                refreshTokenRotated: Boolean(refreshedTokens.refresh_token)
            });
        });
        this.guildAuthClients.set(normalizedGuildId, authClient);
        this.logger.debug('Google OAuth client initialized for Discord server', {
            guildId: normalizedGuildId,
            authSource: 'guild_oauth'
        });
        return authClient;
    }

    clearGuildAuthClient(guildId) {
        const normalizedGuildId = String(guildId);
        this.guildAuthClients.delete(normalizedGuildId);
        this.guildCalendarIds.delete(normalizedGuildId);
        this.guildCalendarPromises.delete(normalizedGuildId);
    }

    /**
     * Loads and initializes the Google OAuth client.
     * @returns {GoogleAuth|JWT|OAuth2Client} Configured Google authentication client.
     * @throws {Error} If credentials or refresh tokens are missing or invalid.
     */
    loadAuthClient(guildId = null) {
        if (guildId !== null) {
            const guildTokenPath = getGoogleGuildTokenPath(this.env, guildId);
            if (fs.existsSync(guildTokenPath)) return this.loadGuildAuthClient(guildId);
        }
        if (this.env.GCP_WORKLOAD_IDENTITY_PROVIDER?.trim() ||
            this.env.GOOGLE_APPLICATION_CREDENTIALS?.trim()) {
            if (!this.authClient) {
                this.authClient = new GoogleAuth({ scopes: googleScopes });
                this.logger.debug('Google workload identity client initialized');
            }
            return this.authClient;
        }

        const serviceAccountJson = this.env.GOOGLE_SERVICE_ACCOUNT_JSON?.trim();
        if (serviceAccountJson) {
            let credentials;
            try {
                credentials = JSON.parse(serviceAccountJson);
            } catch (error) {
                throw new Error(`GOOGLE_SERVICE_ACCOUNT_JSON is not valid JSON: ${error.message}`);
            }
            if (credentials.type !== 'service_account' ||
                !credentials.client_email ||
                !credentials.private_key) {
                throw new Error(
                    'GOOGLE_SERVICE_ACCOUNT_JSON must contain a service-account client_email and private_key.'
                );
            }
            if (!this.authClient) {
                this.authClient = new JWT({
                    email: credentials.client_email,
                    key: credentials.private_key,
                    scopes: googleScopes
                });
                this.logger.debug('Google service-account client initialized');
            }
            return this.authClient;
        }

        if (this.isRenderRuntime()) {
            const error = new Error(
                guildId
                    ? `Google authentication is not configured for Discord server ${guildId}. Run /admin google-auth to connect its Google account.`
                    : 'Google authentication on Render requires a server OAuth token, Render-managed workload identity ' +
                      '(GCP_WORKLOAD_IDENTITY_PROVIDER), or GOOGLE_SERVICE_ACCOUNT_JSON.'
            );
            error.code = guildId ? 'GOOGLE_GUILD_AUTH_NOT_CONFIGURED' : 'GOOGLE_HOSTED_AUTH_NOT_CONFIGURED';
            throw error;
        }

        if (!this.isConfigured()) {
            if (guildId !== null) {
                const error = new Error(
                    `Google authentication is not configured for Discord server ${guildId}. ` +
                    'Run /admin google-auth action:connect to authorize it in a browser.'
                );
                error.code = 'GOOGLE_GUILD_AUTH_NOT_CONFIGURED';
                throw error;
            }
            this.logger.warn('Google Calendar OAuth files are not configured', {
                stage: 'auth_configuration',
                authSource: this.getAuthSource(guildId)
            });
            throw new Error('Run `npm run setup:google` and set GOOGLE_CALENDAR_ID in .env before using meetups.');
        }
        if (this.authClient) return this.authClient;

        let credentials;
        try {
            credentials = JSON.parse(fs.readFileSync(this.credentialsPath, 'utf8'));
        } catch (error) {
            this.logger.error('Unable to read Google OAuth credentials', {
                stage: 'desktop_credentials_read',
                error: error.message
            });
            throw error;
        }
        const clientCredentials = credentials.installed || credentials.web;
        let message = '';
        if (!clientCredentials?.client_id || !clientCredentials.client_secret) {
            message = 'credentials.json does not contain a valid Google OAuth desktop client.';
            this.logger.error(message, { stage: 'desktop_credentials_validation' });
            throw new Error(message);
        }
        let tokens;
        try {
            tokens = JSON.parse(fs.readFileSync(this.tokenPath, 'utf8'));
        } catch (error) {
            this.logger.error('Unable to read Google OAuth token file', {
                stage: 'desktop_token_read',
                error: error.message
            });
            throw error;
        }
        if (!tokens.refresh_token) {
            message = 'Google token file has no refresh token. Run `npm run setup:google` again and grant offline access.';
            this.logger.error(message, { stage: 'desktop_token_validation' });
            throw new Error(message);
        }

        const redirectUri = clientCredentials.redirect_uris?.[0];
        this.authClient = new OAuth2Client(
            clientCredentials.client_id,
            clientCredentials.client_secret,
            redirectUri
        );
        this.authClient.setCredentials(tokens);
        this.authClient.on('tokens', refreshedTokens => {
            try {
                const currentTokens = JSON.parse(fs.readFileSync(this.tokenPath, 'utf8'));
                fs.mkdirSync(path.dirname(this.tokenPath), { recursive: true });
                fs.writeFileSync(this.tokenPath, JSON.stringify({ ...currentTokens, ...refreshedTokens }, null, 2), {
                    encoding: 'utf8',
                    mode: 0o600
                });
            } catch (error) {
                this.logger.error('Unable to persist refreshed Google OAuth tokens', {
                    stage: 'desktop_token_refresh_persist',
                    error: error.message
                });
                throw error;
            }
            this.logger.debug('Google OAuth access token refreshed', {
                refreshTokenRotated: Boolean(refreshedTokens.refresh_token)
            });
        });
        this.logger.debug('Google Calendar OAuth client initialized', {
            authSource: 'desktop_oauth'
        });
        return this.authClient;
    }

    /**
     * Retrieves a current OAuth access token.
     * @returns {Promise<string>} Google OAuth access token.
     * @throws {Error} If authorization or token retrieval fails.
     */
    async getAccessToken(guildId = null) {
        const authSource = this.getAuthSource(guildId);
        this.logger.debug('Google access token requested', {
            guildId: guildId === null ? null : String(guildId),
            authSource
        });
        try {
            const tokenResponse = await this.loadAuthClient(guildId).getAccessToken();
            const accessToken = typeof tokenResponse === 'string'
                ? tokenResponse
                : tokenResponse?.token;
            if (!accessToken) {
                let message = 'Failed to retrieve access token from Google OAuth client.';
                this.logger.error(message, {
                    guildId: guildId === null ? null : String(guildId),
                    stage: 'access_token_empty',
                    authSource
                });
                throw new Error(message);
            }
            return accessToken;
        } catch (error) {
            if (/invalid_grant/i.test(
                String(error.response?.data?.error || error.message || '')
            )) {
                const actionableError = new Error(
                    'Google rejected the saved OAuth refresh token (invalid_grant). It may be revoked, expired, ' +
                    'or issued for a different OAuth client. Reconnect Google with /admin google-auth action:connect; ' +
                    'local OAuth files may also be regenerated with npm run setup:google.'
                );
                actionableError.code = 'GOOGLE_OAUTH_INVALID_GRANT';
                actionableError.cause = error;
                this.logger.error('Google OAuth refresh token is no longer valid', {
                    guildId: guildId === null ? null : String(guildId),
                    stage: 'refresh_token_exchange',
                    authSource,
                    ...this.getGoogleErrorDetails(error),
                    code: actionableError.code,
                    error: error.message
                });
                throw actionableError;
            }
            this.logger.error('Google OAuth access token request failed', {
                guildId: guildId === null ? null : String(guildId),
                stage: 'access_token',
                authSource,
                ...this.getGoogleErrorDetails(error),
                error: error.message
            });
            throw error;
        }
    }

    /**
     * Executes an authenticated Google Calendar API request.
     * @param {string} path - Calendar API path beginning with `/`.
     * @param {object} options - REST request options such as method, headers, or body.
     * @returns {Promise<any>} Parsed Google Calendar API response.
     * @throws {Error} If OAuth, transport, or API validation fails.
     */
    async request(path, options = {}, guildId = null) {
        const accessToken = await this.getAccessToken(guildId);
        const method = (options.method || 'GET').toUpperCase();
        const safePath = path.split('?')[0];
        const startedAt = Date.now();
        this.logger.debug('Google Calendar API request', {
            guildId: guildId === null ? null : String(guildId),
            method,
            path: safePath,
            authSource: this.getAuthSource(guildId)
        });
        try {
            const response = await this.apiClient.request(`${calendarApiUrl}${path}`, {
                ...options,
                ttlMs: 0,
                headers: {
                    Accept: 'application/json',
                    Authorization: `Bearer ${accessToken}`,
                    ...(options.headers || {})
                }
            });
            this.logger.debug('Google Calendar API request completed', {
                guildId: guildId === null ? null : String(guildId),
                method,
                path: safePath,
                eventStatus: response.status,
                elapsedMs: Date.now() - startedAt
            });
            return response;
        } catch (error) {
            this.logger.error('Google Calendar API request failed', {
                guildId: guildId === null ? null : String(guildId),
                stage: 'calendar_api_request',
                method,
                path: safePath,
                authSource: this.getAuthSource(guildId),
                ...this.getGoogleErrorDetails(error),
                elapsedMs: Date.now() - startedAt,
                error: error.message
            });
            throw error;
        }
    }

    /**
     * Resolves the configured calendar or creates and caches a dedicated calendar.
     * @returns {Promise<string>} Google Calendar ID.
     * @throws {Error} If calendar discovery or creation fails.
     */
    async ensureCalendar(guildId = null) {
        if (this.calendarId) {
            this.logger.debug('Using configured Google Calendar', { calendarId: this.calendarId });
            return this.calendarId;
        }
        const key = guildId === null ? 'shared' : String(guildId);
        if (guildId !== null && this.guildCalendarIds.has(key)) {
            return this.guildCalendarIds.get(key);
        }
        if (guildId === null && this._calendarId) return this._calendarId;
        const pending = guildId === null ? this.calendarPromise : this.guildCalendarPromises.get(key);
        if (!pending) {
            this.logger.info('Resolving dedicated Google Calendar', { calendarName: this.calendarName });
            const promise = this.findOrCreateCalendar(guildId).then(calendarId => {
                if (guildId === null) this._calendarId = calendarId;
                else this.guildCalendarIds.set(key, calendarId);
                return calendarId;
            }).catch(error => {
                if (guildId === null) this.calendarPromise = null;
                else this.guildCalendarPromises.delete(key);
                throw error;
            });
            if (guildId === null) this.calendarPromise = promise;
            else this.guildCalendarPromises.set(key, promise);
        }
        const result = guildId === null
            ? this.calendarPromise
            : this.guildCalendarPromises.get(key);
        return result;
    }

    /**
     * Finds a writable calendar with the configured name or creates it.
     * @returns {Promise<string>} Google Calendar ID.
     * @throws {Error} If calendar discovery or creation fails.
     */
    async findOrCreateCalendar(guildId = null) {
        let pageToken;
        let pagesRead = 0;
        do {
            const query = new URLSearchParams({ maxResults: '250' });
            if (pageToken) query.set('pageToken', pageToken);
            const page = await this.request(`/users/me/calendarList?${query}`, {}, guildId);
            pagesRead++;
            const match = (page.items || []).find(calendar =>
                calendar.summary === this.calendarName &&
                ['owner', 'writer'].includes(calendar.accessRole)
            );
            if (match) {
                this.logger.info('Dedicated Google Calendar found', { calendarId: match.id, pagesRead });
                return match.id;
            }
            pageToken = page.nextPageToken;
        } while (pageToken);

        const created = await this.request('/calendars', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ summary: this.calendarName })
        }, guildId);
        if (!created.id) {
            const error = new Error('Google Calendar did not return an ID for the new meetup calendar.');
            this.logger.error(error.message, {
                guildId: guildId === null ? null : String(guildId),
                stage: 'calendar_resolution',
                calendarName: this.calendarName
            });
            throw error;
        }
        this.logger.info('Dedicated Google Calendar created', {
            guildId: guildId === null ? null : String(guildId),
            calendarId: created.id,
            calendarName: this.calendarName
        });
        return created.id;
    }

    /**
     * Creates a Calendar event.
     * @param {object} event - Google Calendar event resource.
     * @returns {Promise<object>} Created event resource.
     */
    async createEvent(event, guildId = null) {
        const calendarId = encodeURIComponent(await this.ensureCalendar(guildId));
        return this.request(`/calendars/${calendarId}/events?sendUpdates=none`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(event)
        }, guildId);
    }

    /**
     * Retrieves a Calendar event.
     * @param {string} eventId - Encoded or raw event resource ID.
     * @param {string} [sourceCalendarId] - Source calendar ID; defaults to the resolved calendar.
     * @returns {Promise<object|undefined>} Event resource, or undefined for a 404 response.
     */
    async getEvent(eventId, sourceCalendarId, guildId = null) {
        const calendarId = encodeURIComponent(sourceCalendarId || await this.ensureCalendar(guildId));
        try {
            return await this.request(`/calendars/${calendarId}/events/${encodeURIComponent(eventId)}`, {}, guildId);
        } catch (error) {
            if (error.status === 404) {
                this.logger.warn('Google Calendar event not found or inaccessible', {
                    guildId: guildId === null ? null : String(guildId),
                    stage: 'event_lookup',
                    eventId,
                    calendarId: sourceCalendarId || this.calendarId,
                    accessHint: 'Verify the event and calendar ID, and share the source calendar with the active Google identity; Calendar API can return 404 when access is missing.'
                });
                return undefined;
            }
            throw error;
        }
    }

    /**
     * Patches a Calendar event.
     * @param {string} eventId - Event resource ID.
     * @param {object} patch - Partial Google Calendar event resource.
     * @param {string} [etag] - Optional ETag used for an optimistic update.
     * @param {string} [sourceCalendarId] - Source calendar ID; defaults to the resolved calendar.
     * @returns {Promise<object>} Updated event resource.
     */
    async patchEvent(eventId, patch, etag, sourceCalendarId, guildId = null) {
        const calendarId = encodeURIComponent(sourceCalendarId || await this.ensureCalendar(guildId));
        return this.request(`/calendars/${calendarId}/events/${encodeURIComponent(eventId)}`, {
            method: 'PATCH',
            headers: {
                'Content-Type': 'application/json',
                ...(etag ? { 'If-Match': etag } : {})
            },
            body: JSON.stringify(patch)
        }, guildId);
    }

    /**
     * Lists every accessible Google Calendar.
     * @returns {Promise<object[]>} Calendar list resources.
     */
    async listCalendars(guildId = null) {
        const calendars = [];
        let pageToken;
        do {
            const query = new URLSearchParams({ maxResults: '250' });
            if (pageToken) query.set('pageToken', pageToken);
            const page = await this.request(`/users/me/calendarList?${query}`, {}, guildId);
            calendars.push(...(page.items || []));
            pageToken = page.nextPageToken;
        } while (pageToken);
        return calendars;
    }

    /**
     * Lists Calendar events, following API pagination.
     * @param {object} options - Event-list filters.
     * @param {string} [options.calendarId] - Calendar ID; defaults to the resolved calendar.
     * @param {string} [options.privateExtendedProperty] - Private extended-property search filter.
     * @param {boolean} [options.showDeleted=true] - Whether deleted events are included.
     * @returns {Promise<object[]>} Matching event resources.
     */
    async listEvents({ calendarId, privateExtendedProperty, showDeleted = true, guildId = null } = {}) {
        const resolvedCalendarId = encodeURIComponent(calendarId || await this.ensureCalendar(guildId));
        const events = [];
        let pageToken;
        do {
            const query = new URLSearchParams({
                maxResults: '250',
                showDeleted: String(showDeleted)
            });
            if (privateExtendedProperty) {
                query.set('privateExtendedProperty', privateExtendedProperty);
            }
            if (pageToken) query.set('pageToken', pageToken);
            const page = await this.request(`/calendars/${resolvedCalendarId}/events?${query}`, {}, guildId);
            events.push(...(page.items || []));
            pageToken = page.nextPageToken;
        } while (pageToken);
        return events;
    }

    /**
     * Lists recurring event instances within an optional time window.
     * @param {string} eventId - Recurring event resource ID.
     * @param {string} calendarId - Source calendar ID.
     * @param {object} options - Instance-list filters.
     * @param {string} [options.timeMin] - Inclusive RFC3339 minimum start time.
     * @param {string} [options.timeMax] - Exclusive RFC3339 maximum start time.
     * @param {number} [options.maxResults=25] - Maximum number of instances to return.
     * @returns {Promise<object[]>} Ordered recurring event instances.
     */
    async listEventInstances(eventId, calendarId, { timeMin, timeMax, maxResults = 25, guildId = null } = {}) {
        const encodedCalendarId = encodeURIComponent(calendarId);
        const encodedEventId = encodeURIComponent(eventId);
        const events = [];
        let pageToken;
        do {
            const query = new URLSearchParams({ maxResults: String(maxResults), orderBy: 'startTime' });
            if (timeMin) query.set('timeMin', timeMin);
            if (timeMax) query.set('timeMax', timeMax);
            if (pageToken) query.set('pageToken', pageToken);
            const page = await this.request(`/calendars/${encodedCalendarId}/events/${encodedEventId}/instances?${query}`, {}, guildId);
            events.push(...(page.items || []));
            pageToken = page.nextPageToken;
        } while (pageToken && events.length < maxResults);
        this.logger.info('Google Calendar recurring instances loaded', {
            guildId: guildId === null ? null : String(guildId),
            eventId,
            calendarId,
            count: events.length,
            maxResults
        });
        return events.slice(0, maxResults);
    }

}

module.exports = new GoogleCalendar();
module.exports.GoogleCalendar = GoogleCalendar;
