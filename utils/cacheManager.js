/**
 * @file utils/cacheManager.js
 * @summary Shared application utility used across commands and event handlers.
 * @description Maintained source file in the DiscordBot v2 CommonJS application.
 */

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const AppPaths = require('./appPaths');
const appPaths = new AppPaths();
if (!globalThis.LOGGER) globalThis.LOGGER = require('./logger');

/**
 * CacheManager application class.
 */
class CacheManager {
    /**
     * @param {string} CACHE_DIR - Root directory for cache storage
     * @param {boolean} FLUSH - Whether to flush cache on startup
     * @param {number|null} DEFAULT_TTL - Default expiration time in ms (null = never expires)
     */
    constructor(CACHE_DIR, FLUSH = false, DEFAULT_TTL = null) {
        this.CACHE_DIR = path.resolve(CACHE_DIR || appPaths.getCacheDirectory());
        this.FLUSH = FLUSH;
        this.DEFAULT_TTL = DEFAULT_TTL;
 
        process.on('exit', this.handleShutdown.bind(this, 'exit'));
        process.on('beforeExit', this.handleShutdown.bind(this, 'beforeExit'));
        process.on('SIGINT', this.handleShutdown.bind(this, 'SIGINT'));
        process.on('SIGTERM', this.handleShutdown.bind(this, 'SIGTERM'));

        if (this.FLUSH) this.cacheFlush();
        this.cacheDirCreate();
    }

    // Convert data into a string compatible with filenames
    cacheDataKey(data = {}, append = '') {
        try {
            return crypto.createHash('md5').update(JSON.stringify(data)).digest('hex') + append;
        } catch (error) {
            LOGGER.error('Unable to create cache key', { error: error.message });
            throw error;
        }
    }

    /**
     * Retrieve cached data if it exists and has not expired.
     * @param {string} fileKey - Unique cache filename
     * @param {string} category - Subdirectory category
     * @returns {any|undefined} Cached payload or undefined if missing/expired
     */
    cacheGet(fileKey = '', category = '') {
        const cachePath = path.join(this.CACHE_DIR, category, fileKey);

        try {
            const rawContent = fs.readFileSync(cachePath, 'utf8');
            let parsed;

            try {
                parsed = JSON.parse(rawContent);
            } catch {
                // Legacy/raw non-JSON file fallback
                LOGGER.debug(`🍫 Raw Cache Data Found: ${cachePath}`);
                return rawContent;
            }

            // Check if the file uses the TTL envelope format
            if (parsed && typeof parsed === 'object' && '__isCacheEnvelope' in parsed) {
                if (parsed.expiresAt !== null && Date.now() > parsed.expiresAt) {
                    LOGGER.debug(`⌛ Cache Expired: ${cachePath}`);
                    this.cacheFlush(fileKey, category); // Auto-clean stale file
                    return undefined;
                }

                LOGGER.debug(`🍫 Cache Data Found: ${cachePath}`);
                return parsed.payload;
            }

            // Fallback for older JSON files saved without an envelope
            LOGGER.debug(`🍫 Legacy Cache Data Found: ${cachePath}`);
            return parsed;
        } catch (error) {
            if (error.code === 'ENOENT') {
                LOGGER.debug(`🛒 Cache Data NOT Found: ${cachePath}`);
            } else {
                LOGGER.error(`Unable to read cache file: ${cachePath}`, { error: error.message });
            }
            return undefined;
        }
    }

    /**
     * Write data to cache with an optional Time-To-Live (TTL) in milliseconds.
     * @param {string} fileKey - Unique cache filename
     * @param {any} data - Data to serialize and cache
     * @param {string} category - Subdirectory category
     * @param {number|null} ttlMs - Expiration duration in ms (defaults to this.DEFAULT_TTL; 0 or null = never expires)
     * @returns {string|undefined} Written file path or undefined on error
     */
    cacheSet(fileKey = '', data = {}, category = '', ttlMs = this.DEFAULT_TTL) {
        const expiresAt = (typeof ttlMs === 'number' && ttlMs > 0)
            ? Date.now() + ttlMs
            : null;

        const envelope = {
            __isCacheEnvelope: true,
            createdAt: Date.now(),
            expiresAt,
            payload: data,
        };

        const cacheFilePath = path.join(this.CACHE_DIR, category, fileKey);
        const cacheDirPath = path.dirname(cacheFilePath);
        this.cacheDirCreate(cacheDirPath);

        try {
            fs.writeFileSync(cacheFilePath, JSON.stringify(envelope));
            LOGGER.debug(`🍪 Cache Written: ${cacheFilePath} (TTL: ${ttlMs ? `${ttlMs}ms` : 'none'})`);
            return cacheFilePath;
        } catch (error) {
            LOGGER.error(`🚨 Unable to write cache file: ${cacheFilePath}`, error);
            return undefined;
        }
    }

/**
 * Executes cacheFlush.
 * @returns {*|Promise<*>} Operation result.
 */
    cacheFlush(fileKey = '', category = '') {
        const cachePath = path.join(this.CACHE_DIR, category, fileKey);
        try {
            fs.rmSync(cachePath, { recursive: true, force: true });
            this.cacheDirCreate();
            LOGGER.event('🚽 Cache Flushed!: ', cachePath);
            return true;
        } catch (error) {
            LOGGER.error('💩 Cache Failed to flush: ', cachePath, error);
            return false;
        }
    }

