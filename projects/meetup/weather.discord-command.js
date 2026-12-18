/**
 * @file projects/meetup/weather.discord-command.js
 * @summary Discord slash-command module with `data` and `execute` exports for the bot loader.
 * @description Maintained source file in the DiscordBot v2 CommonJS application.
 */

const { randomUUID } = require('node:crypto');
const {
    ActionRowBuilder,
    ButtonBuilder,
    ButtonStyle,
    EmbedBuilder,
    SlashCommandBuilder,
    StringSelectMenuBuilder,
    MessageFlags
} = require('discord.js');
const RestClient = require('../../utils/restManager');
const logger = require('../../utils/logger');

const restClient = new RestClient();
const weatherUserAgent = `DiscordWeatherBot/1.0${process.env.WEATHER_CONTACT ? ` (${process.env.WEATHER_CONTACT})` : ''}`;
const weatherHeaders = {
    Accept: 'application/geo+json',
    'User-Agent': weatherUserAgent
};
const weatherSessions = new Map();
const sessionLifetimeMs = 30 * 60 * 1000;

/**
 * Implements cleanupExpiredSessions.
 * @returns {*} Operation result.
 */
function cleanupExpiredSessions() {
    const now = Date.now();
    for (const [id, session] of weatherSessions) {
        if (session.expiresAt <= now) weatherSessions.delete(id);
    }
}

/**
 * Implements getLocalDateKey.
 * @returns {*} Operation result.
 */
function getLocalDateKey(instant, timeZone) {
    const parts = new Intl.DateTimeFormat('en-CA', {
        timeZone,
        year: 'numeric',
        month: '2-digit',
        day: '2-digit'
    }).formatToParts(new Date(instant));
    const values = Object.fromEntries(parts.map(({ type, value }) => [type, value]));
    return `${values.year}-${values.month}-${values.day}`;
}

/**
 * Implements formatLocation.
 * @returns {*} Operation result.
 */
function formatLocation(location) {
    return [location.name, location.admin1, location.country].filter(Boolean).join(', ');
}

/**
 * Implements formatDate.
 * @returns {*} Operation result.
 */
function formatDate(date, timeZone) {
    return new Intl.DateTimeFormat('en-US', {
        timeZone,
        weekday: 'long',
        month: 'long',
        day: 'numeric'
    }).format(new Date(`${date}T12:00:00Z`));
}

/**
 * Implements getForecastDates.
 * @returns {*} Operation result.
 */
function getForecastDates(session) {
    return [...new Set(session.periods.map(period => getLocalDateKey(period.startTime, session.timeZone)))];
}

/**
 * Implements buildPickerComponents.
 * @returns {*} Operation result.
 */
function buildPickerComponents(sessionId, session) {
    const dates = getForecastDates(session);
    const dateMenu = new StringSelectMenuBuilder()
        .setCustomId(`weather:date:${sessionId}`)
        .setPlaceholder('Choose a forecast date')
        .addOptions(dates.slice(0, 25).map(date => ({
            label: formatDate(date, session.timeZone).slice(0, 100),
            value: date,
            default: session.selectedDate === date
        })));
    const rows = [new ActionRowBuilder().addComponents(dateMenu)];

    if (session.selectedDate) {
        const periods = session.periods.filter(period =>
            getLocalDateKey(period.startTime, session.timeZone) === session.selectedDate
        );
        const timeMenu = new StringSelectMenuBuilder()
            .setCustomId(`weather:time:${sessionId}`)
            .setPlaceholder('Choose a local forecast hour')
            .addOptions(periods.slice(0, 25).map(period => ({
                label: new Intl.DateTimeFormat('en-US', {
                    timeZone: session.timeZone,
                    hour: 'numeric',
                    minute: '2-digit',
                    timeZoneName: 'short'
                }).format(new Date(period.startTime)).slice(0, 100),
                value: period.startTime,
                default: session.selectedPeriod === period.startTime
            })));
        rows.push(new ActionRowBuilder().addComponents(timeMenu));
    }

    const mapUrl = new URL('https://www.openstreetmap.org/');
    mapUrl.searchParams.set('mlat', session.latitude);
    mapUrl.searchParams.set('mlon', session.longitude);
    mapUrl.hash = `map=12/${session.latitude}/${session.longitude}`;
    rows.push(new ActionRowBuilder().addComponents(
        new ButtonBuilder()
            .setLabel('Open location map')
            .setStyle(ButtonStyle.Link)
            .setURL(mapUrl.toString())
    ));

    return rows;
}

