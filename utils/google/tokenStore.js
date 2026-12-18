/**
 * @file utils/google/tokenStore.js
 * @summary Encrypts and persists per-server Google OAuth refresh tokens.
 */

const fs = require('node:fs');
const path = require('node:path');
const {
    createCipheriv,
    createDecipheriv,
    createHash,
    randomBytes,
    randomUUID
} = require('node:crypto');
const { getGoogleGuildTokenPath } = require('./authPaths');

function getEncryptionKey(env) {
    const clientSecret = env.GOOGLE_OAUTH_CLIENT_SECRET?.trim();
    if (!clientSecret) {
        throw new Error('GOOGLE_OAUTH_CLIENT_SECRET is required to encrypt per-server Google tokens.');
    }
    return createHash('sha256')
        .update('discord-bot-google-guild-token-v1\0')
        .update(clientSecret)
        .digest();
}

function readGuildTokens(env, guildId) {
    const tokenPath = getGoogleGuildTokenPath(env, guildId);
    const stored = JSON.parse(fs.readFileSync(tokenPath, 'utf8'));
    if (stored.version !== 1 ||
        typeof stored.iv !== 'string' ||
        typeof stored.tag !== 'string' ||
        typeof stored.ciphertext !== 'string') {
        throw new Error('Stored Google token file is invalid or uses an unsupported format.');
    }
    const decipher = createDecipheriv(
        'aes-256-gcm',
        getEncryptionKey(env),
        Buffer.from(stored.iv, 'base64')
    );
    decipher.setAuthTag(Buffer.from(stored.tag, 'base64'));
    const plaintext = Buffer.concat([
        decipher.update(Buffer.from(stored.ciphertext, 'base64')),
        decipher.final()
    ]).toString('utf8');
    return JSON.parse(plaintext);
}

function writeGuildTokens(env, guildId, tokens) {
    const tokenPath = getGoogleGuildTokenPath(env, guildId);
    const directory = path.dirname(tokenPath);
    const temporaryPath = `${tokenPath}.${process.pid}.${randomUUID()}.tmp`;
    const iv = randomBytes(12);
    const cipher = createCipheriv('aes-256-gcm', getEncryptionKey(env), iv);
    const ciphertext = Buffer.concat([
        cipher.update(JSON.stringify(tokens), 'utf8'),
        cipher.final()
    ]);
    const stored = {
        version: 1,
        iv: iv.toString('base64'),
        tag: cipher.getAuthTag().toString('base64'),
        ciphertext: ciphertext.toString('base64')
    };

    fs.mkdirSync(directory, { recursive: true, mode: 0o700 });
    try {
        fs.writeFileSync(temporaryPath, JSON.stringify(stored, null, 2), {
            encoding: 'utf8',
            mode: 0o600,
            flag: 'wx'
        });
        fs.renameSync(temporaryPath, tokenPath);
    } finally {
        if (fs.existsSync(temporaryPath)) fs.rmSync(temporaryPath, { force: true });
    }
}

module.exports = {
    readGuildTokens,
    writeGuildTokens
};
