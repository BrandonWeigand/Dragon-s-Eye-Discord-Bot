/**
 * @file projects/meetup/meetup.discord-command.js
 * @summary Discord slash-command module with `data` and `execute` exports for the bot loader.
 * @description Maintained source file in the DiscordBot v2 CommonJS application.
 */

const {
    ActionRowBuilder,
    ButtonBuilder,
    ButtonStyle,
    ChannelType,
    EmbedBuilder,
    MessageFlags,
    SlashCommandBuilder
} = require('discord.js');
const RestClient = require('../../utils/restManager');
const meetupStore = require('./MeetupStore');
const meetupConfig = require('./MeetupConfigStore');
const googleMaps = require('../../utils/google/maps');
const googleCalendar = require('../../utils/google/calendar');
const logger = require('../../utils/logger');

const restClient = new RestClient();
const recurringLookAheadDays = 90;
const maxRecurringMeetupPosts = 20;
let nominatimQueue = Promise.resolve();
let lastNominatimRequestAt = 0;
const weatherCodeDescriptions = {
    0: 'Clear sky', 1: 'Mainly clear', 2: 'Partly cloudy', 3: 'Overcast',
    45: 'Fog', 48: 'Freezing fog', 51: 'Light drizzle', 53: 'Drizzle', 55: 'Heavy drizzle',
    56: 'Freezing drizzle', 57: 'Heavy freezing drizzle', 61: 'Light rain', 63: 'Rain', 65: 'Heavy rain',
    66: 'Freezing rain', 67: 'Heavy freezing rain', 71: 'Light snow', 73: 'Snow', 75: 'Heavy snow',
    77: 'Snow grains', 80: 'Light showers', 81: 'Rain showers', 82: 'Heavy showers',
    85: 'Snow showers', 86: 'Heavy snow showers', 95: 'Thunderstorm', 96: 'Thunderstorm with hail', 99: 'Severe thunderstorm with hail'
};

/**
 * Implements formatLocation.
 * @returns {*} Operation result.
 */
function formatLocation(location) {
    return [location.name, location.admin1, location.country].filter(Boolean).join(', ');
}

/**
 * Implements formatAttendees.
 * @returns {*} Operation result.
 */
function formatAttendees(userIds) {
    if (userIds.length === 0) return 'None yet';
    const names = userIds.slice(0, 20).map(userId => `<@${userId}>`);
    if (userIds.length > names.length) names.push(`and ${userIds.length - names.length} more`);
    return names.join(', ');
}

/**
 * Implements getForecastDates.
 * @returns {*} Operation result.
 */
function getForecastDates(meetup) {
    const toUtcDate = date => new Date(`${date}T00:00:00.000Z`);
    const lastDate = toUtcDate(meetup.endDate || meetup.date);
    if (meetup.allDay) lastDate.setUTCDate(lastDate.getUTCDate() - 1);

    const dates = [];
    for (let date = toUtcDate(meetup.date); date <= lastDate && dates.length < 16; date.setUTCDate(date.getUTCDate() + 1)) {
        dates.push(date.toISOString().slice(0, 10));
    }
    return dates.length ? dates : [meetup.date];
}

/**
 * Implements getWeatherForecast.
 * @returns {*} Operation result.
 */
