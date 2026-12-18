/**
 * @file utils/emojiManager.js
 * @summary Shared application utility used across commands and event handlers.
 * @description Maintained source file in the DiscordBot v2 CommonJS application.
 */

const logger = require('./logger');
const cacheManager = require('./cacheManager');
/**
 * emojiManager application class.
 */
class emojiManager {
/**
 * Initializes a new instance.
 */
    constructor () {
        this.FALLBACK_EMOJIS = ['😭', '😄', '😌', '🤓', '😎', '😤', '🤖', '😶‍🌫️', '🌏', '📸', '💿', '👋', '🌊', '✨'];
        this.emojis = cacheManager.cacheGet('emojiList', 'cacheComputedData');
        if (!Array.isArray(this.emojis) || this.emojis.length === 0) {
            this.emojis = this.generateEmojiList();
            cacheManager.cacheSet('emojiList', this.emojis, 'cacheComputedData');
        }
    }

/**
 * Executes generateEmojiList.
 * @returns {*|Promise<*>} Operation result.
 */
    generateEmojiList () {
        // Scan primary Unicode emoji blocks efficiently
        logger.stopwatchStart("Generating Emojis");
        const emojis = [];
        const emojiRegex = /\p{Extended_Pictographic}/u;
        for (let codePoint = 0x1F000; codePoint <= 0x1FAFF; codePoint++) {
            const char = String.fromCodePoint(codePoint);
            if (emojiRegex.test(char)) {
                emojis.push(char);
            }
        }
        logger.stopwatchStop("Generating Emojis");
        return(emojis.length > 0 ? emojis : this.FALLBACK_EMOJIS);
    }

/**
 * Executes getRandomEmoji.
 * @returns {*|Promise<*>} Operation result.
 */
    getRandomEmoji() {
        return(this.emojis[Math.floor(Math.random() * this.emojis.length)]);
    }

}
module.exports = new emojiManager();
