/**
 * @file utils/google/oauth.js
 * @summary Browser-based Google OAuth setup for Discord server owners.
 */

const fs = require('node:fs');
const {
    createHmac,
    randomBytes,
    timingSafeEqual
} = require('node:crypto');
const { OAuth2Client } = require('google-auth-library');
const { getGoogleGuildTokenPath } = require('./authPaths');
const tokenStore = require('./tokenStore');
const logger = require('../logger');

const googleScopes = [
    'https://www.googleapis.com/auth/calendar.events',
    'https://www.googleapis.com/auth/calendar.calendars',
    'https://www.googleapis.com/auth/calendar.calendarlist.readonly',
    'https://www.googleapis.com/auth/spreadsheets'
];
const authorizationTtlMs = 10 * 60 * 1000;

class GoogleOAuth {
    constructor({ env = process.env, clientFactory, saveTokens, afterAuthorized, loggerInstance = logger } = {}) {
        this.env = env;
        this.logger = loggerInstance;
        this.clientFactory = clientFactory || ((clientId, clientSecret, redirectUri) =>
            new OAuth2Client(clientId, clientSecret, redirectUri));
        this.saveTokens = saveTokens || this.persistTokens.bind(this);
        this.afterAuthorized = afterAuthorized || (async guildId => {
            const sheets = require('./sheets');
            if (sheets.isConfigured(guildId)) await sheets.pullGuildState(guildId);
        });
    }

    getConfiguration() {
        const clientId = this.env.GOOGLE_OAUTH_CLIENT_ID?.trim();
        const clientSecret = this.env.GOOGLE_OAUTH_CLIENT_SECRET?.trim();
        const redirectUri = this.env.GOOGLE_OAUTH_REDIRECT_URI?.trim();
        if (!clientId || !clientSecret || !redirectUri) {
            const error = new Error(
                'Set GOOGLE_OAUTH_CLIENT_ID, GOOGLE_OAUTH_CLIENT_SECRET, and ' +
                'GOOGLE_OAUTH_REDIRECT_URI in the host settings before connecting Google.'
            );
            error.code = 'GOOGLE_OAUTH_WEB_CONFIG_MISSING';
            throw error;
        }

        let parsedRedirectUri;
        try {
            parsedRedirectUri = new URL(redirectUri);
        } catch {
            throw new Error('GOOGLE_OAUTH_REDIRECT_URI must be a valid absolute URL.');
        }
        if (parsedRedirectUri.protocol !== 'https:' &&
            !(parsedRedirectUri.protocol === 'http:' &&
                ['localhost', '127.0.0.1'].includes(parsedRedirectUri.hostname))) {
            throw new Error('GOOGLE_OAUTH_REDIRECT_URI must use HTTPS, except for local development.');
        }
        if (parsedRedirectUri.search || parsedRedirectUri.hash) {
            throw new Error('GOOGLE_OAUTH_REDIRECT_URI must not contain a query string or fragment.');
        }
        if (parsedRedirectUri.pathname !== '/google/oauth/callback') {
            throw new Error('GOOGLE_OAUTH_REDIRECT_URI must end with /google/oauth/callback.');
        }
        return { clientId, clientSecret, redirectUri, parsedRedirectUri };
    }

    getStatus(guildId) {
        let tokenPath;
        try {
            tokenPath = getGoogleGuildTokenPath(this.env, guildId);
        } catch {
            return 'not_connected';
        }
        if (fs.existsSync(tokenPath)) {
            try {
                const tokens = tokenStore.readGuildTokens(this.env, guildId);
                return tokens.refresh_token ? 'connected' : 'reconnect_required';
            } catch {
                return 'reconnect_required';
            }
        }
        if (this.env.GCP_WORKLOAD_IDENTITY_PROVIDER?.trim() ||
            this.env.GOOGLE_APPLICATION_CREDENTIALS?.trim() ||
            this.env.GOOGLE_SERVICE_ACCOUNT_JSON?.trim()) {
            return 'host_managed';
        }
        return 'not_connected';
    }

    forgetGuildAuthorization(guildId) {
        const tokenPath = getGoogleGuildTokenPath(this.env, guildId);
        fs.rmSync(tokenPath, { force: true });
        require('./calendar').clearGuildAuthClient(guildId);
    }

    createAuthorizationUrl(guildId, userId) {
        const normalizedGuildId = String(guildId || '');
        if (!/^\d{1,24}$/.test(normalizedGuildId) || !userId) {
            throw new Error('A valid Discord server and authorizing user are required.');
        }
        const config = this.getConfiguration();
        const now = Date.now();
        const statePayload = Buffer.from(JSON.stringify({
            guildId: normalizedGuildId,
            userId: String(userId),
            expiresAt: now + authorizationTtlMs,
            nonce: randomBytes(24).toString('base64url')
        })).toString('base64url');
        const stateSignature = createHmac('sha256', config.clientSecret)
            .update(statePayload)
            .digest('base64url');
        const state = `${statePayload}.${stateSignature}`;
        const client = this.clientFactory(config.clientId, config.clientSecret, config.redirectUri);
        const authorizationUrl = client.generateAuthUrl({
            access_type: 'offline',
            include_granted_scopes: true,
            prompt: 'consent',
            scope: googleScopes,
            state
        });
        return authorizationUrl;
    }