async function getWeatherForecast(meetup, refresh = false, units = 'imperial', request = restClient.request.bind(restClient)) {
    const startedAt = Date.now();
    logger.debug('Meetup weather lookup started', {
        meetupId: meetup.id,
        date: meetup.date,
        endDate: meetup.endDate,
        allDay: Boolean(meetup.allDay),
        refresh,
        coordinatesAvailable: Number.isFinite(meetup.latitude) && Number.isFinite(meetup.longitude)
    });
    if (!meetup.allDay && !/^\d{2}:\d{2}$/.test(meetup.time)) {
        logger.warn('Meetup weather lookup skipped because event time is invalid', { meetupId: meetup.id, time: meetup.time });
        return { summary: 'Forecast unavailable for this event.' };
    }

    try {
        let latitude = meetup.latitude;
        let longitude = meetup.longitude;
        let locationSource = Number.isFinite(latitude) && Number.isFinite(longitude) ? 'event-metadata' : 'unresolved';
        if (!Number.isFinite(latitude) || !Number.isFinite(longitude)) {
            let parsedLocation = googleMaps.parseLocation(meetup.location?.name || '');
            const mapsUrl = meetup.location?.googleMapsUrl || parsedLocation.googleMapsUrl;
            latitude = parsedLocation.latitude;
            longitude = parsedLocation.longitude;

            if ((!Number.isFinite(latitude) || !Number.isFinite(longitude)) && mapsUrl) {
                try {
                    const mapsHost = new URL(mapsUrl).hostname;
                    if (googleMaps.isGoogleMapsHost(mapsHost)) {
                        const resolvedLocation = googleMaps.parseLocation(await restClient.resolveUrl(mapsUrl));
                        if (Number.isFinite(resolvedLocation.latitude) && Number.isFinite(resolvedLocation.longitude)) {
                            parsedLocation = resolvedLocation;
                            latitude = resolvedLocation.latitude;
                            longitude = resolvedLocation.longitude;
                            locationSource = 'google-maps-link';
                        }
                    }
                } catch (error) {
                    logger.warn('Unable to resolve Google Maps location link', { eventId: meetup.id, error: error.message });
                }
            }

            if (!Number.isFinite(latitude) || !Number.isFinite(longitude)) {
                const query = parsedLocation.name || meetup.location?.name || '';
                const location = await resolveForecastLocation(query);
                if (!location) {
                    logger.warn('Meetup weather location could not be geocoded', { meetupId: meetup.id, queryLength: query.length });
                    return { summary: 'Forecast unavailable: this updated location could not be found.' };
                }
                latitude = Number(location.latitude);
                longitude = Number(location.longitude);
                locationSource = 'geocoder';
            }
        }
        logger.debug('Meetup weather location resolved', { meetupId: meetup.id, locationSource });

        const eventDates = getForecastDates(meetup);
        const useDailyForecast = meetup.allDay || eventDates.length > 1;
        const url = new URL('https://api.open-meteo.com/v1/forecast');
        url.searchParams.set('latitude', String(latitude));
        url.searchParams.set('longitude', String(longitude));
        if (useDailyForecast) {
            url.searchParams.set('daily', 'weather_code,temperature_2m_max,temperature_2m_min,precipitation_probability_max,wind_speed_10m_max');
        } else {
            url.searchParams.set('hourly', 'temperature_2m,apparent_temperature,precipitation_probability,weather_code,wind_speed_10m');
        }
        url.searchParams.set('timezone', meetup.timeZone || 'auto');
        url.searchParams.set('forecast_days', '16');
        url.searchParams.set('temperature_unit', units === 'metric' ? 'celsius' : 'fahrenheit');
        url.searchParams.set('wind_speed_unit', units === 'metric' ? 'kmh' : 'mph');

        const forecast = await request(url.toString(), {
            ttlMs: 30 * 60 * 1000,
            skipCache: refresh,
            headers: { Accept: 'application/json' }
        });

        if (useDailyForecast) {
            const daily = forecast.daily;
            const firstForecastDate = daily?.time?.[0];
            const lastForecastDate = daily?.time?.at(-1);
            const temperatureUnit = forecast.daily_units?.temperature_2m_max || '°F';
            const windUnit = forecast.daily_units?.wind_speed_10m_max || 'mph';
            const summaries = eventDates.map(date => {
                const index = daily?.time?.indexOf(date) ?? -1;
                if (index < 0) {
                    if (firstForecastDate && date < firstForecastDate) {
                        return `${date}: before the available forecast range (${firstForecastDate} to ${lastForecastDate}).`;
                    }
                    if (lastForecastDate && date > lastForecastDate) {
                        return `${date}: beyond current forecast coverage, which extends through ${lastForecastDate} (16-day forecast window).`;
                    }
                    return `${date}: no daily forecast data was returned for this date.`;
                }
                const code = daily.weather_code?.[index];
                const low = daily.temperature_2m_min?.[index];
                const high = daily.temperature_2m_max?.[index];
                const precipitation = daily.precipitation_probability_max?.[index];
                const wind = daily.wind_speed_10m_max?.[index];
                const details = [
                    weatherCodeDescriptions[code] || 'Conditions unavailable',
                    low == null || high == null ? null : `${Math.round(low)}–${Math.round(high)}${temperatureUnit}`,
                    precipitation == null ? null : `${Math.round(precipitation)}% precipitation chance`,
                    wind == null ? null : `wind up to ${Math.round(wind)} ${windUnit}`
                ].filter(Boolean);
                return `${date}: ${details.join(' · ')}`;
            });
            const startDate = Date.parse(`${meetup.date}T00:00:00Z`);
            const endDate = Date.parse(`${meetup.endDate || meetup.date}T00:00:00Z`);
            const totalDays = Math.max(1, Math.round((endDate - startDate) / 86_400_000) + (meetup.allDay ? 0 : 1));
            if (totalDays > eventDates.length) summaries.push(`Showing ${eventDates.length} of ${totalDays} event days.`);
            const visibleSummaries = summaries.length > 8
                ? [...summaries.slice(0, 7), `Plus ${summaries.length - 7} more event days.`]
                : summaries;
            logger.info('Meetup daily weather forecast ready', { meetupId: meetup.id, requestedDays: totalDays, forecastDays: eventDates.length, elapsedMs: Date.now() - startedAt });
            return { summary: visibleSummaries.join('\n') };
        }

        const hourly = forecast.hourly;
        const eventHour = `${meetup.date}T${meetup.time.slice(0, 2)}:00`;
        const index = hourly?.time?.findIndex(time => time === eventHour) ?? -1;
        if (index < 0) {
            const firstForecastDate = hourly?.time?.[0]?.slice(0, 10);
            const lastForecastDate = hourly?.time?.at(-1)?.slice(0, 10);
            logger.info('Meetup hourly forecast time is outside returned forecast coverage', {
                meetupId: meetup.id,
                date: meetup.date,
                time: meetup.time,
                firstForecastDate,
                lastForecastDate
            });
            if (lastForecastDate && meetup.date > lastForecastDate) {
                return {
                    summary: `The event is on ${meetup.date}, beyond current forecast coverage (through ${lastForecastDate}, 16-day forecast window). Try refreshing closer to the event.`
                };
            }
            if (firstForecastDate && meetup.date < firstForecastDate) {
                return {
                    summary: `The event date ${meetup.date} is before the available forecast range (${firstForecastDate} to ${lastForecastDate}).`
                };
            }
            return { summary: `No hourly forecast data was returned for ${meetup.date} at ${meetup.time}.` };
        }

        const temperature = hourly.temperature_2m?.[index];
        const feelsLike = hourly.apparent_temperature?.[index];
        const precipitation = hourly.precipitation_probability?.[index];
        const wind = hourly.wind_speed_10m?.[index];
        const code = hourly.weather_code?.[index];
        const temperatureUnit = forecast.hourly_units?.temperature_2m || '°F';
        const windUnit = forecast.hourly_units?.wind_speed_10m || 'mph';
        const conditions = [
            weatherCodeDescriptions[code] || 'Conditions unavailable',
            temperature == null ? null : `${Math.round(temperature)}${temperatureUnit}`,
            feelsLike == null ? null : `feels like ${Math.round(feelsLike)}${temperatureUnit}`,
            precipitation == null ? null : `${Math.round(precipitation)}% precipitation chance`,
            wind == null ? null : `wind ${Math.round(wind)} ${windUnit}`
        ].filter(Boolean);
        logger.info('Meetup hourly weather forecast ready', { meetupId: meetup.id, date: meetup.date, elapsedMs: Date.now() - startedAt });
        return { summary: conditions.join(' · ') };
    } catch (error) {
        logger.warn('Meetup weather forecast lookup failed', { meetupId: meetup.id, status: error.status, elapsedMs: Date.now() - startedAt, error: error.message });
        return {
            summary: error.status
                ? 'The weather service returned an error while fetching the forecast. Please try again later.'
                : 'The weather service could not be reached to fetch the forecast. Please try again later.'
        };
    }
}

/**
 * Implements buildEmbed.
 * @returns {*} Operation result.
 */
