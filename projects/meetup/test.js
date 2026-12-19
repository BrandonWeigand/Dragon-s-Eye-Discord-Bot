/**
 * @file projects/meetup/test.js
 * @summary Node test suite for this project.
 * @description Maintained source file in the DiscordBot v2 CommonJS application.
 */

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const googleCalendar = require('../../utils/google/calendar');
const googleMaps = require('../../utils/google/maps');
const logger = require('../../utils/logger');
const meetupCommand = require('./meetup.discord-command');
const MeetupConfigStore = require('./MeetupConfigStore').MeetupConfigStore;
const meetupConfig = require('./MeetupConfigStore');
const sheetsStateMirror = require('../../utils/google/sheets');
const MeetupStore = require('./MeetupStore');

test('Google Maps parser reads coordinates and location names', () => {
    assert.deepEqual(googleMaps.parseLocation('37.7749, -122.4194'), {
        name: '37.7749, -122.4194',
        latitude: 37.7749,
        longitude: -122.4194,
        googleMapsUrl: null
    });

    const location = googleMaps.parseLocation('https://www.google.com/maps/place/Golden+Gate+Park');
    assert.equal(location.name, 'Golden Gate Park');
    assert.equal(location.googleMapsUrl, 'https://www.google.com/maps/place/Golden+Gate+Park');
});

test('Google Calendar parses event links with embedded calendar IDs', () => {
    const eventReference = Buffer.from('event-id calendar@example.test').toString('base64url');
    const parsed = googleCalendar.parseEventReference(
        `https://calendar.google.com/calendar/event?eid=${eventReference}`
    );

    assert.equal(parsed.eventId, 'event-id');
    assert.equal(parsed.calendarId, 'calendar@example.test');
});

test('Google Calendar parses a template link using its full source calendar ID', () => {
    const eventId = '2mnev8rjsut4q7a48ee8q8pd2h';
    const calendarId = 'c86d83cb849df9f64b3e8aa19f1a95444710bfed006645040c2a8f32be24865b@group.calendar.google.com';
    const encoded = Buffer.from(`${eventId} ${calendarId.replace('@group.calendar.google.com', '@g')}`).toString('base64url');
    const parsed = googleCalendar.parseEventReference(
        `https://calendar.google.com/calendar/event?action=TEMPLATE&tmeid=${encoded}&tmsrc=${encodeURIComponent(calendarId)}`
    );
    assert.equal(parsed.eventId, eventId);
    assert.equal(parsed.calendarId, calendarId);
});

test('inaccessible event guidance identifies the active service account', () => {
    const originalGetAuthIdentity = googleCalendar.getAuthIdentity;
    try {
        googleCalendar.getAuthIdentity = () => ({
            source: 'service_account',
            email: 'bot@example.iam.gserviceaccount.com'
        });
        const message = meetupCommand.helpers.calendarNotFoundMessage('123');
        assert.match(message, /bot@example\.iam\.gserviceaccount\.com/);
        assert.match(message, /Make changes to events/);
        assert.match(message, /\/admin google-auth action:connect/);

        googleCalendar.getAuthIdentity = () => ({ source: 'guild_oauth', email: null });
        assert.match(meetupCommand.helpers.calendarNotFoundMessage('123'), /\/admin google-auth action:status/);
    } finally {
        googleCalendar.getAuthIdentity = originalGetAuthIdentity;
    }
});

test('/meetup post reports the service account when an event cannot be accessed', async () => {
    const saved = {
        access: meetupConfig.getAccessLevel,
        config: meetupConfig.get,
        configured: MeetupStore.isConfigured,
        getEvent: googleCalendar.getEvent,
        identity: googleCalendar.getAuthIdentity
    };
    const eventId = 'event-id';
    const calendarId = 'source@group.calendar.google.com';
    const eventUrl = `https://calendar.google.com/calendar/event?tmeid=${Buffer.from(`${eventId} source@g`).toString('base64url')}&tmsrc=${encodeURIComponent(calendarId)}`;
    meetupConfig.getAccessLevel = () => 'admin';
    meetupConfig.get = () => ({});
    MeetupStore.isConfigured = () => true;
    googleCalendar.getEvent = async (id, calendar, guild) => {
        assert.deepEqual([id, calendar, guild], [eventId, calendarId, '123']);
        return undefined;
    };
    googleCalendar.getAuthIdentity = () => ({ source: 'service_account', email: 'bot@example.iam.gserviceaccount.com' });
    const interaction = {
        guildId: '123',
        user: { id: 'owner' },
        guild: { ownerId: 'owner' },
        channelId: 'channel',
        inGuild: () => true,
        options: {
            getSubcommandGroup: () => null,
            getSubcommand: () => 'post',
            getString: () => eventUrl,
            getChannel: () => ({ id: 'channel', isTextBased: () => true, send() {} })
        },
        async deferReply(payload) { this.deferredPayload = payload; },
        async editReply(message) { this.response = message; }
    };
    try {
        await meetupCommand.execute(interaction);
        assert.ok(interaction.deferredPayload.flags);
        assert.match(interaction.response, /bot@example\.iam\.gserviceaccount\.com/);
        assert.match(interaction.response, /\/admin google-auth action:connect/);
    } finally {
        meetupConfig.getAccessLevel = saved.access;
        meetupConfig.get = saved.config;
        MeetupStore.isConfigured = saved.configured;
        googleCalendar.getEvent = saved.getEvent;
        googleCalendar.getAuthIdentity = saved.identity;
    }
});

