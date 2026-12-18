/**
 * @file utils/healthServer.js
 * @summary Minimal HTTP health endpoint for web-service hosting platforms.
 */

const http = require('node:http');

/**
 * Starts the HTTP health endpoint required by Render web services.
 * @param {{port?: number|string, host?: string}} options - Listener configuration.
 * @returns {Promise<import('node:http').Server>} Listening HTTP server.
 */
function startHealthServer({ port = process.env.PORT || 3000, host = '0.0.0.0' } = {}) {
    const server = http.createServer((request, response) => {
        if (request.method === 'GET' && request.url === '/healthz') {
            response.writeHead(200, { 'Content-Type': 'application/json' });
            response.end('{"status":"ok"}');
            return;
        }
        response.writeHead(404, { 'Content-Type': 'application/json' });
        response.end('{"error":"not found"}');
    });

    return new Promise((resolve, reject) => {
        server.once('error', reject);
        server.listen(Number(port), host, () => {
            server.removeListener('error', reject);
            resolve(server);
        });
    });
}

module.exports = startHealthServer;