function buildEmbed(meetup) {
    const goingCount = meetup.rsvps.going.length;
    const notGoingCount = meetup.rsvps.notGoing.length;
    const maybeCount = meetup.rsvps.maybe?.length || 0;
    const mapUrl = Number.isFinite(meetup.latitude) && Number.isFinite(meetup.longitude)
        ? `https://www.openstreetmap.org/?mlat=${meetup.latitude}&mlon=${meetup.longitude}#map=14/${meetup.latitude}/${meetup.longitude}`
        : `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(meetup.location.name)}`;
    let when;
    if (meetup.allDay) {
        const finalDay = new Date(`${meetup.endDate || meetup.date}T00:00:00Z`);
        finalDay.setUTCDate(finalDay.getUTCDate() - 1);
        const lastDate = finalDay.toISOString().slice(0, 10);
        when = lastDate === meetup.date
            ? `All day · ${meetup.date} (${meetup.timeZone})`
            : `All day · ${meetup.date} to ${lastDate} (${meetup.timeZone})`;
    } else if (meetup.endTime && meetup.endDate && meetup.endDate !== meetup.date) {
        when = `${meetup.date} ${meetup.time} to ${meetup.endDate} ${meetup.endTime} (${meetup.timeZone})`;
    } else {
        when = meetup.endTime
            ? `${meetup.date} at ${meetup.time}–${meetup.endTime} (${meetup.timeZone})`
            : `${meetup.date} at ${meetup.time} (${meetup.timeZone})`;
    }
    const statusText = meetup.status === 'cancelled' ? 'This event was cancelled in Google Calendar. ' : '';

    const embed = new EmbedBuilder()
        .setColor(0x287d8e)
        .setTitle(`${meetup.icon ? `${meetup.icon} ` : ''}${meetup.name}`.slice(0, 256))
        .setDescription(`${statusText}${meetup.description || 'No description provided.'}`.slice(0, 4000))
        .addFields(
            { name: 'When', value: when.slice(0, 1024), inline: true },
            { name: 'Where', value: formatLocation(meetup.location).slice(0, 1024), inline: true },
            { name: `Going · ${goingCount}`, value: formatAttendees(meetup.rsvps.going), inline: false },
            { name: `Can't attend · ${notGoingCount}`, value: formatAttendees(meetup.rsvps.notGoing), inline: true },
            { name: `Maybe · ${maybeCount}`, value: formatAttendees(meetup.rsvps.maybe || []), inline: true },
            { name: 'Created by', value: `<@${meetup.creatorId}>`, inline: true }
        );

    if (meetup.weather?.summary) {
        embed.addFields({ name: 'Weather at event time', value: meetup.weather.summary.slice(0, 1024), inline: false });
    }

    return embed
        .setFooter({ text: 'Forecast: Open-Meteo. RSVP with the buttons below; event times are local.' })
        .data;
}

/**
 * Keeps reusable Meetup command helpers grouped behind a class instance.
 */
class MeetupCommandHelpers {
    calendarNotFoundMessage(guildId) {
        const identity = googleCalendar.getAuthIdentity(guildId);
        const advice = identity.source === 'service_account'
            ? `The active identity is the host service account \`${identity.email}\`. Share the source Calendar with it using "Make changes to events", or ask the server owner to run \`/admin google-auth action:connect\` and sign in with an account that can edit the Calendar.`
            : 'Ensure the active Google account can edit the source Calendar. The server owner can check `/admin google-auth action:status` or connect an account with `/admin google-auth action:connect`.';
        return `Google Calendar could not find or access this event. Verify the event link. ${advice}`;
    }

/**
 * Executes getWeatherForecast.
 * @returns {*|Promise<*>} Operation result.
 */
    getWeatherForecast(meetup, refresh, units, request) {
        return getWeatherForecast(meetup, refresh, units, request);
    }

    /**
     * Build the RSVP, refresh, map, and Calendar controls for a meetup.
     * @param {object} meetup - Meetup state used to construct component IDs and labels.
     * @returns {ActionRowBuilder[]}
     */
    buildComponents(meetup) {
        const rsvpButtons = [
            new ButtonBuilder()
                .setCustomId(`meetup:rsvp:${meetup.id}:going`)
                .setLabel(`Going (${meetup.rsvps.going.length})`)
                .setStyle(ButtonStyle.Success)
                .setDisabled(meetup.status === 'cancelled'),
            new ButtonBuilder()
                .setCustomId(`meetup:rsvp:${meetup.id}:notGoing`)
                .setLabel(`Can't attend (${meetup.rsvps.notGoing.length})`)
                .setStyle(ButtonStyle.Secondary)
                .setDisabled(meetup.status === 'cancelled'),
            new ButtonBuilder()
                .setCustomId(`meetup:rsvp:${meetup.id}:maybe`)
                .setLabel(`Maybe (${meetup.rsvps.maybe?.length || 0})`)
                .setStyle(ButtonStyle.Primary)
                .setDisabled(meetup.status === 'cancelled')
        ];
        const actions = [
            new ButtonBuilder()
                .setCustomId(`meetup:refresh:${meetup.id}`)
                .setLabel('Refresh')
                .setStyle(ButtonStyle.Primary),
            new ButtonBuilder()
                .setLabel('Open map')
                .setStyle(ButtonStyle.Link)
                .setURL(Number.isFinite(meetup.latitude) && Number.isFinite(meetup.longitude)
                    ? `https://www.openstreetmap.org/?mlat=${meetup.latitude}&mlon=${meetup.longitude}#map=14/${meetup.latitude}/${meetup.longitude}`
                    : `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(meetup.location.name)}`)
        ];

        if (meetup.calendarUrl) {
            actions.push(new ButtonBuilder()
                .setLabel('Open Calendar')
                .setStyle(ButtonStyle.Link)
                .setURL(meetup.calendarUrl));
        }

        return [
            new ActionRowBuilder().addComponents(rsvpButtons),
            new ActionRowBuilder().addComponents(actions)
        ];
    }

    /**
     * Parse a Calendar event link, using the guild calendar when the link omits one.
     * @param {string} value - Calendar event URL.
     * @param {string} defaultCalendarId - Guild-specific fallback Calendar ID.
     * @returns {{eventId: string, calendarId: string, url: string}}
     */
    parseMeetupEventReference(value, defaultCalendarId) {
        try {
            return googleCalendar.parseEventReference(value);
        } catch (originalError) {
            if (!defaultCalendarId) throw originalError;
            let url;
            try {
                url = new URL(value);
            } catch {
                throw originalError;
            }
            if (url.protocol !== 'https:' || url.hostname !== 'calendar.google.com' || !url.pathname.includes('/event')) {
                throw originalError;
            }
            const encoded = url.searchParams.get('tmeid') || url.searchParams.get('eid');
            if (!encoded) throw originalError;
            const decoded = googleCalendar.decodeEventReference(encoded);
            const separator = decoded.indexOf(' ');
            const eventId = separator < 0 ? decoded : decoded.slice(0, separator);
            const calendarId = url.searchParams.get('tmsrc') || (separator < 0 ? '' : decoded.slice(separator + 1)) || defaultCalendarId;
            if (!eventId || !calendarId) throw originalError;
            return { eventId, calendarId, url: url.toString() };
        }
    }

