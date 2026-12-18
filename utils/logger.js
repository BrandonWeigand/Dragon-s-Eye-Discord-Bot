/**
 * @file utils/logger.js
 * @summary Shared application utility used across commands and event handlers.
 * @description Maintained source file in the DiscordBot v2 CommonJS application.
 */

const fs = require('fs');
const path = require('path');
const AppPaths = require('./appPaths');
const appPaths = new AppPaths();
/**
 * Logger application class.
 */
class Logger {
/**
 * Initializes a new instance.
 */
    constructor(logFilePath = appPaths.getLogFilePath()) {
        this.LOG_LEVEL = {
            DEBUG: 0, //# Show everything (most verbose)
            INFO: 1, //# Show info (standard production/dev mix)
            EVENT: 2, //# Show events, warnings, and errors only (hides chat message debug spam)
            WARN: 3, //# Suppress all logs except warnings and errors
            ERROR: 4, //# Suppress non-error logs
            NONE: 5 //# Silence logs entirely (Production)
        };
        this.logFilePath = path.resolve(logFilePath);
        this.logFileDir = path.dirname(this.logFilePath);
        this.metaData = {};
        if (!fs.existsSync(this.logFileDir)) fs.mkdirSync(this.logFileDir, { recursive: true });


        // Read threshold from .env, default to 'INFO' if not specified
        const configuredLevel = (process.env.DEBUG_LVL || 'INFO').toUpperCase();
        const numericLevel = Number(configuredLevel);
        const hasNumericLevel = configuredLevel !== '' && Number.isInteger(numericLevel) && numericLevel >= this.LOG_LEVEL.DEBUG && numericLevel <= this.LOG_LEVEL.NONE;
        this.threshold = this.LOG_LEVEL[configuredLevel] !== undefined
            ? this.LOG_LEVEL[configuredLevel]
            : hasNumericLevel ? numericLevel : this.LOG_LEVEL.INFO;

        // Log self
        this.info(`📝 APP LOGS ENABLED: LVL ${this.threshold}`);
    }

/**
 * Executes _sanitizeUrl.
 * @returns {*|Promise<*>} Operation result.
 */
    _sanitizeUrl(value) {
        try {
            const url = new URL(value);
            url.pathname = url.pathname.replace(
                /(\/interactions\/\d+)\/[^/]+/i,
                '$1/[REDACTED]'
            );
            for (const key of [...url.searchParams.keys()]) {
                if (/token|secret|password|authorization|credential|api.?key|signature|^code$/i.test(key)) {
                    url.searchParams.set(key, '[REDACTED]');
                }
            }
            return url.toString();
        } catch {
            return '[Invalid URL]';
        }
    }

/**
 * Executes _sanitizeString.
 * @returns {*|Promise<*>} Operation result.
 */
    _sanitizeString(value) {
        const text = String(value).slice(0, 4096)
            .replace(/(Bearer\s+)[^\s,;]+/gi, '$1[REDACTED]');
        return text.replace(/https?:\/\/[^\s"'<>]+/gi, url => this._sanitizeUrl(url));
    }

/**
 * Executes _sanitize.
 * @returns {*|Promise<*>} Operation result.
 */
    _sanitize(value, depth = 5, seen = new WeakSet(), fieldName = '') {
        if (/token|secret|password|authorization|credential|api.?key|request.?body/i.test(fieldName)) {
            return '[REDACTED]';
        }
        if (value === null || value === undefined ||
            typeof value === 'string' || typeof value === 'number' ||
            typeof value === 'boolean') {
            if (typeof value === 'string') {
                return fieldName.toLowerCase() === 'url'
                    ? this._sanitizeUrl(value)
                    : this._sanitizeString(value);
            }
            return value;
        }
        if (typeof value === 'bigint') return String(value);
        if (typeof value === 'function') return `[Function ${value.name || 'anonymous'}]`;
        if (typeof value !== 'object') return String(value);
        if (seen.has(value)) return '[Circular]';
        if (depth <= 0) return '[Nested Object]';

        seen.add(value);
        if (Array.isArray(value)) {
            return value.slice(0, 100).map(item => this._sanitize(item, depth - 1, seen));
        }

        const safe = {};
        const entries = value instanceof Error
            ? [
                ...['name', 'message', 'stack', 'code', 'status', 'method', 'url'].map(key =>
                    [key, value[key]]
                ).filter(([, item]) => item !== undefined),
                ...Object.entries(value)
            ]
            : Object.entries(value);
        for (const [key, item] of entries) {
            try {
                safe[key] = this._sanitize(item, depth - 1, seen, key);
            } catch {
                safe[key] = '[Unserializable]';
            }
        }
        return safe;
    }

/**
 * Executes _write.
 * @returns {*|Promise<*>} Operation result.
 */
    _write(level, message, ...meta) {
        const levelPriority = this.LOG_LEVEL[level] !== undefined ? this.LOG_LEVEL[level] : 1;

        // Skip logging if the message level is below the configured threshold
        if (levelPriority < this.threshold) {
            return;
        }

        const timestamp = new Date().toISOString();
        const cleanMeta = this._sanitize(meta);
        const metaString = cleanMeta.length ? ` | ${JSON.stringify(cleanMeta)}` : '';
        const logLine = `[${timestamp}] [${level.padEnd(5)}] ${message}`;
        const consoleMeta = cleanMeta.length ? [JSON.stringify(cleanMeta)] : [];

        switch (level) {
            case 'ERROR':
                console.error(`\x1b[31m${logLine}\x1b[0m`, ...consoleMeta); // Red
                break;
            case 'WARN':
                console.warn(`\x1b[33m${logLine}\x1b[0m`, ...consoleMeta); // Yellow
                break;
            case 'EVENT':
                console.log(`\x1b[36m${logLine}\x1b[0m`, ...consoleMeta);   // Cyan
                break;
            case 'DEBUG':
                console.log(`\x1b[35m${logLine}\x1b[0m`, ...consoleMeta);   // Magenta
                break;
            default:
                console.log(`\x1b[32m${logLine}\x1b[0m`, ...consoleMeta);   // Green for INFO
        }

        fs.appendFile(this.logFilePath, `[${new Date().toISOString()}] [${level}] ${message}${metaString}\n`, (err) => {
            if (err) console.error('Failed to write log file:', err);
        });
    }

/**
 * Executes stopwatchStart.
 * @returns {*|Promise<*>} Operation result.
 */
    stopwatchStart(label, ...message) {
        this.debug(label, [...["⌚ Stopwatch Started:"], ...message].join(" "));
        console.time(label);
    }

/**
 * Executes stopwatchStop.
 * @returns {*|Promise<*>} Operation result.
 */
    stopwatchStop(label, ...message) {
        console.timeEnd(label);
        this.debug(label, [...["⌚ Stopwatch Stopped:"], ...message].join(" "));
    }

/**
 * Executes info.
 * @returns {*|Promise<*>} Operation result.
 */
    info(msg, ...meta) { this._write('INFO', msg, ...meta); }
/**
 * Executes warn.
 * @returns {*|Promise<*>} Operation result.
 */
    warn(msg, ...meta) { this._write('WARN', msg, ...meta); }
/**
 * Executes error.
 * @returns {*|Promise<*>} Operation result.
 */
    error(msg, ...meta) { this._write('ERROR', msg, ...meta); }
/**
 * Executes debug.
 * @returns {*|Promise<*>} Operation result.
 */
    debug(msg, ...meta) { this._write('DEBUG', msg, ...meta); }
/**
 * Executes event.
 * @returns {*|Promise<*>} Operation result.
 */
    event(msg, ...meta) { this._write('EVENT', msg, ...meta); }

/**
 * Executes logServerInfo.
 * @returns {*|Promise<*>} Operation result.
 */
    logServerInfo() {    
        const os = require('node:os')
        const memoryUsage = process.memoryUsage();
        const totalMem = os.totalmem();
        const freeMem = os.freemem();
        //const port = process.env.PORT || 3000;

        this.metaData = {...this.metaData, ...{
            nodeVersion: process.version,
            platform: `${os.type()} ${os.release()} (${os.arch()})`,
            cpuCores: os.cpus().length,
            uptimeHours: (process.uptime() / 3600).toFixed(2),
            pid: process.pid,
            memoryRssMb: Math.round(memoryUsage.rss / 1024 / 1024),
            systemFreeMemoryPct: ((freeMem / totalMem) * 100).toFixed(1) + '%',
            //localUrl: `http://localhost:${port}`
        }};

        this.event('🖥️ Node.js Server Environment Diagnostics', JSON.stringify(this.metaData));
    }
}

module.exports = new Logger();