test('Google Calendar rejects URLs without event references', () => {
    assert.throws(
        () => googleCalendar.parseEventReference('https://calendar.google.com/calendar'),
        /Use an event link/
    );
});

test('Google Calendar 404 diagnostics explain inaccessible source calendars', async () => {
    const originalRequest = googleCalendar.request;
    const originalWarn = logger.warn;
    let warning;
    googleCalendar.request = async () => {
        const error = new Error('Not Found');
        error.status = 404;
        throw error;
    };
    logger.warn = (message, metadata) => {
        warning = { message, metadata };
    };

    try {
        assert.equal(await googleCalendar.getEvent('event-id', 'calendar@example.test'), undefined);
        assert.equal(warning.message, 'Google Calendar event not found or inaccessible');
        assert.match(warning.metadata.accessHint, /share the source calendar/);
    } finally {
        googleCalendar.request = originalRequest;
        logger.warn = originalWarn;
    }
});

test('Meetup event references fall back to the configured guild calendar ID', () => {
    const encodedEventId = Buffer.from('event-id').toString('base64url');
    const reference = meetupCommand.helpers.parseMeetupEventReference(
        `https://calendar.google.com/calendar/event?eid=${encodedEventId}`,
        'guild-calendar@example.test'
    );

    assert.equal(reference.eventId, 'event-id');
    assert.equal(reference.calendarId, 'guild-calendar@example.test');
});

test('Meetup store converts all-day Calendar events', () => {
    assert.deepEqual(
        MeetupStore.getLocalDateTime({ date: '2026-12-03' }, { date: '2026-12-04' }, 'UTC'),
        {
            date: '2026-12-03',
            endDate: '2026-12-04',
            time: 'All day',
            endTime: '',
            allDay: true
        }
    );
});

test('Meetup store restores RSVP and linked meetup details from event metadata', () => {
    const meetup = MeetupStore.toMeetup({
        id: 'event-id',
        summary: 'Community Meetup',
        start: { date: '2026-12-03' },
        end: { date: '2026-12-04' },
        location: '37.7749, -122.4194',
        extendedProperties: {
            private: {
                discordMeetup: 'true',
                discordMeetupKey: 'meetup-id',
                discordGuildId: 'guild-id',
                discordChannelId: 'channel-id',
                discordMessageId: 'message-id',
                discordCreatorId: 'creator-id',
                'discordRsvps_meetup-id': JSON.stringify({
                    '123456789012345678': 'g',
                    '223456789012345678': 'n'
                }),
                discordRsvp_323456789012345678: 'maybe'
            }
        }
    });

    assert.equal(meetup.id, 'meetup-id');
    assert.equal(meetup.name, 'Community Meetup');
    assert.deepEqual(meetup.rsvps, {
        going: ['123456789012345678'],
        notGoing: ['223456789012345678'],
        maybe: ['323456789012345678']
    });
    assert.equal(meetup.latitude, 37.7749);
    assert.equal(meetup.longitude, -122.4194);
});

test('Meetup RSVP metadata is isolated per linked meetup post', () => {
    const event = {
        id: 'event-id',
        start: { date: '2026-12-03' },
        end: { date: '2026-12-04' },
        extendedProperties: {
            private: {
                discordMeetup: 'true',
                discordMeetupKey: 'meetup-a',
                'discordMeetupLink_meetup-a': JSON.stringify({ id: 'meetup-a', guildId: 'guild-a' }),
                'discordMeetupLink_meetup-b': JSON.stringify({ id: 'meetup-b', guildId: 'guild-b' }),
                'discordRsvps_meetup-a': JSON.stringify({ '123456789012345678': 'g' }),
                'discordRsvps_meetup-b': JSON.stringify({ '223456789012345678': 'm' })
            }
        }
    };

    assert.deepEqual(MeetupStore.toMeetup(event, 'meetup-a').rsvps, {
        going: ['123456789012345678'],
        notGoing: [],
        maybe: []
    });
    assert.deepEqual(MeetupStore.toMeetup(event, 'meetup-b').rsvps, {
        going: [],
        notGoing: [],
        maybe: ['223456789012345678']
    });
});