    /**
     * Parse current and legacy RSVP component ID formats.
     * @param {string} customId - Discord component custom ID.
     * @returns {{action: string, meetupId: string, response: string|undefined}}
     */
    parseMeetupComponentId(customId) {
        const [, action, thirdPart, fourthPart] = customId.split(':');
        const legacyRsvpOrder = action === 'rsvp' && ['going', 'notGoing', 'maybe'].includes(thirdPart);
        return {
            action,
            meetupId: action === 'rsvp' && legacyRsvpOrder ? fourthPart : thirdPart,
            response: action === 'rsvp' ? (legacyRsvpOrder ? thirdPart : fourthPart) : undefined
        };
    }
}

const meetupCommandHelpers = new MeetupCommandHelpers();

/**
 * Implements searchLocations.
 * @returns {*} Operation result.
 */
async function searchLocations(query) {
    const startedAt = Date.now();
    const url = new URL('https://geocoding-api.open-meteo.com/v1/search');
    url.searchParams.set('name', query);
    url.searchParams.set('count', '25');
    url.searchParams.set('language', 'en');
    url.searchParams.set('format', 'json');
    try {
        logger.debug('Location search started', { queryLength: query.length });
        const result = await restClient.request(url.toString(), {
            ttlMs: 60 * 60 * 1000,
            headers: { Accept: 'application/json' }
        });
        const locations = result.results || [];
        logger.debug('Location search completed', { queryLength: query.length, resultCount: locations.length, elapsedMs: Date.now() - startedAt });
        return locations;
    } catch (error) {
        logger.warn('Location search failed', { queryLength: query.length, status: error.status, error: error.message });
        throw error;
    }
}

/**
 * Implements resolveForecastLocation.
 * @returns {*} Operation result.
 */
async function resolveForecastLocation(name) {
    const parts = name.split(',').map(part => part.trim()).filter(Boolean);
    const queries = [...new Set([
        name.trim(),
        parts.slice(1).join(', '),
        parts.slice(1, -1).join(', '),
        parts.slice(0, -1).join(', '),
        parts[1],
        parts.slice(-2).join(', '),
        parts[0]
    ].filter(Boolean))];
    let bestOpenMeteoMatch;

    for (const [candidateIndex, query] of queries.entries()) {
        const locations = await searchLocations(query);
        if (locations.length) {
            const exactMatch = locations.find(location =>
                formatLocation(location).toLowerCase() === query.toLowerCase() ||
                location.name?.toLowerCase() === query.toLowerCase()
            );
            if (exactMatch) {
                logger.info('Forecast location resolved by Open-Meteo', { candidateIndex, queryLength: query.length, resultCount: locations.length });
                return exactMatch;
            }
            if (!bestOpenMeteoMatch) bestOpenMeteoMatch = locations[0];
        }
        logger.debug('Forecast location candidate had no matches', { candidateIndex, queryLength: query.length });
    }

    for (const candidate of getNominatimCandidates(name)) {
        const location = await searchNominatimLocation(candidate);
        if (location) {
            logger.info('Forecast location resolved by Nominatim', {
                candidateType: candidate.type,
                queryLength: candidate.queryLength
            });
            return location;
        }
    }

    if (bestOpenMeteoMatch) {
        logger.info('Using broader Open-Meteo forecast location fallback', { originalQueryLength: name.length });
        return bestOpenMeteoMatch;
    }

    logger.warn('No forecast location candidates matched', { candidateCount: queries.length, originalQueryLength: name.length });
    return undefined;
}

/**
 * Implements getNominatimCandidates.
 * @returns {*} Operation result.
 */
function getNominatimCandidates(name) {
    const parts = name.split(',').map(part => part.trim()).filter(Boolean);
    const candidates = [{ type: 'freeform-full', parameters: { q: name } }];

    for (let start = 1; start < Math.min(parts.length, 4); start++) {
        candidates.push({ type: `freeform-without-prefix-${start}`, parameters: { q: parts.slice(start).join(', ') } });
    }
    if (parts.length >= 3) {
        candidates.push({
            type: 'structured-city-state-country',
            parameters: {
                city: parts[parts.length - 3],
                state: parts[parts.length - 2],
                country: parts[parts.length - 1]
            }
        });
    }
    if (parts.length >= 2) {
        candidates.push({ type: 'freeform-city-region', parameters: { q: parts.slice(-2).join(', ') } });
    }

    const unique = new Map();
    for (const candidate of candidates) {
        const entries = Object.entries(candidate.parameters).sort(([left], [right]) => left.localeCompare(right));
        const key = entries.map(([name, value]) => `${name}=${value}`).join('&');
        if (!unique.has(key) && entries.some(([, value]) => value)) {
            unique.set(key, { ...candidate, queryLength: entries.reduce((length, [, value]) => length + value.length, 0) });
        }
    }
    return [...unique.values()];
}

/**
 * Implements searchNominatimLocation.
 * @returns {*} Operation result.
 */