    async handleCallback(requestUrl) {
        let config;
        try {
            config = this.getConfiguration();
        } catch (error) {
            this.logger.error('Google OAuth callback configuration is invalid', {
                stage: 'callback_configuration',
                errorCode: error.code,
                error: error.message
            });
            return this.htmlResponse(
                500,
                'Google connection unavailable',
                'The bot Google authorization settings are incomplete. Check the host logs and configuration.'
            );
        }
        let callbackUrl;
        try {
            callbackUrl = new URL(requestUrl, config.redirectUri);
        } catch (error) {
            this.logger.warn('Google OAuth callback URL could not be parsed', {
                stage: 'callback_url',
                error: error.message
            });
            return this.htmlResponse(400, 'Invalid Google authorization response', 'The callback URL was invalid. Start again from Discord.');
        }
        if (callbackUrl.pathname !== config.parsedRedirectUri.pathname) {
            return this.htmlResponse(404, 'Not found', 'This Google authorization callback is not available.');
        }

        const state = callbackUrl.searchParams.get('state');
        const pending = state ? this.verifyState(state, config.clientSecret) : null;
        if (!pending) {
            this.logger.warn('Google OAuth callback state is invalid or expired', {
                stage: 'callback_state_validation'
            });
            return this.htmlResponse(400, 'Authorization expired', 'This sign-in link expired or was already used. Start again from Discord.');
        }
        if (callbackUrl.searchParams.has('error')) {
            this.logger.warn('Google OAuth authorization was denied', {
                guildId: pending.guildId,
                stage: 'provider_authorization',
                googleError: callbackUrl.searchParams.get('error'),
                googleErrorDescription: callbackUrl.searchParams.get('error_description')
            });
            return this.htmlResponse(400, 'Authorization cancelled', 'Google authorization was cancelled or denied. You can start again from Discord.');
        }

        const code = callbackUrl.searchParams.get('code');
        if (!code) {
            this.logger.error('Google OAuth callback did not include an authorization code', {
                guildId: pending.guildId,
                stage: 'callback_code'
            });
            return this.htmlResponse(400, 'Authorization failed', 'Google did not return an authorization code. Start again from Discord.');
        }

        try {
            const client = this.clientFactory(config.clientId, config.clientSecret, config.redirectUri);
            const { tokens } = await client.getToken(code);
            if (!tokens?.refresh_token) {
                this.logger.error('Google OAuth token exchange returned no refresh token', {
                    guildId: pending.guildId,
                    stage: 'token_exchange',
                    hasAccessToken: Boolean(tokens?.access_token),
                    hasExpiryDate: Boolean(tokens?.expiry_date)
                });
                return this.htmlResponse(
                    400,
                    'Google did not provide ongoing access',
                    'No refresh token was returned. Revoke this app in your Google Account, then start again from Discord.'
                );
            }
            await this.saveTokens(pending.guildId, tokens);
            require('./calendar').clearGuildAuthClient(pending.guildId);
            this.logger.info('Google OAuth connected for Discord server', {
                guildId: pending.guildId,
                stage: 'token_persisted'
            });
            let hydrationNote = '';
            try {
                await this.afterAuthorized(pending.guildId);
            } catch (error) {
                this.logger.warn('Google OAuth connected but Sheets hydration failed', {
                    guildId: pending.guildId,
                    stage: 'sheets_hydration',
                    error: error.message
                });
                hydrationNote = ' Google authorization succeeded, but Sheets could not be synchronized yet. In Discord, run /admin data-sync direction:pull after confirming the Sheet is configured and shared with this account.';
            }
            return this.htmlResponse(
                200,
                'Google connected',
                `Google access is now connected for this Discord server. You can close this page and return to Discord.${hydrationNote}`
            );
        } catch (error) {
            this.logger.error('Google OAuth callback failed', {
                guildId: pending.guildId,
                stage: 'token_exchange_or_persistence',
                errorCode: error.code,
                httpStatus: error.response?.status || error.status,
                googleError: error.response?.data?.error,
                googleErrorDescription: error.response?.data?.error_description,
                providerMessage: error.providerMessage,
                error: error.message
            });
            return this.htmlResponse(
                500,
                'Google connection failed',
                'The bot could not finish connecting Google. Check the host logs, then start again from Discord.'
            );
        }
    }

    verifyState(state, clientSecret) {
        const [payload, signature, ...extra] = String(state).split('.');
        if (!payload || !signature || extra.length) return null;
        const expected = createHmac('sha256', clientSecret).update(payload).digest();
        let provided;
        try {
            provided = Buffer.from(signature, 'base64url');
        } catch {
            return null;
        }
        if (provided.length !== expected.length || !timingSafeEqual(provided, expected)) return null;

        try {
            const decoded = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8'));
            if (!/^\d{1,24}$/.test(decoded.guildId) ||
                !/^\d{1,24}$/.test(decoded.userId) ||
                !Number.isFinite(decoded.expiresAt) ||
                decoded.expiresAt <= Date.now() ||
                decoded.expiresAt > Date.now() + authorizationTtlMs + 30_000 ||
                typeof decoded.nonce !== 'string') {
                return null;
            }
            return decoded;
        } catch {
            return null;
        }
    }

    async persistTokens(guildId, tokens) {
        tokenStore.writeGuildTokens(this.env, guildId, tokens);
    }

    htmlResponse(statusCode, title, message) {
        const escapeHtml = value => String(value)
            .replace(/&/g, '&amp;')
            .replace(/</g, '&lt;')
            .replace(/>/g, '&gt;')
            .replace(/"/g, '&quot;')
            .replace(/'/g, '&#39;');
        return {
            statusCode,
            headers: {
                'Content-Type': 'text/html; charset=utf-8',
                'Cache-Control': 'no-store',
                'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'",
                'X-Content-Type-Options': 'nosniff',
                'Referrer-Policy': 'no-referrer'
            },
            body: `<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>${escapeHtml(title)}</title><body><main><h1>${escapeHtml(title)}</h1><p>${escapeHtml(message)}</p></main></body></html>`
        };
    }
}

module.exports = new GoogleOAuth();
module.exports.GoogleOAuth = GoogleOAuth;