/**
 * Implements buildWeatherEmbed.
 * @returns {*} Operation result.
 */
function buildWeatherEmbed(session, period) {
    const localPeriodTime = new Intl.DateTimeFormat('en-US', {
        timeZone: session.timeZone,
        year: 'numeric',
        month: 'short',
        day: 'numeric',
        hour: 'numeric',
        minute: '2-digit',
        timeZoneName: 'short'
    }).format(new Date(period.startTime));
    const precipitation = period.probabilityOfPrecipitation?.value;

    return new EmbedBuilder()
        .setColor(0x287d8e)
        .setTitle(period.shortForecast || 'Hourly forecast')
        .setDescription(`Forecast near **${formatLocation(session.location)}**`)
        .addFields(
            { name: 'Local forecast hour', value: localPeriodTime, inline: true },
            { name: 'Temperature', value: `${period.temperature}°${period.temperatureUnit}`, inline: true },
            { name: 'Wind', value: [period.windSpeed, period.windDirection].filter(Boolean).join(' ') || 'Not available', inline: true },
            { name: 'Precipitation chance', value: precipitation == null ? 'Not available' : `${precipitation}%`, inline: true },
            { name: 'Details', value: period.detailedForecast || period.shortForecast || 'Not available' }
        )
        .setFooter({ text: 'Forecast: National Weather Service | Location search: Open-Meteo / GeoNames' });
}

/**
 * Implements findLocation.
 * @returns {*} Operation result.
 */
async function findLocation(query) {
    const geocodeUrl = new URL('https://geocoding-api.open-meteo.com/v1/search');
    geocodeUrl.searchParams.set('name', query);
    geocodeUrl.searchParams.set('count', '1');
    geocodeUrl.searchParams.set('language', 'en');
    geocodeUrl.searchParams.set('format', 'json');
    const geocoding = await restClient.request(geocodeUrl.toString(), {
        ttlMs: 24 * 60 * 60 * 1000,
        headers: { Accept: 'application/json' }
    });
    return geocoding.results?.[0];
}