async function searchNominatimLocation(candidate) {
/**
 * Implements runSearch.
 * @returns {*|Promise<*>} Operation result.
 */
    const runSearch = async () => {
        const delayMs = Math.max(0, 1100 - (Date.now() - lastNominatimRequestAt));
        if (delayMs) await new Promise(resolve => setTimeout(resolve, delayMs));
        lastNominatimRequestAt = Date.now();

        const url = new URL('https://nominatim.openstreetmap.org/search');
        url.searchParams.set('format', 'jsonv2');
        url.searchParams.set('addressdetails', '1');
        for (const [parameter, value] of Object.entries(candidate.parameters)) {
            url.searchParams.set(parameter, value);
        }
        url.searchParams.set('limit', '5');
        const userAgent = `DiscordBotMeetup/1.0${process.env.WEATHER_CONTACT ? ` (${process.env.WEATHER_CONTACT})` : ''}`;
        const results = await restClient.request(url.toString(), {
            ttlMs: 24 * 60 * 60 * 1000,
            headers: { Accept: 'application/json', 'User-Agent': userAgent }
        });
        logger.debug('Nominatim location search completed', {
            candidateType: candidate.type,
            queryLength: candidate.queryLength,
            resultCount: results.length
        });
        const result = results[0];
        if (!result) return undefined;

        const latitude = Number(result.lat);
        const longitude = Number(result.lon);
        if (!Number.isFinite(latitude) || !Number.isFinite(longitude)) return undefined;
        const fallbackName = candidate.parameters.q || [
            candidate.parameters.city,
            candidate.parameters.state,
            candidate.parameters.country
        ].filter(Boolean).join(', ');
        return {
            name: result.name || result.display_name || fallbackName,
            admin1: '',
            country: '',
            latitude,
            longitude,
            timezone: undefined
        };
    };

    const result = nominatimQueue.then(runSearch);
    nominatimQueue = result.catch(() => undefined);
    return result;
}

/**
 * Implements getSourceEventTiming.
 * @returns {*} Operation result.
 */
function getSourceEventTiming(event) {
    if (event.start?.date) {
        return { date: event.start.date, time: 'All day', endDate: event.end?.date || event.start.date, endTime: '', allDay: true };
    }
    if (!event.start?.dateTime) throw new Error('The linked Google Calendar event has no start time.');

    const timeZone = event.start.timeZone || 'UTC';
    const getParts = value => {
        const parts = new Intl.DateTimeFormat('en-CA', {
            timeZone,
            year: 'numeric',
            month: '2-digit',
            day: '2-digit',
            hour: '2-digit',
            minute: '2-digit',
            hourCycle: 'h23'
        }).formatToParts(new Date(value));
        return Object.fromEntries(parts.map(({ type, value: partValue }) => [type, partValue]));
    };
    const start = getParts(event.start.dateTime);
    const end = event.end?.dateTime ? getParts(event.end.dateTime) : null;
    return {
        date: `${start.year}-${start.month}-${start.day}`,
        time: `${start.hour}:${start.minute}`,
        endDate: end ? `${end.year}-${end.month}-${end.day}` : `${start.year}-${start.month}-${start.day}`,
        endTime: end ? `${end.hour}:${end.minute}` : '',
        allDay: false
    };
}

/**
 * Implements getSourceEventLocation.
 * @returns {*} Operation result.
 */
async function getSourceEventLocation(sourceLocation) {
    const parsedLocation = googleMaps.parseLocation(sourceLocation || '');
    let latitude = parsedLocation.latitude;
    let longitude = parsedLocation.longitude;
    let resolutionMethod = Number.isFinite(latitude) && Number.isFinite(longitude) ? 'coordinates-in-location' : 'unresolved';

    try {
        if ((!Number.isFinite(latitude) || !Number.isFinite(longitude)) && parsedLocation.googleMapsUrl) {
            const host = new URL(parsedLocation.googleMapsUrl).hostname;
            if (googleMaps.isGoogleMapsHost(host)) {
                try {
                    const resolved = googleMaps.parseLocation(await restClient.resolveUrl(parsedLocation.googleMapsUrl));
                    latitude = resolved.latitude;
                    longitude = resolved.longitude;
                    if (Number.isFinite(latitude) && Number.isFinite(longitude)) resolutionMethod = 'google-maps-redirect';
                } catch (error) {
                    logger.warn('Unable to resolve linked event map location', { error: error.message });
                }
            }
        }

        if ((!Number.isFinite(latitude) || !Number.isFinite(longitude)) && sourceLocation && !parsedLocation.googleMapsUrl) {
            const locations = await searchLocations(parsedLocation.name || sourceLocation);
            const match = locations.find(location => formatLocation(location).toLowerCase() === sourceLocation.toLowerCase()) || locations[0];
            if (match) {
                latitude = Number(match.latitude);
                longitude = Number(match.longitude);
                resolutionMethod = 'geocoder';
            }
        }
    } catch (error) {
        logger.warn('Meetup location enrichment failed; continuing without resolved coordinates', {
            hasLocation: Boolean(sourceLocation),
            error: error.message
        });
    }

    logger.info('Source event location processed', {
        hasLocation: Boolean(sourceLocation),
        hasCoordinates: Number.isFinite(latitude) && Number.isFinite(longitude),
        resolutionMethod
    });
    return {
        location: { name: parsedLocation.name === 'Unknown location' ? sourceLocation || 'Location unspecified' : parsedLocation.name },
        latitude,
        longitude
    };
}

/**
 * Implements getSourceEventOccurrences.
 * @returns {*} Operation result.
 */
async function getSourceEventOccurrences(sourceEvent, calendarId, guildId) {
    const recurringMasterId = sourceEvent.recurringEventId || (sourceEvent.recurrence?.length ? sourceEvent.id : null);
    if (!recurringMasterId) return { events: [sourceEvent], recurring: false, truncated: false };

    const timeMin = new Date(Date.now() - 60_000).toISOString();
    const timeMax = new Date(Date.now() + recurringLookAheadDays * 86_400_000).toISOString();
    const occurrences = await googleCalendar.listEventInstances(recurringMasterId, calendarId, {
        timeMin,
        timeMax,
        maxResults: maxRecurringMeetupPosts + 1,
        guildId
    });
    const upcoming = occurrences.filter(event => event.status !== 'cancelled');
    const truncated = upcoming.length > maxRecurringMeetupPosts;
    const events = upcoming.slice(0, maxRecurringMeetupPosts);
    logger.info('Recurring Calendar event occurrences prepared', {
        seriesEventId: recurringMasterId,
        calendarId,
        count: events.length,
        lookAheadDays: recurringLookAheadDays,
        truncated
    });
    return { events, recurring: true, truncated };
}

/**
 * Implements publishMeetupPost.
 * @returns {*} Operation result.
 */
async function publishMeetupPost(channel, meetup) {
    const calendarMeetup = await meetupStore.create(meetup);
    const units = meetupConfig.get(meetup.guildId).weather_units;
    const meetupWithWeather = { ...calendarMeetup, weather: await getWeatherForecast(calendarMeetup, false, units) };
    const message = await channel.send({
        embeds: [buildEmbed(meetupWithWeather)],
        components: meetupCommandHelpers.buildComponents(meetupWithWeather)
    });
    const linkedMeetup = await meetupStore.attachMessage(calendarMeetup.id, message.id, meetup.guildId);
    await message.edit({
        embeds: [buildEmbed({ ...linkedMeetup, weather: meetupWithWeather.weather })],
        components: meetupCommandHelpers.buildComponents(linkedMeetup)
    });

    logger.info('Discord meetup post created for Calendar event', {
        meetupId: linkedMeetup.id,
        eventId: linkedMeetup.eventId,
        messageId: message.id,
        channelId: channel.id
    });
    return linkedMeetup;
}