test('Meetup startup mirror resolves existing Calendar references once per event', async () => {
    const store = new MeetupStore.MeetupStore();
    const originalGetEvent = googleCalendar.getEvent;
    const fetched = [];
    const mirrored = [];
    store.readLinks = () => ({
        'meetup-a': { eventId: 'event-1', calendarId: 'calendar-1', guildId: 'guild-one' },
        'meetup-b': { eventId: 'event-1', calendarId: 'calendar-1', guildId: 'guild-one' },
        'meetup-c': { eventId: 'event-2' }
    });
    googleCalendar.getEvent = async (eventId, calendarId, guildId) => {
        fetched.push([eventId, calendarId, guildId]);
        return {
            id: eventId,
            extendedProperties: {
                private: { discordMeetup: 'true', discordGuildId: guildId }
            }
        };
    };
    store.mirrorCalendarState = async (event, calendarId) => {
        mirrored.push([event.id, calendarId]);
    };

    try {
        await store.mirrorExistingCalendarState();
    } finally {
        googleCalendar.getEvent = originalGetEvent;
    }

    assert.deepEqual(fetched, [['event-1', 'calendar-1', 'guild-one']]);
    assert.deepEqual(mirrored, [['event-1', 'calendar-1']]);
});

test('Meetup command exposes post, refresh, status, access, and setup subcommands', () => {
    const serialized = meetupCommand.data.toJSON();
    assert.deepEqual(serialized.options.map(option => option.name), ['post', 'refresh', 'status', 'access', 'admin']);
    assert.deepEqual(serialized.options[3].options.map(option => option.name), ['add', 'remove', 'list']);
    assert.equal(serialized.options[4].options[0].name, 'setup');
    assert.equal(serialized.options[4].options[0].options[0].required, false);
});

test('Meetup component IDs are unique to each meetup and response', () => {
    const components = meetupCommand.helpers.buildComponents({
        id: 'meetup-unique-123',
        status: 'confirmed',
        rsvps: { going: [], notGoing: [], maybe: [] },
        location: { name: 'Test Venue' },
        calendarUrl: 'https://calendar.google.com/calendar/event?eid=test'
    });
    const ids = components.flatMap(row => row.toJSON().components)
        .filter(component => component.custom_id)
        .map(component => component.custom_id);

    assert.equal(ids.length, 4);
    assert.equal(new Set(ids).size, ids.length);
    assert.ok(ids.every(id => id.startsWith('meetup:') && id.includes('meetup-unique-123')));
});

test('Meetup weather explains when an event falls outside forecast coverage', async () => {
    const meetup = {
        id: 'future-event',
        date: '2026-12-30',
        time: '18:00',
        timeZone: 'UTC',
        allDay: false,
        latitude: 37.7749,
        longitude: -122.4194
    };
    const weather = await meetupCommand.helpers.getWeatherForecast(
        meetup,
        false,
        'imperial',
        async () => ({ hourly: { time: ['2026-12-01T00:00'] } })
    );

    assert.match(weather.summary, /beyond current forecast coverage/);
    assert.match(weather.summary, /through 2026-12-01/);
    assert.doesNotMatch(weather.summary, /forecast unavailable/i);

    const dailyWeather = await meetupCommand.helpers.getWeatherForecast({
        ...meetup,
        allDay: true,
        endDate: '2026-12-31'
    }, false, 'imperial', async () => ({ daily: { time: ['2026-12-01'] } }));
    assert.match(dailyWeather.summary, /2026-12-30: beyond current forecast coverage/);
    assert.doesNotMatch(dailyWeather.summary, /forecast unavailable/i);
});

test('Meetup weather reports network failures in user-friendly language', async () => {
    const weather = await meetupCommand.helpers.getWeatherForecast({
        id: 'network-failure',
        date: '2026-12-03',
        time: '18:00',
        timeZone: 'UTC',
        allDay: false,
        latitude: 37.7749,
        longitude: -122.4194
    }, false, 'imperial', async () => {
        throw new Error('fetch failed');
    });

    assert.match(weather.summary, /weather service could not be reached/i);
    assert.doesNotMatch(weather.summary, /fetch failed/i);
});

