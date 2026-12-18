/**
 * @file utils/restManager.js
 * @summary Shared application utility used across commands and event handlers.
 * @description Maintained source file in the DiscordBot v2 CommonJS application.
 */

const cacheManager = require('./cacheManager');
const logger = require('./logger');

/**
 * Fetches HTTP resources and caches successful GET responses.
 */
class RestClient {
/**
 * Initializes a new instance.
 */
    constructor(cache = cacheManager, fetchImpl = globalThis.fetch) {
        this.cacheManager = cache;
        this.fetchImpl = fetchImpl;
        this.pendingRequests = new Map();
    }

    /**
     * Request an HTTP resource, reusing cached or in-flight GET responses.
     * @param {string|URL} url - Resource URL.
     * @param {object} options - Fetch options plus ttlMs and skipCache.
     * @returns {Promise<any>} Parsed response data.
     */
    async request(url, options = {}) {
        const { ttlMs = 5 * 60 * 1000, skipCache = false, ...fetchOptions } = options;
        const method = (fetchOptions.method || 'GET').toUpperCase();
        let parsedUrl;
        try {
            parsedUrl = new URL(url);
        } catch (error) {
            logger.error('Invalid REST request URL', { error: error.message });
            throw error;
        }

        if (!['http:', 'https:'].includes(parsedUrl.protocol)) {
            const error = new Error('REST requests must use HTTP or HTTPS.');
            logger.error(error.message, { protocol: parsedUrl.protocol });
            throw error;
        }

        const cacheable = method === 'GET' && Number.isFinite(ttlMs) && ttlMs > 0;
        let cacheKey = null;
        if (cacheable) {
            try {
                const requestHeaders = [...new Headers(fetchOptions.headers || {}).entries()]
                    .sort(([left], [right]) => left.localeCompare(right));
                cacheKey = this.cacheManager.cacheDataKey([
                    method,
                    parsedUrl.toString(),
                    requestHeaders
                ]);
            } catch (error) {
                logger.error('Unable to prepare REST request cache key', { error: error.message });
                throw error;
            }
        }

        if (cacheable && !skipCache) {
            const cached = this.cacheManager.cacheGet(cacheKey, 'restResponses');
            if (cached && cached.expiresAt > Date.now() && Object.hasOwn(cached, 'data')) {
                logger.debug('REST cache hit', { method, host: parsedUrl.host, path: parsedUrl.pathname });
                return cached.data;
            }
        }

        if (cacheable && this.pendingRequests.has(cacheKey)) {
            logger.debug('Reusing in-flight REST request', {
                method,
                host: parsedUrl.host,
                path: parsedUrl.pathname
            });
            return this.pendingRequests.get(cacheKey);
        }

/**
 * Implements makeRequest.
 * @returns {*|Promise<*>} Operation result.
 */
        const makeRequest = async () => {
            const safeUrl = `${parsedUrl.origin}${parsedUrl.pathname}`;
            logger.debug('REST request', {
                method,
                url: safeUrl,
                cache: cacheable && !skipCache ? 'enabled' : 'bypassed'
            });

            let response;
            try {
                response = await this.fetchImpl(parsedUrl, { ...fetchOptions, method });
            } catch (error) {
                logger.error('REST request failed before response', {
                    method,
                    url: safeUrl,
                    error: error.message
                });
                throw error;
            }

            if (!response.ok) {
                let providerMessage = '';
                try {
                    const errorBody = await response.json();
                    const message = errorBody?.error?.message || errorBody?.message;
                    if (typeof message === 'string') providerMessage = message.slice(0, 300);
                } catch {
                    providerMessage = '';
                }
                const statusText = response.statusText ? ` ${response.statusText}` : '';
                const detail = providerMessage ? `: ${providerMessage}` : '.';
                const error = new Error(`REST request failed with status ${response.status}${statusText}${detail}`);
                error.status = response.status;
                error.providerMessage = providerMessage;
                logger.error('REST request returned an error status', {
                    method,
                    url: safeUrl,
                    status: response.status,
                    ...(providerMessage ? { providerMessage } : {})
                });
                throw error;
            }

            let data;
            try {
                const contentType = response.headers?.get?.('content-type') || '';
                data = contentType.includes('json')
                    ? await response.json()
                    : await response.text();
            } catch (error) {
                logger.error('Unable to parse REST response', {
                    method,
                    url: safeUrl,
                    error: error.message
                });
                throw error;
            }

            if (cacheable) {
                this.cacheManager.cacheSet(cacheKey, {
                    expiresAt: Date.now() + ttlMs,
                    data
                }, 'restResponses');
            }

            logger.debug('REST response parsed', { method, url: safeUrl, status: response.status });
            return data;
        };

        if (!cacheable) return makeRequest();

        const pendingRequest = makeRequest();
        this.pendingRequests.set(cacheKey, pendingRequest);
        try {
            return await pendingRequest;
        } finally {
            if (this.pendingRequests.get(cacheKey) === pendingRequest) {
                this.pendingRequests.delete(cacheKey);
            }
        }
    }

    /**
     * Resolve an HTTPS redirect chain without caching the result.
     * @param {string|URL} url - HTTPS URL to resolve.
     * @returns {Promise<string>} Final URL after redirects.
     */
    async resolveUrl(url) {
        let parsedUrl;
        try {
            parsedUrl = new URL(url);
        } catch (error) {
            logger.error('Invalid URL for HTTPS resolution', { error: error.message });
            throw error;
        }

        if (parsedUrl.protocol !== 'https:') {
            const error = new Error('URL redirects must start with HTTPS.');
            logger.error(error.message, { protocol: parsedUrl.protocol });
            throw error;
        }

        logger.debug('Resolving external HTTPS URL', { host: parsedUrl.host });
        try {
            const response = await this.fetchImpl(parsedUrl, { method: 'GET', redirect: 'follow' });
            const resolvedUrl = new URL(response.url || parsedUrl.toString());
            await response.body?.cancel();
            logger.debug('External HTTPS URL resolved', {
                sourceHost: parsedUrl.host,
                destinationHost: resolvedUrl.host
            });
            return resolvedUrl.toString();
        } catch (error) {
            logger.error('External HTTPS URL resolution failed', {
                host: parsedUrl.host,
                error: error.message
            });
            throw error;
        }
    }
}

module.exports = RestClient;