/**
 * Implements findGuildMeetup.
 * @returns {*} Operation result.
 */
function findGuildMeetup(event, guildId, messageId) {
    const link = meetupStore.getEventLinks(event).find(item =>
        item.guildId === guildId && (!messageId || item.messageId === messageId)
    );
    return link ? meetupStore.toMeetup(event, link.id, link) : undefined;
}

/**
 * Implements isAuthorized.
 * @returns {*} Operation result.
 */
function isAuthorized(interaction, requiredLevel) {
    const level = meetupConfig.getAccessLevel(interaction.guildId, interaction.user.id, interaction.guild?.ownerId);
    return requiredLevel === 'moderator'
        ? ['moderator', 'admin'].includes(level)
        : level === 'admin';
}

/**
 * Implements denyAccess.
 * @returns {*} Operation result.
 */
async function denyAccess(interaction, requiredLevel) {
    await interaction.reply({
        content: requiredLevel === 'admin'
            ? 'Only meetup admins, the server owner, or a configured bootstrap admin can do that.'
            : 'Only configured meetup moderators or admins can organize meetups.',
        flags: MessageFlags.Ephemeral
    });
}

/**
 * Implements executePost.
 * @returns {*} Operation result.
 */
async function executePost(interaction, config) {
    const eventUrl = interaction.options.getString('event_url', true).trim();
    let eventReference;
    try {
        eventReference = meetupCommandHelpers.parseMeetupEventReference(eventUrl, config.default_calendar_id);
    } catch (error) {
        await interaction.reply({ content: error.message, flags: MessageFlags.Ephemeral });
        return;
    }
    if (!meetupStore.isConfigured(interaction.guildId)) {
        await interaction.reply({
            content: 'Google Calendar is not connected for this server. A server owner can run `/admin google-auth action:connect` to connect an account in a browser.',
            flags: MessageFlags.Ephemeral
        });
        return;
    }

    await interaction.deferReply({ flags: MessageFlags.Ephemeral });
    const channelOption = interaction.options.getChannel('channel');
    const channelId = channelOption?.id || config.default_channel_id || interaction.channelId;
    try {
        const channel = channelOption || await interaction.guild.channels.fetch(channelId);
        if (!channel?.isTextBased?.() || !channel.send) {
            await interaction.editReply('Choose a server text channel where the bot can post meetup messages.');
            return;
        }
        const sourceEvent = await googleCalendar.getEvent(
            eventReference.eventId,
            eventReference.calendarId,
            interaction.guildId
        );
        if (!sourceEvent) {
            await interaction.editReply(meetupCommandHelpers.calendarNotFoundMessage(interaction.guildId));
            return;
        }
        if (sourceEvent.status === 'cancelled') {
            await interaction.editReply('That Google Calendar event has been cancelled.');
            return;
        }

        const occurrenceResult = await getSourceEventOccurrences(
            sourceEvent,
            eventReference.calendarId,
            interaction.guildId
        );
        if (!occurrenceResult.events.length) {
            await interaction.editReply('This recurring event has no upcoming occurrences in the next 90 days.');
            return;
        }

        let posted = 0;
        for (const occurrence of occurrenceResult.events) {
            if (occurrence.status === 'cancelled') continue;
            const sourceOccurrence = occurrence.id === sourceEvent.id
                ? sourceEvent
                : {
                    ...sourceEvent,
                    ...occurrence,
                    summary: occurrence.summary || sourceEvent.summary,
                    description: occurrence.description ?? sourceEvent.description,
                    location: occurrence.location ?? sourceEvent.location
                };
            const timing = getSourceEventTiming(sourceOccurrence);
            const locationData = await getSourceEventLocation(sourceOccurrence.location);
            const meetup = {
                guildId: interaction.guildId,
                channelId: channel.id,
                messageId: null,
                creatorId: interaction.user.id,
                name: sourceOccurrence.summary || 'Meetup',
                description: sourceOccurrence.description || '',
                icon: '',
                ...timing,
                timeZone: sourceOccurrence.start?.timeZone || sourceOccurrence.end?.timeZone || 'UTC',
                ...locationData,
                sourceEvent: sourceOccurrence,
                sourceCalendarId: eventReference.calendarId,
                sourceUrl: sourceOccurrence.htmlLink || eventReference.url,
                rsvps: { going: [], notGoing: [], maybe: [] },
                createdAt: new Date().toISOString()
            };
            await publishMeetupPost(channel, meetup);
            posted++;
        }

        const suffix = occurrenceResult.truncated
            ? ` Only the next ${maxRecurringMeetupPosts} occurrences were posted.`
            : '';
        await interaction.editReply(`Posted ${posted} meetup${posted === 1 ? '' : 's'} in <#${channel.id}>.${suffix}`);
    } catch (error) {
        logger.error('Google Calendar meetup import failed', {
            eventId: eventReference.eventId,
            sourceCalendarId: eventReference.calendarId,
            status: error.status,
            error: error.message
        });
        const message = error.code === 'MEETUP_ALREADY_LINKED'
            ? error.message
            : error.status === 403
                ? 'The bot cannot access or edit this Calendar event. Share the calendar with the bot’s Google account as an editor.'
                : 'The meetup could not be posted. Check Google Calendar access and bot channel permissions, then try again.';
        await interaction.editReply(message);
    }
}

/**
 * Implements resolveEventMeetup.
 * @returns {*} Operation result.
 */
async function resolveEventMeetup(interaction, eventUrl, messageId) {
    let reference;
    try {
        reference = meetupCommandHelpers.parseMeetupEventReference(eventUrl, meetupConfig.get(interaction.guildId).default_calendar_id);
    } catch (error) {
        await interaction.editReply(error.message);
        return undefined;
    }
    const event = await googleCalendar.getEvent(
        reference.eventId,
        reference.calendarId,
        interaction.guildId
    );
    if (!event) {
        await interaction.editReply(meetupCommandHelpers.calendarNotFoundMessage(interaction.guildId));
        return undefined;
    }
    const meetup = findGuildMeetup(event, interaction.guildId, messageId);
    if (!meetup) {
        await interaction.editReply('No meetup post for this event was found in this server.');
        return undefined;
    }
    return meetup;
}

