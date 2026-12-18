/**
 * @file utils/google/maps.js
 * @summary Google integration utility for OAuth, Maps, Calendar, or Sheets features.
 * @description Maintained source file in the DiscordBot v2 CommonJS application.
 */

/**
 * GoogleMaps application class.
 */
class GoogleMaps {
/**
 * Executes decodeValue.
 * @returns {*|Promise<*>} Operation result.
 */
    decodeValue(value) {
        try {
            return decodeURIComponent(value.replace(/\+/g, ' '));
        } catch {
            return value.replace(/\+/g, ' ');
        }
    }

/**
 * Executes validCoordinates.
 * @returns {*|Promise<*>} Operation result.
 */
    validCoordinates(latitude, longitude) {
        return Number.isFinite(latitude) && Number.isFinite(longitude) &&
            latitude >= -90 && latitude <= 90 && longitude >= -180 && longitude <= 180;
    }

/**
 * Executes coordinatesFromText.
 * @returns {*|Promise<*>} Operation result.
 */
    coordinatesFromText(text) {
        const patterns = [
            /@(-?\d+(?:\.\d+)?),\s*(-?\d+(?:\.\d+)?)/,
            /!3d(-?\d+(?:\.\d+)?)!4d(-?\d+(?:\.\d+)?)/,
            /(?:^|[\s(])(-?\d{1,2}\.\d+)\s*,\s*(-?\d{1,3}\.\d+)(?:$|[\s)])/,
            /(?:^|[?&](?:q|query|ll|center)=)(-?\d+(?:\.\d+)?)(?:,|%2c|\s)(-?\d+(?:\.\d+)?)/i
        ];

        for (const pattern of patterns) {
            const match = text.match(pattern);
            if (!match) continue;
            const latitude = Number(match[1]);
            const longitude = Number(match[2]);
            if (this.validCoordinates(latitude, longitude)) return { latitude, longitude };
        }
        return null;
    }

/**
 * Executes isGoogleMapsHost.
 * @returns {*|Promise<*>} Operation result.
 */
    isGoogleMapsHost(hostname) {
        return hostname === 'maps.app.goo.gl' || hostname === 'goo.gl' ||
            hostname === 'google.com' || hostname.endsWith('.google.com');
    }

/**
 * Executes getPlaceName.
 * @returns {*|Promise<*>} Operation result.
 */
    getPlaceName(url) {
        const pathMatch = url.pathname.match(/\/maps\/(?:place|search)\/([^/]+)/i);
        if (pathMatch) return this.decodeValue(pathMatch[1]);

        for (const key of ['query', 'q']) {
            const value = url.searchParams.get(key);
            if (value && !this.coordinatesFromText(value)) return value;
        }
        return '';
    }

/**
 * Executes parseLocation.
 * @returns {*|Promise<*>} Operation result.
 */
    parseLocation(value = '') {
        const text = String(value).trim();
        const urlMatch = text.match(/https?:\/\/[^\s<>]+/i);
        let mapsUrl = null;
        let url = null;

        if (urlMatch) {
            try {
                const parsedUrl = new URL(urlMatch[0].replace(/[),.;]+$/, ''));
                if (parsedUrl.protocol === 'https:' && this.isGoogleMapsHost(parsedUrl.hostname)) {
                    url = parsedUrl;
                    mapsUrl = parsedUrl.toString();
                }
            } catch {
                // Treat malformed links as plain location text.
            }
        }

        const decodedText = this.decodeValue(text);
        const coordinates = this.coordinatesFromText(decodedText) ||
            (url && this.coordinatesFromText(this.decodeValue(url.toString())));
        const textName = urlMatch
            ? text.replace(urlMatch[0], '').replace(/[\s,|–—-]+$/, '').trim()
            : '';
        const name = textName || (url ? this.getPlaceName(url) : '') || text;

        return {
            name: name || 'Unknown location',
            latitude: coordinates?.latitude ?? null,
            longitude: coordinates?.longitude ?? null,
            googleMapsUrl: mapsUrl
        };
    }
}

module.exports = new GoogleMaps();
