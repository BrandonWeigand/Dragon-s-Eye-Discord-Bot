/**
 * @file projects/meetup/MeetupStore.js
 * @summary Project persistence service for local cache and external state coordination.
 * @description Maintained source file in the DiscordBot v2 CommonJS application.
 */

const fs = require('node:fs');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const googleCalendar = require('../../utils/google/calendar');
const googleMaps = require('../../utils/google/maps');
const logger = require('../../utils/logger');
const AppPaths = require('../../utils/appPaths');
const sheetsStateMirror = require('../../utils/google/sheets');
const linksPath = path.join(new AppPaths().getCacheDirectory(), 'meetup', 'links.json');
const maxMeetupRsvps = 25;

/**
 * MeetupStore application class.
 */
class MeetupStore {
/**
 * Executes getStoredRsvps.
 * @returns {*|Promise<*>} Operation result.
 */
    getStoredRsvps(properties, meetupId) {
        const rsvps = { going: [], notGoing: [], maybe: [] };
        const votes = Object.create(null);
        try {
            const stored = JSON.parse(properties[`discordRsvps_${meetupId}`] || '{}');
            if (stored && typeof stored === 'object' && !Array.isArray(stored)) {
                for (const [userId, response] of Object.entries(stored)) votes[userId] = response;
            }
        } catch (error) {
            logger.warn('Meetup RSVP metadata is invalid', { meetupId, error: error.message });
        }

        const scopedPrefix = `discordRsvp_${meetupId}_`;
        for (const [key, value] of Object.entries(properties)) {
            if (!key.startsWith('discordRsvp_')) continue;
            const isScoped = key.startsWith(scopedPrefix);
            const isLegacy = !key.slice('discordRsvp_'.length).includes('_') &&
                meetupId === properties.discordMeetupKey;
            if (!isScoped && !isLegacy) continue;
            const userId = isScoped ? key.slice(scopedPrefix.length) : key.slice('discordRsvp_'.length);
            if (!Object.prototype.hasOwnProperty.call(votes, userId)) votes[userId] = value;
        }

        for (const [userId, response] of Object.entries(votes)) {
            if (!/^\d{1,24}$/.test(userId)) continue;
            if (response === 'going' || response === 'g') rsvps.going.push(userId);
            if (response === 'notGoing' || response === 'n') rsvps.notGoing.push(userId);
            if (response === 'maybe' || response === 'm') rsvps.maybe.push(userId);
        }
        return rsvps;
    }

/**
 * Executes getRsvpChoice.
 * @returns {*|Promise<*>} Operation result.
 */
    getRsvpChoice(response) {
        return { going: 'g', notGoing: 'n', maybe: 'm' }[response];
    }

/**
 * Executes getLocalDateTime.
 * @returns {*|Promise<*>} Operation result.
 */
    getLocalDateTime(start, end, timeZone) {
        if (start?.date) return { date: start.date, endDate: end?.date || start.date, time: 'All day', endTime: '', allDay: true };
        if (!start?.dateTime) return { date: 'Unknown date', endDate: 'Unknown date', time: 'Unknown time', endTime: '', allDay: false };

/**
 * Implements format.
 * @returns {*|Promise<*>} Operation result.
 */
        const format = (instant) => {
            const parts = new Intl.DateTimeFormat('en-CA', {
                timeZone,
                year: 'numeric',
                month: '2-digit',
                day: '2-digit',
                hour: '2-digit',
                minute: '2-digit',
                hourCycle: 'h23'
            }).formatToParts(new Date(instant));
            return Object.fromEntries(parts.map(({ type, value }) => [type, value]));
        };
        const startParts = format(start.dateTime);
        const endParts = end?.dateTime ? format(end.dateTime) : null;

        return {
            date: `${startParts.year}-${startParts.month}-${startParts.day}`,
            endDate: endParts ? `${endParts.year}-${endParts.month}-${endParts.day}` : `${startParts.year}-${startParts.month}-${startParts.day}`,
            time: `${startParts.hour}:${startParts.minute}`,
            endTime: endParts ? `${endParts.hour}:${endParts.minute}` : '',
            allDay: false
        };
    }

/**
 * Executes readLinks.
 * @returns {*|Promise<*>} Operation result.
 */
    readLinks() {
        if (!fs.existsSync(linksPath)) {
            logger.debug('Meetup reference map is empty', { path: linksPath });
            return {};
        }
        try {
            const links = JSON.parse(fs.readFileSync(linksPath, 'utf8'));
            logger.debug('Meetup references loaded', { count: Object.keys(links).length, path: linksPath });
            return links;
        } catch (error) {
            throw new Error(`Meetup reference map could not be read: ${error.message}`);
        }
    }

/**
 * Executes writeLinks.
 * @returns {*|Promise<*>} Operation result.
 */
    async writeLinks(links) {
        const previousLinks = this.readLinks();
        const affectedGuildIds = new Set([
            ...Object.values(previousLinks).map(reference => String(reference?.guildId || '')).filter(Boolean),
            ...Object.values(links).map(reference => String(reference?.guildId || '')).filter(Boolean)
        ]);
        for (const guildId of affectedGuildIds) {
            if (sheetsStateMirror.isConfigured(guildId)) {
                await sheetsStateMirror.writeSnapshot('meetup/links.json', JSON.stringify(links), guildId);
            }
        }
        fs.mkdirSync(path.dirname(linksPath), { recursive: true });
        const tempPath = `${linksPath}.${process.pid}.${randomUUID()}.tmp`;
        try {
            fs.writeFileSync(tempPath, JSON.stringify(links, null, 2), { encoding: 'utf8', mode: 0o600 });
            fs.renameSync(tempPath, linksPath);
        } finally {
            if (fs.existsSync(tempPath)) fs.rmSync(tempPath, { force: true });
        }
        logger.debug('Meetup references saved', { count: Object.keys(links).length, path: linksPath });
    }

/**
 * Executes mirrorCalendarState.
 * @returns {*|Promise<*>} Operation result.
 */
    mirrorCalendarState(event, calendarId) {
        const properties = event.extendedProperties?.private || {};
        const links = this.getEventLinks(event);
        const primaryGuildId = properties.discordGuildId;
        const guildIds = new Set(links.map(link => link.guildId).filter(Boolean));
        if (primaryGuildId) guildIds.add(primaryGuildId);
        const meetupGuilds = new Map(links.map(link => [link.id, link.guildId]));

        return Promise.all([...guildIds].filter(guildId => sheetsStateMirror.isConfigured(guildId)).map(guildId => {
            const privateProperties = Object.fromEntries(Object.entries(properties).filter(([key, value]) => {
                if (!key.startsWith('discord')) return false;
                if (key.startsWith('discordMeetupLink_')) {
                    try {
                        return JSON.parse(value).guildId === guildId;
                    } catch {
                        return false;
                    }
                }
                if (key === 'discordMeetupLinks') {
                    try {
                        const scopedLinks = JSON.parse(value).filter(link => link.guildId === guildId);
                        return scopedLinks.length > 0;
                    } catch {
                        return false;
                    }
                }
                if (key.startsWith('discordRsvps_')) {
                    return meetupGuilds.get(key.slice('discordRsvps_'.length)) === guildId;
                }
                if (key.startsWith('discordRsvp_')) {
                    const suffix = key.slice('discordRsvp_'.length);
                    if (suffix.includes('_')) return meetupGuilds.get(suffix.split('_')[0]) === guildId;
                }
                return primaryGuildId === guildId;
            }));
            if (Object.prototype.hasOwnProperty.call(privateProperties, 'discordMeetupLinks')) {
                privateProperties.discordMeetupLinks = JSON.stringify(
                    JSON.parse(privateProperties.discordMeetupLinks).filter(link => link.guildId === guildId)
                );
            }
            return sheetsStateMirror.writeSnapshot(
                `meetup/calendar-events/${calendarId}/${event.id}`,
                JSON.stringify({ event_id: event.id, calendar_id: calendarId, private_properties: privateProperties }),
                guildId
            );
        }));
    }

/**
 * Executes mirrorExistingCalendarState.
 * @returns {*|Promise<*>} Operation result.
 */
    async mirrorExistingCalendarState() {
        const references = new Map();
        for (const reference of Object.values(this.readLinks())) {
            if (!reference?.eventId || !reference.calendarId) continue;
            references.set(`${reference.guildId}:${reference.calendarId}:${reference.eventId}`, reference);
        }

        for (const reference of references.values()) {
            try {
                const event = await googleCalendar.getEvent(reference.eventId, reference.calendarId, reference.guildId);
                if (event) {
                    await this.cacheEventLinks(event, reference.calendarId);
                    await this.mirrorCalendarState(event, reference.calendarId);
                }
            } catch (error) {
                logger.warn('Unable to mirror existing Meetup Calendar metadata', {
                    eventId: reference.eventId,
                    calendarId: reference.calendarId,
                    error: error.message
                });
            }
        }
    }

/**
 * Executes isConfigured.
 * @returns {*|Promise<*>} Operation result.
 */
    isConfigured(guildId = null) {
        return guildId === null
            ? googleCalendar.isConfigured()
            : googleCalendar.isConfiguredForGuild(guildId);
    }

/**
 * Executes getEventLinks.
 * @returns {*|Promise<*>} Operation result.
 */
    getEventLinks(event) {
        const properties = event.extendedProperties?.private || {};
        const individualLinks = [];
        for (const [key, value] of Object.entries(properties)) {
            if (!key.startsWith('discordMeetupLink_')) continue;
            try {
                individualLinks.push(JSON.parse(value));
            } catch (error) {
                logger.warn('Individual meetup link metadata is invalid', { eventId: event.id, error: error.message });
            }
        }
        if (individualLinks.length) return individualLinks;

        try {
            const links = JSON.parse(properties.discordMeetupLinks || '[]');
            if (Array.isArray(links) && links.length) {
                logger.debug('Discord meetup links read from Calendar metadata', { eventId: event.id, linkCount: links.length });
                return links;
            }
        } catch (error) {
            logger.warn('Meetup link metadata is invalid', { eventId: event.id, error: error.message });
        }
        if (properties.discordMeetup !== 'true') return [];
        logger.debug('Using legacy single-link Calendar metadata', { eventId: event.id });
        return [{
            id: properties.discordMeetupKey || event.id,
            guildId: properties.discordGuildId,
            channelId: properties.discordChannelId,
            messageId: properties.discordMessageId,
            creatorId: properties.discordCreatorId
        }];
    }

/**
 * Executes toMeetup.
 * @returns {*|Promise<*>} Operation result.
 */
    toMeetup(event, meetupId, fallbackLink) {
        const properties = event.extendedProperties?.private || {};
        if (properties.discordMeetup !== 'true') return undefined;
        const links = this.getEventLinks(event);
        const link = links.find(item => item.id === meetupId) || fallbackLink || links[0] || {};

        const timeZone = event.start?.timeZone || properties.discordTimeZone || 'UTC';
/**
 * Implements storedLocation.
 * @returns {*|Promise<*>} Operation result.
 */
        const storedLocation = (() => {
            try {
                return JSON.parse(properties.discordLocation || '{}');
            } catch {
                return { name: event.location || 'Unknown location' };
            }
        })();
        const legacyLocationLabel = `${storedLocation.name} (${properties.discordLatitude}, ${properties.discordLongitude})`;
        const storedLocationLabel = properties.discordLocationLabel || legacyLocationLabel;
        const calendarLocation = event.location || storedLocationLabel;
        const locationUnchanged = calendarLocation === storedLocationLabel;
        const parsedCalendarLocation = googleMaps.parseLocation(calendarLocation);
        const calendarSummary = event.summary || properties.discordName || 'Meetup';
        const legacySummary = `${properties.discordIcon || '📍'} ${properties.discordName || ''}`;
        const name = calendarSummary === legacySummary
            ? properties.discordName
            : calendarSummary;
        const storedLatitude = properties.discordLatitude ? Number(properties.discordLatitude) : null;
        const storedLongitude = properties.discordLongitude ? Number(properties.discordLongitude) : null;
        const dateTime = this.getLocalDateTime(event.start, event.end, timeZone);
        const resolvedMeetupId = meetupId || link.id || properties.discordMeetupKey || event.id;
        const rsvps = this.getStoredRsvps(properties, resolvedMeetupId);

        return {
            id: resolvedMeetupId,
            eventId: event.id,
            calendarId: link.calendarId || properties.discordCalendarId,
            calendarUrl: event.htmlLink || properties.discordSourceUrl,
            guildId: link.guildId || properties.discordGuildId,
            channelId: link.channelId || properties.discordChannelId,
            messageId: link.messageId || properties.discordMessageId,
            creatorId: link.creatorId || properties.discordCreatorId,
            name,
            icon: properties.discordIcon ?? '📍',
            description: event.description || '',
            date: dateTime.date,
            endDate: dateTime.endDate,
            time: dateTime.time,
            endTime: dateTime.endTime,
            allDay: dateTime.allDay,
            timeZone,
            status: event.status || 'confirmed',
            updatedAt: event.updated,
            location: locationUnchanged ? storedLocation : parsedCalendarLocation,
            latitude: locationUnchanged ? storedLatitude : parsedCalendarLocation.latitude,
            longitude: locationUnchanged ? storedLongitude : parsedCalendarLocation.longitude,
            rsvps
        };
    }

/**
 * Executes toLinkedMeetup.
 * @returns {*|Promise<*>} Operation result.
 */
    async toLinkedMeetup(event) {
        const properties = event.extendedProperties?.private || {};
        if (!properties.discordSourceEventId || !properties.discordSourceCalendarId) {
            return this.toMeetup(event);
        }

        const sourceEvent = await googleCalendar.getEvent(
            properties.discordSourceEventId,
            properties.discordSourceCalendarId,
            properties.discordGuildId
        );
        if (!sourceEvent) return this.toMeetup(event);

        return this.toMeetup({
            ...sourceEvent,
            id: event.id,
            htmlLink: sourceEvent.htmlLink || properties.discordSourceUrl,
            extendedProperties: {
                ...(sourceEvent.extendedProperties || {}),
                private: properties
            }
        });
    }

/**
 * Executes create.
 * @returns {*|Promise<*>} Operation result.
 */
    async create(meetup) {
        const sourceEvent = meetup.sourceEvent;
        if (!sourceEvent?.id || !meetup.sourceCalendarId) {
            throw new Error('A source Google Calendar event is required to create a meetup.');
        }

        const existingProperties = { ...(sourceEvent.extendedProperties?.private || {}) };
        const previousMeetupId = existingProperties.discordMeetupKey;
        if (previousMeetupId) {
            for (const [key, value] of Object.entries(existingProperties)) {
                const userId = key.startsWith('discordRsvp_') ? key.slice('discordRsvp_'.length) : '';
                if (!userId || userId.includes('_')) continue;
                existingProperties[`discordRsvp_${previousMeetupId}_${userId}`] = value;
                delete existingProperties[key];
            }
        }
        const links = this.readLinks();
        const alreadyLinkedInTemporaryMap = Object.values(links).some(reference =>
            reference.eventId === sourceEvent.id && reference.calendarId === meetup.sourceCalendarId
        );
        const meetupId = randomUUID().replaceAll('-', '').slice(0, 20);
        const eventLinks = this.getEventLinks(sourceEvent);
        for (const [id, reference] of Object.entries(links)) {
            if (reference.eventId === sourceEvent.id &&
                reference.calendarId === meetup.sourceCalendarId &&
                !eventLinks.some(link => link.id === id)) {
                eventLinks.push({ id, calendarId: reference.calendarId });
            }
        }
        const alreadyLinked = eventLinks.length > 0;
        logger.info('Preparing Discord meetup link', {
            meetupId,
            eventId: sourceEvent.id,
            calendarId: meetup.sourceCalendarId,
            existingCalendarLinks: eventLinks.length,
            foundInTemporaryMap: alreadyLinkedInTemporaryMap
        });
        eventLinks.push({
            id: meetupId,
            guildId: meetup.guildId,
            channelId: meetup.channelId,
            messageId: null,
            creatorId: meetup.creatorId,
            calendarId: meetup.sourceCalendarId
        });
        const individualLinkProperties = Object.fromEntries(eventLinks.map(link => [
            `discordMeetupLink_${link.id}`,
            JSON.stringify(link)
        ]));
        const privateProperties = {
            ...existingProperties,
            discordMeetup: 'true',
            discordMeetupLinks: '',
            discordMeetupKey: meetupId,
            discordCalendarId: meetup.sourceCalendarId,
            discordGuildId: meetup.guildId,
            discordChannelId: meetup.channelId,
            discordCreatorId: meetup.creatorId,
            discordName: meetup.name,
            discordIcon: meetup.icon || '',
            discordTimeZone: meetup.timeZone,
            discordLatitude: Number.isFinite(meetup.latitude) ? String(meetup.latitude) : '',
            discordLongitude: Number.isFinite(meetup.longitude) ? String(meetup.longitude) : '',
            discordLocation: JSON.stringify(meetup.location),
            discordLocationLabel: meetup.location.name,
            discordSourceUrl: meetup.sourceUrl,
            ...individualLinkProperties
        };
        for (const link of eventLinks) {
            links[link.id] = {
                eventId: sourceEvent.id,
                calendarId: meetup.sourceCalendarId,
                guildId: link.guildId || meetup.guildId
            };
        }
        links[meetupId] = {
            eventId: sourceEvent.id,
            calendarId: meetup.sourceCalendarId,
            guildId: meetup.guildId
        };
        await this.writeLinks(links);

        let event;
        try {
            event = await googleCalendar.patchEvent(sourceEvent.id, {
                extendedProperties: {
                    ...(sourceEvent.extendedProperties || {}),
                    private: privateProperties
                }
            }, sourceEvent.etag, meetup.sourceCalendarId, meetup.guildId);
        } catch (error) {
            delete links[meetupId];
            await this.writeLinks(links);
            logger.warn('Unable to attach meetup metadata to source event', {
                meetupId,
                eventId: sourceEvent.id,
                calendarId: meetup.sourceCalendarId,
                status: error.status,
                error: error.message
            });
            throw error;
        }
        await this.mirrorCalendarState(event, meetup.sourceCalendarId);
        logger.info(alreadyLinked ? 'Additional Discord meetup linked to existing Calendar event' : 'Google Calendar event linked to meetup', {
            meetupId,
            eventId: event.id,
            calendarId: meetup.sourceCalendarId,
            guildId: meetup.guildId
        });
        return this.toMeetup(event, meetupId);
    }

/**
 * Executes cacheEventLinks.
 * @returns {*|Promise<*>} Operation result.
 */
    async cacheEventLinks(event, calendarId) {
        const links = this.readLinks();
        const defaultGuildId = event.extendedProperties?.private?.discordGuildId;
        for (const link of this.getEventLinks(event)) {
            links[link.id] = {
                eventId: event.id,
                calendarId,
                guildId: link.guildId || defaultGuildId
            };
        }
        await this.writeLinks(links);
        return links;
    }

/**
 * Executes listMeetups.
 * @returns {*|Promise<*>} Operation result.
 */
    async listMeetups(guildId = null) {
        const events = await googleCalendar.listEvents({
            privateExtendedProperty: 'discordMeetup=true',
            guildId
        });
        return (await Promise.all(events.map(event => this.toLinkedMeetup(event)))).filter(Boolean);
    }

/**
 * Executes findMeetupEvent.
 * @returns {*|Promise<*>} Operation result.
 */
    async findMeetupEvent(meetupId, guildId = null) {
        const calendars = await googleCalendar.listCalendars(guildId);
        logger.info('Searching Calendar metadata for meetup recovery', {
            meetupId,
            calendarCount: calendars.length
        });

        for (const calendar of calendars) {
            const events = await googleCalendar.listEvents({
                calendarId: calendar.id,
                privateExtendedProperty: 'discordMeetup=true',
                guildId
            });
            for (const event of events) {
                const properties = event.extendedProperties?.private || {};
                let links = [];
                try {
                    links = JSON.parse(properties.discordMeetupLinks || '[]');
                } catch {
                    logger.warn('Truncated meetup link list encountered during recovery', {
                        eventId: event.id,
                        calendarId: calendar.id
                    });
                }
                const hasIndividualLink = Object.prototype.hasOwnProperty.call(
                    properties,
                    `discordMeetupLink_${meetupId}`
                );
                const hasLegacyLink = properties.discordMeetupKey === meetupId ||
                    links.some(link => link.id === meetupId);
                if (hasIndividualLink || hasLegacyLink) {
                    logger.info('Meetup recovered from Calendar metadata', {
                        meetupId,
                        eventId: event.id,
                        calendarId: calendar.id
                    });
                    return { event, calendarId: calendar.id };
                }
            }
        }

        logger.warn('Meetup reference not found in accessible Calendar metadata', {
            meetupId,
            calendarCount: calendars.length
        });
        return undefined;
    }

/**
 * Executes get.
 * @returns {*|Promise<*>} Operation result.
 */
    async get(meetupId, fallbackLink, guildId = null) {
        const reference = await this.resolveMeetupReference(meetupId, fallbackLink, guildId);
        return reference ? this.toMeetup(reference.event, meetupId, fallbackLink) : undefined;
    }

/**
 * Executes resolveMeetupReference.
 * @returns {*|Promise<*>} Operation result.
 */
    async resolveMeetupReference(meetupId, fallbackLink, guildId = null) {
        const reference = this.readLinks()[meetupId];
        const resolvedGuildId = reference?.guildId || fallbackLink?.guildId || guildId;
        if (reference) {
            logger.debug('Resolving meetup using temporary reference', { meetupId, eventId: reference.eventId, calendarId: reference.calendarId });
            const event = await googleCalendar.getEvent(reference.eventId, reference.calendarId, resolvedGuildId);
            if (event) return { event, calendarId: reference.calendarId };
            logger.warn('Temporary meetup reference is stale; searching Calendar metadata', { meetupId, eventId: reference.eventId });
        }

        const recovered = await this.findMeetupEvent(meetupId, resolvedGuildId);
        if (!recovered) return undefined;

        const links = this.getEventLinks(recovered.event);
        if (fallbackLink && !links.some(link => link.id === meetupId)) {
            links.push({ id: meetupId, ...fallbackLink });
            const properties = {
                ...(recovered.event.extendedProperties?.private || {}),
                [`discordMeetupLink_${meetupId}`]: JSON.stringify(links[links.length - 1])
            };
            try {
                recovered.event = await googleCalendar.patchEvent(recovered.event.id, {
                    extendedProperties: { ...(recovered.event.extendedProperties || {}), private: properties }
                }, recovered.event.etag, recovered.calendarId, resolvedGuildId);
                await this.mirrorCalendarState(recovered.event, recovered.calendarId);
            } catch (error) {
                logger.warn('Unable to restore legacy meetup message metadata', { meetupId, eventId: recovered.event.id, status: error.status, error: error.message });
            }
        }

        await this.cacheEventLinks(recovered.event, recovered.calendarId);
        logger.info('Meetup reference recovered after local cache miss', {
            meetupId,
            eventId: recovered.event.id,
            calendarId: recovered.calendarId
        });
        return recovered;
    }

/**
 * Executes updatePrivateProperties.
 * @returns {*|Promise<*>} Operation result.
 */
    async updatePrivateProperties(meetupId, update, guildId = null) {
        let reference = this.readLinks()[meetupId];
        const resolvedGuildId = reference?.guildId || guildId;
        if (!reference) {
            const recovered = await this.resolveMeetupReference(meetupId, null, resolvedGuildId);
            if (!recovered) return undefined;
            reference = { eventId: recovered.event.id, calendarId: recovered.calendarId, guildId: resolvedGuildId };
        }
        for (let attempt = 0; attempt < 3; attempt++) {
            const eventId = reference?.eventId || meetupId;
            const calendarId = reference?.calendarId;
            logger.debug('Loading meetup event before metadata update', { meetupId, eventId, calendarId, attempt: attempt + 1 });
            const event = await googleCalendar.getEvent(eventId, calendarId, reference.guildId || resolvedGuildId);
            if (!event || event.extendedProperties?.private?.discordMeetup !== 'true') {
                logger.warn('Meetup event metadata could not be found', { meetupId, eventId, calendarId });
                return undefined;
            }

            const privateProperties = { ...(event.extendedProperties.private || {}) };
            update(privateProperties);
            logger.debug('Patching meetup metadata properties', {
                meetupId,
                eventId,
                changedPropertyCount: Object.keys(privateProperties).length,
                attempt: attempt + 1
            });
            try {
                const updatedEvent = await googleCalendar.patchEvent(eventId, {
                    extendedProperties: {
                        ...(event.extendedProperties || {}),
                        private: privateProperties
                    }
                }, event.etag, calendarId, reference.guildId || resolvedGuildId);
                await this.mirrorCalendarState(updatedEvent, calendarId);
                logger.debug('Meetup event metadata updated', { meetupId, eventId, calendarId, attempt: attempt + 1 });
                return this.toMeetup(updatedEvent, meetupId);
            } catch (error) {
                if (error.status === 412 && attempt < 2) {
                    logger.warn('Meetup event changed concurrently; retrying metadata update', { meetupId, eventId, attempt: attempt + 1 });
                    continue;
                }
                logger.error('Meetup event metadata update failed', { meetupId, eventId, status: error.status, error: error.message });
                throw error;
            }
        }
        return undefined;
    }

/**
 * Executes attachMessage.
 * @returns {*|Promise<*>} Operation result.
 */
    async attachMessage(meetupId, messageId, guildId = null) {
        const meetup = await this.updatePrivateProperties(meetupId, properties => {
            const linkKey = `discordMeetupLink_${meetupId}`;
            let link = {};
            try {
                link = JSON.parse(properties[linkKey] || '{}');
            } catch (error) {
                logger.warn('Unable to parse meetup message reference before attachment', { meetupId, error: error.message });
            }
            link.id = meetupId;
            link.messageId = messageId;
            properties[linkKey] = JSON.stringify(link);
            if (properties.discordMeetupKey === meetupId) properties.discordMessageId = messageId;
        }, guildId);
        if (meetup) logger.debug('Discord message attached to Calendar meetup', { meetupId, messageId: meetup.messageId });
        return meetup;
    }

/**
 * Executes setRsvp.
 * @returns {*|Promise<*>} Operation result.
 */
    async setRsvp(meetupId, userId, response, guildId = null) {
        if (!['going', 'notGoing', 'maybe'].includes(response)) {
            throw new Error('Choose a valid meetup RSVP response.');
        }
        if (!/^\d{1,24}$/.test(String(userId))) throw new Error('A valid Discord user ID is required.');
        const meetup = await this.updatePrivateProperties(meetupId, properties => {
            const key = `discordRsvps_${meetupId}`;
            let votes = Object.create(null);
            try {
                const stored = JSON.parse(properties[key] || '{}');
                if (stored && typeof stored === 'object' && !Array.isArray(stored)) {
                    for (const [storedUserId, storedResponse] of Object.entries(stored)) {
                        if (/^\d{1,24}$/.test(storedUserId) &&
                            ['g', 'n', 'm', 'going', 'notGoing', 'maybe'].includes(storedResponse)) {
                            votes[storedUserId] = storedResponse;
                        }
                    }
                }
            } catch (error) {
                logger.warn('Meetup RSVP metadata is invalid during update', { meetupId, error: error.message });
            }

            for (const [legacyKey, legacyResponse] of Object.entries(properties)) {
                if (!legacyKey.startsWith('discordRsvp_')) continue;
                const prefix = `discordRsvp_${meetupId}_`;
                const scoped = legacyKey.startsWith(prefix);
                const isPrimaryLegacy = properties.discordMeetupKey === meetupId &&
                    !legacyKey.slice('discordRsvp_'.length).includes('_');
                if (!scoped && !isPrimaryLegacy) continue;
                const legacyUserId = scoped
                    ? legacyKey.slice(prefix.length)
                    : legacyKey.slice('discordRsvp_'.length);
                if (/^\d{1,24}$/.test(legacyUserId) && !Object.prototype.hasOwnProperty.call(votes, legacyUserId)) {
                    votes[legacyUserId] = this.getRsvpChoice(legacyResponse) || legacyResponse;
                }
                delete properties[legacyKey];
            }

            const currentVote = { g: 'going', n: 'notGoing', m: 'maybe' }[votes[userId]] || votes[userId];
            if (currentVote === response) {
                delete votes[userId];
            } else {
                if (!currentVote && Object.keys(votes).length >= maxMeetupRsvps) {
                    const error = new Error('This meetup has reached its RSVP capacity.');
                    error.code = 'MEETUP_RSVP_LIMIT';
                    throw error;
                }
                votes[userId] = this.getRsvpChoice(response);
            }
            if (Object.keys(votes).length) properties[key] = JSON.stringify(votes);
            else delete properties[key];
            properties.discordMeetupUpdatedAt = new Date().toISOString();
        }, guildId);
        if (meetup) logger.info('Meetup RSVP updated on Google event', { meetupId, userId, response });
        return meetup;
    }
}

module.exports = new MeetupStore();
module.exports.MeetupStore = MeetupStore;