/**
 * Implements executeRefresh.
 * @returns {*} Operation result.
 */
async function executeRefresh(interaction) {
    const eventUrl = interaction.options.getString('event_url', true).trim();
    const messageId = interaction.options.getString('message_id');
    await interaction.deferReply({ flags: MessageFlags.Ephemeral });
    let meetup = await resolveEventMeetup(interaction, eventUrl, messageId);
    if (!meetup) return;
    try {
        meetup = await meetupStore.get(meetup.id, {
            guildId: interaction.guildId,
            channelId: meetup.channelId,
            messageId: meetup.messageId,
            creatorId: meetup.creatorId
        });
        const channel = await interaction.guild.channels.fetch(meetup.channelId);
        const message = await channel.messages.fetch(meetup.messageId);
        const weather = await getWeatherForecast(meetup, true, meetupConfig.get(interaction.guildId).weather_units);
        await message.edit({ embeds: [buildEmbed({ ...meetup, weather })], components: meetupCommandHelpers.buildComponents(meetup) });
        await interaction.editReply(`Refreshed [${meetup.name}](${message.url}).`);
    } catch (error) {
        logger.warn('Meetup refresh failed', { meetupId: meetup.id, error: error.message });
        await interaction.editReply('Could not refresh this meetup. Check that its message and Calendar event are still available.');
    }
}

/**
 * Implements executeStatus.
 * @returns {*} Operation result.
 */
async function executeStatus(interaction) {
    const eventUrl = interaction.options.getString('event_url', true).trim();
    await interaction.deferReply({ flags: MessageFlags.Ephemeral });
    const meetup = await resolveEventMeetup(interaction, eventUrl);
    if (!meetup) return;
    const weather = await getWeatherForecast(meetup, true, meetupConfig.get(interaction.guildId).weather_units);
    const summary = [
        `**${meetup.name}** — ${meetup.status}`,
        `Calendar event: \`${meetup.eventId}\` · Calendar: \`${meetup.calendarId || 'unknown'}\``,
        meetup.updatedAt ? `Calendar updated: <t:${Math.floor(Date.parse(meetup.updatedAt) / 1000)}:R>` : null,
        `Going (${meetup.rsvps.going.length}): ${formatAttendees(meetup.rsvps.going)}`,
        `Can't attend (${meetup.rsvps.notGoing.length}): ${formatAttendees(meetup.rsvps.notGoing)}`,
        `Maybe (${meetup.rsvps.maybe?.length || 0}): ${formatAttendees(meetup.rsvps.maybe || [])}`,
        `Weather: ${weather.summary}`,
        meetup.messageId ? `Post: https://discord.com/channels/${meetup.guildId}/${meetup.channelId}/${meetup.messageId}` : 'Post: unavailable'
    ].filter(Boolean).join('\n');
    await interaction.editReply(summary.slice(0, 1900));
}

/**
 * Implements executeAccess.
 * @returns {*} Operation result.
 */
async function executeAccess(interaction, subcommand) {
    if (subcommand === 'list') {
        const users = meetupConfig.get(interaction.guildId).approved_users;
        const content = users.length
            ? users.map(user => `<@${user.discord_user_id}> — **${user.access_level}**${user.notes ? ` (${user.notes})` : ''}`).join('\n')
            : 'No meetup access entries have been configured.';
        await interaction.reply({ content: content.slice(0, 1900), flags: MessageFlags.Ephemeral });
        return;
    }

    const user = interaction.options.getUser('user', true);
    if (subcommand === 'add') {
        const level = interaction.options.getString('level', true);
        const notes = interaction.options.getString('notes') || '';
        const result = await meetupConfig.addAccess(interaction.guildId, user.id, level, notes, interaction.user.id);
        if (result.lastAdmin) {
            await interaction.reply({
                content: 'The last configured meetup admin cannot be changed to moderator. Add another admin first.',
                flags: MessageFlags.Ephemeral
            });
            return;
        }
        await interaction.reply({
            content: `Granted <@${user.id}> **${level}** meetup access.`,
            flags: MessageFlags.Ephemeral
        });
        return;
    }

    const result = await meetupConfig.removeAccess(interaction.guildId, user.id);
    const content = result.lastAdmin
        ? 'The last configured meetup admin cannot be removed.'
        : result.removed
            ? `Removed <@${user.id}> from meetup access.`
            : `<@${user.id}> did not have a meetup access entry.`;
    await interaction.reply({ content, flags: MessageFlags.Ephemeral });
}

