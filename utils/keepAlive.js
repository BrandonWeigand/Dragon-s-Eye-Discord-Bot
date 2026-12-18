/**
 * @file utils/keepAlive.js
 * @summary Optional HTTP keep-alive pings for hosted deployments.
 */

const KEEP_ALIVE_INTERVAL_MS = 45_000;
const REQUEST_TIMEOUT_MS = 10_000;

/**
 * Pings a configured HTTP endpoint until stopped.
 * @param {{url?: string, intervalMs?: number, fetchImpl?: typeof fetch, logger?: object}} options
 * @returns {() => void} Stops the timer and aborts any in-flight request.
 */
function startKeepAlive({
    url = process.env.KEEP_ALIVE_URL,
    intervalMs = KEEP_ALIVE_INTERVAL_MS,
    fetchImpl = globalThis.fetch,
    logger = globalThis.LOGGER,
    schedule = setInterval,
    cancel = clearInterval
} = {}) {
    if (!url || !url.trim()) return () => {};

    const target = new URL(url);
    if (!['http:', 'https:'].includes(target.protocol)) {
        throw new Error('KEEP_ALIVE_URL must use HTTP or HTTPS.');
    }
    if (typeof fetchImpl !== 'function') {
        throw new Error('Keep-alive requires a fetch implementation.');
    }
    if (!Number.isFinite(intervalMs) || intervalMs <= 0) {
        throw new Error('Keep-alive interval must be a positive number.');
    }

    let stopped = false;
    const controllers = new Set();
    const timer = schedule(() => {
        void ping();
    }, intervalMs);
    timer.unref?.();

    async function ping() {
        if (stopped) return;

        const controller = new AbortController();
        controllers.add(controller);
        const timeout = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
        timeout.unref?.();

        try {
            const response = await fetchImpl(target, {
                method: 'GET',
                signal: controller.signal
            });
            await response.body?.cancel();
            if (!response.ok && !stopped) {
                logger.warn('Keep-alive ping returned a non-success HTTP status', {
                    host: target.host,
                    status: response.status
                });
            }
        } catch (error) {
            if (!stopped) {
                if (controller.signal.aborted || error?.name === 'AbortError') {
                    logger.warn('Keep-alive ping timed out', {
                        host: target.host,
                        timeoutMs: REQUEST_TIMEOUT_MS
                    });
                } else {
                    logger.warn('Keep-alive ping failed', {
                        host: target.host,
                        error: error?.message || String(error)
                    });
                }
            }
        } finally {
            clearTimeout(timeout);
            controllers.delete(controller);
        }
    }

    const stop = () => {
        if (stopped) return;
        stopped = true;
        cancel(timer);
        process.removeListener('SIGINT', stop);
        process.removeListener('SIGTERM', stop);
        for (const controller of controllers) controller.abort();
    };

    process.once('SIGINT', stop);
    process.once('SIGTERM', stop);
    return stop;
}

module.exports = startKeepAlive;