    /**
     * Sweeps a category (or entire cache directory) and removes all expired files.
     * @param {string} category - Optional category subfolder to prune
     * @returns {number} Count of expired files removed
     */
    cachePrune(category = '') {
        const targetDir = path.join(this.CACHE_DIR, category);
        let removedCount = 0;

/**
 * Implements sweep.
 * @returns {*|Promise<*>} Operation result.
 */
        const sweep = (dir) => {
            if (!fs.existsSync(dir)) return;
            const items = fs.readdirSync(dir, { withFileTypes: true });

            for (const item of items) {
                const fullPath = path.join(dir, item.name);
                if (item.isDirectory()) {
                    sweep(fullPath);
                } else if (item.isFile()) {
                    try {
                        const parsed = JSON.parse(fs.readFileSync(fullPath, 'utf8'));
                        if (parsed?.__isCacheEnvelope && parsed.expiresAt !== null && Date.now() > parsed.expiresAt) {
                            fs.unlinkSync(fullPath);
                            removedCount++;
                        }
                    } catch (error) {
                        const log = error instanceof SyntaxError ? LOGGER.debug : LOGGER.warn;
                        log.call(LOGGER, `Unable to inspect cache file while pruning: ${fullPath}`, {
                            error: error.message
                        });
                    }
                }
            }
        };

        sweep(targetDir);
        LOGGER.info(`🧹 Pruned ${removedCount} expired cache file(s) from: ${targetDir}`);
        return removedCount;
    }

    cacheDirCreate(CACHE_DIR = `${this.CACHE_DIR}`) {
        if (!fs.existsSync(CACHE_DIR)) {
            try {
                fs.mkdirSync(CACHE_DIR, { recursive: true });
                LOGGER.debug('📂 Cache Directory Created!:', path.resolve(CACHE_DIR));
                return CACHE_DIR;
            } catch (error) {
                LOGGER.error('🚨 Unable to create Cache Directory: ', CACHE_DIR, error);
                return false;
            }
        }
    }

    /**
     * Cache directory file listings with optional TTL expiration.
     */
    cacheFileSystem(targetPath = '', filter = '.js', refresh = false, ttlMs = this.DEFAULT_TTL) {
        let fullPath = path.join(process.cwd(), targetPath);
        //console.log(`🔍 Caching File System for: ${fullPath} with filter: ${filter}`, fullPath);
        const cacheKey = this.cacheDataKey([fullPath, filter]);
        let cacheData = this.cacheGet(cacheKey, 'cacheFileSystem');

        if (!this.FLUSH && !refresh && Array.isArray(cacheData)) {
            LOGGER.debug('Found File System Cache.');
            return cacheData;
        }

/**
 * Implements walkDirectory.
 * @returns {*|Promise<*>} Operation result.
 */
        const walkDirectory = (currentDir) => {
            let entries = [];
            if (!fs.existsSync(currentDir)) return entries;

            const items = fs.readdirSync(currentDir, { withFileTypes: true });
            for (const item of items) {
                const fullPath = path.join(currentDir, item.name);
                if (item.isDirectory()) {
                    entries = entries.concat(walkDirectory(fullPath));
                } else if (item.isFile() || item.isSymbolicLink()) {
                    if (item.name.endsWith(filter)) {
                        entries.push({
                            name: item.name,
                            path: fullPath,
                            metadata: {
                                findType: 'endsWith',
                            },
                        });
                    }
                }
            }
            return entries;
        };

        LOGGER.debug(`🔨 Building fresh file cache for path: ${targetPath}, ${filter}, TTL: ${ttlMs} ms`);
        try {
            cacheData = walkDirectory(fullPath);
        } catch (error) {
            LOGGER.error(`Unable to build file cache for: ${fullPath}`, { error: error.message });
            throw error;
        }
        this.cacheSet(cacheKey, cacheData, 'cacheFileSystem', ttlMs);
        LOGGER.debug(`🥬 Built fresh file cache for: ${targetPath}, ${filter}, TTL: ${ttlMs} ms`);
        return cacheData;
    }

/**
 * Executes handleShutdown.
 * @returns {*|Promise<*>} Operation result.
 */
    handleShutdown(signal) {
        if(this.FLUSH) {
            LOGGER.info(`🛑 Process received ${signal}. Flushing cache before exit...`);
            this.cacheFlush();
        }
    }
}

module.exports = new CacheManager();