module.exports = {
    data: new SlashCommandBuilder()
        .setName('meetup')
        .setDescription('Create and manage Google Calendar-backed Discord meetups.')
        .addSubcommand(command => command
            .setName('post')
            .setDescription('Post an event from Google Calendar')
            .addStringOption(option => option.setName('event_url').setDescription('Google Calendar event URL').setMaxLength(2000).setRequired(true))
            .addChannelOption(option => option.setName('channel').setDescription('Channel for the meetup post').addChannelTypes(ChannelType.GuildText, ChannelType.GuildAnnouncement)))
        .addSubcommand(command => command
            .setName('refresh')
            .setDescription('Refresh a meetup post from Google Calendar')
            .addStringOption(option => option.setName('event_url').setDescription('Google Calendar event URL').setMaxLength(2000).setRequired(true))
            .addStringOption(option => option.setName('message_id').setDescription('Select a post if the event has multiple meetup posts').setMaxLength(25)))
        .addSubcommand(command => command
            .setName('status')
            .setDescription('Show meetup details, weather, and RSVP status')
            .addStringOption(option => option.setName('event_url').setDescription('Google Calendar event URL').setMaxLength(2000).setRequired(true)))
        .addSubcommandGroup(group => group
            .setName('access')
            .setDescription('Manage meetup organizer access')
            .addSubcommand(command => command
                .setName('add')
                .setDescription('Grant meetup moderator or admin access')
                .addUserOption(option => option.setName('user').setDescription('User to authorize').setRequired(true))
                .addStringOption(option => option.setName('level').setDescription('Access level').setRequired(true)
                    .addChoices({ name: 'Moderator', value: 'moderator' }, { name: 'Admin', value: 'admin' }))
                .addStringOption(option => option.setName('notes').setDescription('Optional reason or notes').setMaxLength(300)))
            .addSubcommand(command => command
                .setName('remove')
                .setDescription('Remove meetup access')
                .addUserOption(option => option.setName('user').setDescription('User to remove').setRequired(true)))
            .addSubcommand(command => command.setName('list').setDescription('List authorized meetup organizers')))
        .addSubcommandGroup(group => {
            group.setName('admin').setDescription('Configure meetup defaults');
            group.addSubcommand(command => {
                command.setName('setup').setDescription('Set this server’s meetup defaults');
                command.addStringOption(option => option
                    .setName('default_calendar_id')
                    .setDescription('Optional fallback Calendar ID for event URLs without one')
                    .setMaxLength(256)
                    .setRequired(false));
                command.addChannelOption(option => option
                    .setName('default_channel')
                    .setDescription('Default meetup post channel')
                    .addChannelTypes(ChannelType.GuildText, ChannelType.GuildAnnouncement));
                command.addStringOption(option => option
                    .setName('weather_units')
                    .setDescription('Weather units')
                    .addChoices({ name: 'Imperial', value: 'imperial' }, { name: 'Metric', value: 'metric' }));
                return command;
            });
            return group;
        }),

/**
 * Executes execute.
 * @returns {*|Promise<*>} Operation result.
 */
    async execute(interaction) {
        if (!interaction.inGuild()) {
            await interaction.reply({ content: 'Meetup commands can only be used in a server.', flags: MessageFlags.Ephemeral });
            return;
        }
        const group = interaction.options.getSubcommandGroup(false);
        const subcommand = interaction.options.getSubcommand();
        const requiredLevel = group === 'admin' || (group === 'access' && subcommand !== 'list')
            ? 'admin'
            : group === 'access'
                ? 'admin'
                : 'moderator';

        if (!isAuthorized(interaction, requiredLevel)) {
            await denyAccess(interaction, requiredLevel);
            return;
        }
        if (group === 'access') {
            await executeAccess(interaction, subcommand);
            return;
        }
        if (group === 'admin' && subcommand === 'setup') {
            const defaultChannel = interaction.options.getChannel('default_channel');
            const defaultCalendarId = interaction.options.getString('default_calendar_id');
            const config = await meetupConfig.setup(interaction.guildId, {
                ...(defaultCalendarId !== null ? { defaultCalendarId } : {}),
                ...(defaultChannel ? { defaultChannelId: defaultChannel.id } : {}),
                ...(interaction.options.getString('weather_units') ? { weatherUnits: interaction.options.getString('weather_units') } : {})
            });
            await interaction.reply({
                content: `Meetup defaults saved. Calendar fallback: ${config.default_calendar_id ? `\`${config.default_calendar_id}\`` : 'not set (use event URLs that include a Calendar)'}; channel: ${config.default_channel_id ? `<#${config.default_channel_id}>` : 'current command channel'}; weather: ${config.weather_units}.`,
                flags: MessageFlags.Ephemeral
            });
            return;
        }
        if (subcommand === 'post') {
            await executePost(interaction, meetupConfig.get(interaction.guildId));
        } else if (subcommand === 'refresh') {
            await executeRefresh(interaction);
        } else if (subcommand === 'status') {
            await executeStatus(interaction);
        }
    },

/**
 * Executes handleComponentInteraction.
 * @returns {*|Promise<*>} Operation result.
 */
    async handleComponentInteraction(interaction) {
        await interaction.deferUpdate();
        const { action, meetupId, response } = meetupCommandHelpers.parseMeetupComponentId(interaction.customId);
        logger.debug('Meetup component interaction received', {
            meetupId,
            action,
            response,
            userId: interaction.user.id,
            guildId: interaction.guildId,
            channelId: interaction.channelId
        });
        const meetup = await meetupStore.get(meetupId, {
            guildId: interaction.guildId,
            channelId: interaction.channelId,
            messageId: interaction.message.id,
            creatorId: interaction.user.id
        });
        if (!meetup || meetup.messageId !== interaction.message.id || meetup.channelId !== interaction.channelId || meetup.guildId !== interaction.guildId) {
            logger.warn('Meetup button refers to an unavailable event', { meetupId, userId: interaction.user.id });
            await interaction.followUp({ content: 'This meetup is no longer available.', flags: MessageFlags.Ephemeral });
            return;
        }

        if (action === 'refresh') {
            logger.debug('Refreshing meetup from source Calendar event', { meetupId, eventId: meetup.eventId, userId: interaction.user.id });
            const meetupWithWeather = {
                ...meetup,
                weather: await getWeatherForecast(meetup, true, meetupConfig.get(interaction.guildId).weather_units)
            };
            await interaction.editReply({
                embeds: [buildEmbed(meetupWithWeather)],
                components: meetupCommandHelpers.buildComponents(meetupWithWeather)
            });
            logger.info('Meetup display refreshed', { meetupId, eventId: meetup.eventId, userId: interaction.user.id });
            return;
        }

        if (action !== 'rsvp' || !['going', 'notGoing', 'maybe'].includes(response)) {
            await interaction.followUp({ content: 'That meetup action is invalid.', flags: MessageFlags.Ephemeral });
            return;
        }

        if (meetup.status === 'cancelled') {
            await interaction.followUp({ content: 'This meetup was cancelled in Google Calendar; RSVPs are closed.', flags: MessageFlags.Ephemeral });
            return;
        }
        const updatedMeetup = await meetupStore.setRsvp(meetupId, interaction.user.id, response, interaction.guildId);
        if (!updatedMeetup) {
            await interaction.followUp({ content: 'This meetup is no longer available.', flags: MessageFlags.Ephemeral });
            return;
        }

        const meetupWithWeather = {
            ...updatedMeetup,
            weather: await getWeatherForecast(updatedMeetup, false, meetupConfig.get(interaction.guildId).weather_units)
        };
        await interaction.editReply({
            embeds: [buildEmbed(meetupWithWeather)],
            components: meetupCommandHelpers.buildComponents(updatedMeetup)
        });
        logger.info('Meetup RSVP interaction completed', { meetupId, eventId: updatedMeetup.eventId, userId: interaction.user.id, response });
    },
};

module.exports.helpers = meetupCommandHelpers;
