/**
 * @file utils/google/setup/setupGoogleCalendar.js
 * @summary Google integration utility for OAuth, Maps, Calendar, or Sheets features.
 * @description Maintained source file in the DiscordBot v2 CommonJS application.
 */

require('dotenv').config();
const logger = require('../../logger');
const fs = require('node:fs');
const path = require('node:path');
const { authenticate } = require('@google-cloud/local-auth');
const { getGoogleAuthPaths } = require('../authPaths');
const googleCalendar = require('../calendar');

const authPaths = getGoogleAuthPaths(process.env);
const credentialsPath = authPaths.credentialsPath;
const tokenPath = authPaths.tokenPath;
const scopes = [
    'https://www.googleapis.com/auth/calendar.events',
    'https://www.googleapis.com/auth/calendar.calendars',
    'https://www.googleapis.com/auth/calendar.calendarlist.readonly',
    'https://www.googleapis.com/auth/spreadsheets'
];

/**
 * Creates and stores local OAuth credentials for Google Calendar and Sheets.
 */
class GoogleCalendarSetup {
    /**
     * Authorize Google Calendar and Sheets access and persist the refresh token securely.
     * @returns {Promise<void>}
     */
    async run() {
        if (process.env.GCP_WORKLOAD_IDENTITY_PROVIDER?.trim() ||
            process.env.GOOGLE_APPLICATION_CREDENTIALS?.trim()) {
            googleCalendar.loadAuthClient();
            logger.info('Google workload identity is configured; interactive authorization is not required.');
            return;
        }

        if (process.env.GOOGLE_SERVICE_ACCOUNT_JSON?.trim()) {
            googleCalendar.loadAuthClient();
            logger.info('Google service-account credentials are configured; interactive authorization is not required.');
            return;
        }

        if (!fs.existsSync(credentialsPath)) {
            const error = new Error(`Google OAuth credentials file was not found at ${credentialsPath}. Download the Desktop app JSON or set GOOGLE_CREDENTIALS_PATH.`);
            logger.error('Google Calendar setup is missing OAuth credentials', { error: error.message });
            throw error;
        }

        let authClient;
        try {
            authClient = await authenticate({
                scopes,
                keyfilePath: credentialsPath
            });
        } catch (error) {
            logger.error('Google Calendar authorization failed', { error: error.message });
            throw error;
        }

        const tokens = authClient.credentials;
        if (!tokens.refresh_token) {
            const error = new Error('Google did not return a refresh token. Revoke this app in your Google Account and run setup again.');
            logger.error('Google Calendar authorization returned no refresh token', { error: error.message });
            throw error;
        }

        try {
            fs.mkdirSync(path.dirname(tokenPath), { recursive: true });
            fs.writeFileSync(tokenPath, JSON.stringify(tokens, null, 2), {
                encoding: 'utf8',
                mode: 0o600
            });
        } catch (error) {
            logger.error('Unable to save Google Calendar authorization', { error: error.message });
            throw error;
        }
        logger.info('Google Calendar authorization saved locally. Secret values were not printed.');
    }
}

module.exports = new GoogleCalendarSetup();

if (require.main === module) {
    module.exports.run().catch(error => {
        logger.error('Google Calendar setup failed', { error: error.stack || error.message });
        process.exitCode = 1;
    });
}
