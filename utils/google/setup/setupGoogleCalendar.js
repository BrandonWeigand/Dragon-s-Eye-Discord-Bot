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

const credentialsPath = path.join(__dirname, '../../../credentials.json');
const tokenPath = path.join(__dirname, '../../../.google-token.json');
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
        if (!fs.existsSync(credentialsPath)) {
            const error = new Error('Download your Google OAuth Desktop app JSON and save it as credentials.json in the project root.');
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