test('Meetup component routing supports current and previously posted RSVP IDs', () => {
    assert.deepEqual(
        meetupCommand.helpers.parseMeetupComponentId('meetup:rsvp:meetup-123:going'),
        { action: 'rsvp', meetupId: 'meetup-123', response: 'going' }
    );
    assert.deepEqual(
        meetupCommand.helpers.parseMeetupComponentId('meetup:rsvp:notGoing:meetup-123'),
        { action: 'rsvp', meetupId: 'meetup-123', response: 'notGoing' }
    );
});

test('Meetup RSVP changes switch responses and clicking the same response toggles off', async () => {
    const store = new MeetupStore.MeetupStore();
    let properties = {
        discordMeetupKey: 'meetup-id',
        discordRsvp_123456789012345678: 'going'
    };
    store.updatePrivateProperties = async (meetupId, update) => {
        update(properties);
        return { properties };
    };

    await store.setRsvp('meetup-id', '123456789012345678', 'maybe');
    assert.deepEqual(JSON.parse(properties['discordRsvps_meetup-id']), { '123456789012345678': 'm' });
    assert.equal(Object.hasOwn(properties, 'discordRsvp_123456789012345678'), false);
    assert.ok(properties.discordMeetupUpdatedAt);

    await store.setRsvp('meetup-id', '123456789012345678', 'maybe');
    assert.equal(Object.hasOwn(properties, 'discordRsvps_meetup-id'), false);
});

test('Meetup RSVP metadata is compact and enforces the event RSVP capacity', async () => {
    const store = new MeetupStore.MeetupStore();
    const votes = Object.fromEntries(Array.from({ length: 25 }, (_, index) => [`12345678901234${String(index).padStart(4, '0')}`, 'g']));
    let properties = { 'discordRsvps_meetup-id': JSON.stringify(votes) };
    store.updatePrivateProperties = async (meetupId, update) => {
        update(properties);
        return { properties };
    };

    await assert.rejects(
        store.setRsvp('meetup-id', '923456789012345678', 'going'),
        error => error.code === 'MEETUP_RSVP_LIMIT'
    );
    assert.equal(Object.keys(JSON.parse(properties['discordRsvps_meetup-id'])).length, 25);
});

test('Meetup configuration is guild-isolated and protects the last admin', async t => {
    const directory = fs.mkdtempSync(path.join(__dirname, '.meetup-test-'));
    t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
    const configPath = path.join(directory, 'guilds.json');
    const store = new MeetupConfigStore(configPath);

    await store.setup('guild-a', {
        defaultCalendarId: 'calendar-a@example.test',
        defaultChannelId: 'channel-a',
        weatherUnits: 'metric'
    });
    await store.setup('guild-b', { defaultChannelId: 'channel-b' });
    await store.addAccess('guild-a', 'admin-1', 'admin', '', 'owner');
    await store.addAccess('guild-a', 'moderator-1', 'moderator', 'Organizer', 'admin-1');

    assert.equal(store.get('guild-a').weather_units, 'metric');
    assert.equal(store.get('guild-b').default_calendar_id, '');
    assert.equal(new MeetupConfigStore(configPath).get('guild-b').default_channel_id, 'channel-b');
    assert.equal(store.getAccessLevel('guild-a', 'moderator-1', 'owner-id'), 'moderator');
    assert.equal((await store.removeAccess('guild-a', 'admin-1')).lastAdmin, true);
    assert.equal((await store.addAccess('guild-a', 'admin-1', 'moderator')).lastAdmin, true);
    assert.equal((await store.removeAccess('guild-a', 'moderator-1')).removed, true);

    fs.writeFileSync(configPath, '{invalid');
    assert.throws(() => store.readAll(), /could not be read/);
});

test('configured Sheets write failures do not update the local Meetup config', async t => {
    const directory = fs.mkdtempSync(path.join(__dirname, '.meetup-sheets-failure-'));
    t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
    const configPath = path.join(directory, 'guilds.json');
    const store = new MeetupConfigStore(configPath);
    const originalIsConfigured = sheetsStateMirror.isConfigured;
    const originalWriteSnapshot = sheetsStateMirror.writeSnapshot;
    sheetsStateMirror.isConfigured = () => true;
    sheetsStateMirror.writeSnapshot = async () => {
        const error = new Error('test Sheets outage');
        error.code = 'GOOGLE_SHEETS_WRITE_FAILED';
        throw error;
    };
    try {
        await assert.rejects(
            store.setup('123', { defaultCalendarId: 'calendar@example.test' }),
            /test Sheets outage/
        );
        assert.equal(fs.existsSync(configPath), false);
        assert.equal(store.get('123').default_calendar_id, '');
    } finally {
        sheetsStateMirror.isConfigured = originalIsConfigured;
        sheetsStateMirror.writeSnapshot = originalWriteSnapshot;
    }
});