module.exports = {
    data: new SlashCommandBuilder()
        .setName('weather')
        .setDescription('Choose a location, forecast date, and local time.')
        .addStringOption(option => option
            .setName('location')
            .setDescription('Search for a city, region, or country')
            .setMaxLength(100)
            .setAutocomplete(true)
            .setRequired(true)),

/**
 * Executes autocomplete.
 * @returns {*|Promise<*>} Operation result.
 */
    async autocomplete(interaction) {
        const query = interaction.options.getFocused().trim();
        if (query.length < 2) {
            await interaction.respond([]);
            return;
        }

        try {
            const geocodeUrl = new URL('https://geocoding-api.open-meteo.com/v1/search');
            geocodeUrl.searchParams.set('name', query);
            geocodeUrl.searchParams.set('count', '25');
            geocodeUrl.searchParams.set('language', 'en');
            geocodeUrl.searchParams.set('format', 'json');
            const geocoding = await restClient.request(geocodeUrl.toString(), {
                ttlMs: 60 * 60 * 1000,
                headers: { Accept: 'application/json' }
            });
            const choices = (geocoding.results || []).map(location => {
                const name = formatLocation(location).slice(0, 100);
                return { name, value: name };
            });
            await interaction.respond(choices);
        } catch (error) {
            logger.warn('Weather location autocomplete failed', { error: error.message });
            await interaction.respond([]);
        }
    },

/**
 * Executes execute.
 * @returns {*|Promise<*>} Operation result.
 */
    async execute(interaction) {
        cleanupExpiredSessions();
        await interaction.deferReply();

        try {
            const location = await findLocation(interaction.options.getString('location', true));
            if (!location) {
                await interaction.editReply('I could not find that location. Try selecting a suggestion with a region or country.');
                return;
            }

            const latitude = Number(location.latitude);
            const longitude = Number(location.longitude);
            const points = await restClient.request(`https://api.weather.gov/points/${latitude.toFixed(4)},${longitude.toFixed(4)}`, {
                ttlMs: 24 * 60 * 60 * 1000,
                headers: weatherHeaders
            });
            const pointsProperties = points.properties;
            if (!pointsProperties?.forecastHourly || !pointsProperties.timeZone) {
                throw new Error('Weather.gov did not provide an hourly forecast for this location.');
            }

            const forecast = await restClient.request(pointsProperties.forecastHourly, {
                ttlMs: 15 * 60 * 1000,
                headers: weatherHeaders
            });
            const periods = forecast.properties?.periods || [];
            if (periods.length === 0) {
                await interaction.editReply('No hourly forecast is currently available for this location.');
                return;
            }

            const sessionId = randomUUID().replaceAll('-', '').slice(0, 20);
            const session = {
                ownerId: interaction.user.id,
                location,
                latitude,
                longitude,
                timeZone: pointsProperties.timeZone,
                periods,
                selectedDate: null,
                selectedPeriod: null,
                expiresAt: Date.now() + sessionLifetimeMs
            };
            weatherSessions.set(sessionId, session);

            const embed = new EmbedBuilder()
                .setColor(0x287d8e)
                .setTitle('Choose a forecast date and time')
                .setDescription(`Location: **${formatLocation(location)}**\nTimes are local to this location. Select a date, then an hourly forecast.`)
                .setFooter({ text: 'Forecast: National Weather Service | Location search: Open-Meteo / GeoNames' });
            await interaction.editReply({
                embeds: [embed],
                components: buildPickerComponents(sessionId, session)
            });
        } catch (error) {
            logger.error('Weather lookup failed', { error: error.message });
            const message = error.status === 404
                ? 'Weather.gov does not have forecast coverage for that location. It currently serves the United States and its territories.'
                : 'The weather lookup failed. Please try again in a moment or choose a more specific location.';
            await interaction.editReply(message);
        }
    },

/**
 * Executes handleComponentInteraction.
 * @returns {*|Promise<*>} Operation result.
 */
    async handleComponentInteraction(interaction) {
        cleanupExpiredSessions();
        const [prefix, action, sessionId] = interaction.customId.split(':');
        const session = prefix === 'weather' ? weatherSessions.get(sessionId) : null;

        if (!session) {
            await interaction.reply({ content: 'This weather picker expired. Run `/weather` again.', flags: MessageFlags.Ephemeral });
            return;
        }
        if (session.ownerId !== interaction.user.id) {
            await interaction.reply({ content: 'Only the person who started this weather lookup can change its selections.', flags: MessageFlags.Ephemeral });
            return;
        }

        if (action === 'date') {
            session.selectedDate = interaction.values[0];
            session.selectedPeriod = null;
            session.expiresAt = Date.now() + sessionLifetimeMs;
            const embed = new EmbedBuilder()
                .setColor(0x287d8e)
                .setTitle('Choose a forecast time')
                .setDescription(`Location: **${formatLocation(session.location)}**\nDate: **${formatDate(session.selectedDate, session.timeZone)}**\nSelect a local forecast hour.`)
                .setFooter({ text: 'Forecast: National Weather Service | Location search: Open-Meteo / GeoNames' });
            await interaction.update({ embeds: [embed], components: buildPickerComponents(sessionId, session) });
            return;
        }

        if (action === 'time') {
            const period = session.periods.find(item => item.startTime === interaction.values[0]);
            if (!period) {
                await interaction.reply({ content: 'That forecast hour is no longer available. Run `/weather` again.', flags: MessageFlags.Ephemeral });
                return;
            }
            session.selectedPeriod = period.startTime;
            session.expiresAt = Date.now() + sessionLifetimeMs;
            await interaction.update({
                embeds: [buildWeatherEmbed(session, period)],
                components: buildPickerComponents(sessionId, session)
            });
        }
    }
};
