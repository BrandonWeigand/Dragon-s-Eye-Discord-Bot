# Meetup feature project developer documentation

This specification describes the Meetup feature as implemented in DiscordBot v2.
The original Worker, KV, and remote Discord REST concepts are replaced by the
existing Node.js application, discord.js command/event discovery, shared Google
Calendar OAuth utility, local JSON caches, and the owning guild's Google Sheets
database.

## Architecture and files

`meetup.discord-command.js` is discovered recursively by the v2 command loader.
It registers the `/meetup` root command with `post`, `refresh`, `status`,
`access`, and `admin` subcommands and handles `meetup:` button interactions
through the existing `interactionCreate` event router. No separate Worker
manifest/router or project-specific REST client is used.

- `MeetupStore.js` reads Calendar events, maps event fields to meetup cards,
  persists RSVP/link metadata, and recovers meetup references.
- `MeetupConfigStore.js` persists guild defaults and organizer access.
- `weather.discord-command.js` implements `/weather`; meetup forecast and
  geocoding helpers share the existing `restManager` cache.
- `../../utils/google/calendar.js` handles OAuth, event links, Calendar API
  requests, and ETag-based patches.
- `../../utils/google/maps.js` parses map URLs, place names, and coordinates.

Google Calendar remains canonical for event title, description, dates, time
zone, location, status, and RSVP metadata. Guild configuration and recovery
references are stored in the owning guild's Google Sheets tables with local
JSON caches. Bot-managed Calendar RSVP/link metadata is also written to Sheets.

## Guild setup and access control

`/meetup admin setup` stores a guild's optional `default_calendar_id`,
`default_channel_id`, and `weather_units` (`imperial` or `metric`). The command
does not overwrite optional values when those options are omitted, and the
Calendar ID is not required for setup. Event URLs select their own Calendar
when they carry a calendar ID; the configured default is the fallback for
supported event URLs without one. Configuration is persisted per guild across
bot restarts.

Access is scoped by guild:

- The guild owner and configured `BOOTSTRAP_ADMIN_IDS` are admins.
- `/meetup access add` grants an individual `moderator` or `admin` level.
- Moderators and admins can post, refresh, and view status.
- Admins can setup defaults and add, remove, or list organizers.
- The last configured admin cannot be removed or demoted.

The implementation authorizes in the command handler rather than relying on
Discord command visibility flags. This also applies to component refresh and
RSVP buttons: meetup post ownership and message/guild/channel IDs are verified
against Calendar metadata before a component mutates or edits anything.

## Event import and Discord card

`/meetup post event_url [channel]` parses an event URL, loads the authoritative
event, optionally expands up to 20 upcoming occurrences over 90 days, and posts
to the explicit channel, configured default, or invoking channel. Event title,
description, time, time zone, status, location, and Calendar link are rendered
from the event. Meetup-specific parsed location data is retained as metadata so
map and forecast links can use coordinates without replacing Calendar edits.

The card shows local start/end time, venue, Going / Can't attend / Maybe counts
and attendee mentions, event cancellation status, and weather when available.
Controls are split into two Discord action rows: RSVP buttons and utility/link
buttons. Custom IDs are unique per meetup:

- `meetup:rsvp:<meetup-id>:going`
- `meetup:rsvp:<meetup-id>:notGoing`
- `meetup:rsvp:<meetup-id>:maybe`
- `meetup:refresh:<meetup-id>`

The interaction handler also accepts the prior
`meetup:rsvp:<response>:<meetup-id>` order so existing Discord posts remain
usable after command updates.

`/meetup refresh event_url [message_id]` re-reads the Calendar event and updates
the corresponding server post. The optional message ID disambiguates multiple
posts associated with one event. The in-card Refresh button also rehydrates the
event by its stored unique meetup ID. `/meetup status event_url` privately
reports event status, RSVP totals and members, current weather, and the post
link without publishing or editing a message.

## Weather enrichment

Meetup weather resolves the Calendar location from coordinates, Google Maps
links, Open-Meteo geocoding, or Nominatim fallback. It selects a daily forecast
for all-day or multi-day events and an hourly forecast for timed events, and
formats temperatures and wind in the guild's configured units. Weather lookup
is best-effort: missing/virtual locations, geocoding failures, provider errors,
and dates outside forecast coverage produce a clear unavailable message rather
than blocking event import or RSVP. The existing `/weather` command behavior
remains separate and unchanged.

## Calendar metadata and RSVP behavior

The Calendar event's `extendedProperties.private` stores a managed marker,
per-post `discordMeetupLink_<meetup-id>` JSON entries (guild, channel, message,
creator, Calendar), legacy fields where needed for compatibility, parsed
location data, and a compact `discordRsvps_<meetup-id>` JSON object mapping
user IDs to `g`, `n`, or `m` (`going`, `notGoing`, or `maybe`). This keying
isolates votes when the same Calendar event is shared to more than one guild or
posted more than once. RSVP maps are capped at 25 attendees per meetup post to
stay within Calendar metadata limits. Legacy `discordRsvp_<user-id>` and
per-attendee scoped properties are read and migrated for compatibility.
`discordMeetupUpdatedAt` records RSVP mutation time.

On every button click the store re-reads the event, changes the clicking user's
single RSVP property (switching choice or toggling the current choice off),
then patches Calendar metadata using the event ETag. HTTP 412 conflicts are
retried against a newly read event up to three attempts, preserving other
users' votes. A bounded RSVP count prevents exhausting Calendar's event
metadata property quota. After a successful mutation, the bot updates the card
with fresh totals. Cancelled events disable buttons and reject further votes.

Local meetup recovery references and guild configuration are stored under the
platform-aware application cache directory resolved by `AppPaths` (or under
`TMP_PATH/discord-bot-APP_ID/cache/meetup/` when configured). Calendar metadata
can reconstruct a missing local reference. Files use restrictive permissions
and are written through unique temporary files followed by atomic rename.
Local configuration read/modify/write awaits the owning guild's Sheets write
before updating the cache. Guild interactions are serialized in-process to
avoid racing state updates. Calendar ETags protect shared event changes across
concurrent requests/processes. Meetup config, recovery references, and
bot-managed Calendar metadata are written to normalized Sheets tables for the
owning Discord guild; metadata is filtered by guild when one Calendar event is
linked from multiple servers. Calendar remains canonical for event content and
RSVP metadata. Transient caches are excluded.

## Environment and onboarding

Local development may use application-level Google OAuth files. Hosted servers
can connect a separate Google account for each Discord guild through the
Discord UI:

1. For local development, put desktop OAuth client credentials in root
   `credentials.json` and run `npm run setup:google`.
2. For hosted use, set the OAuth Web client ID, secret, and callback URL in
   the host dashboard, then have the server owner run
   `/admin google-auth action:connect` and authorize in their browser.
3. Optionally configure `GOOGLE_CALENDAR_ID`, `GOOGLE_CALENDAR_NAME`, and
   `BOOTSTRAP_ADMIN_IDS` in the application environment.
4. Ensure the authorized Google account can edit source event calendars.
5. Run `/admin setup google_sheet_url:<share link>` with a sheet editable by
   the authorized account.
6. Run `/meetup admin setup` as server owner/bootstrap/admin, then grant
   organizers through `/meetup access add`.
7. Publish a Calendar event with a date/time and location; run
   `/meetup post event_url` to create the RSVP card.

No weather API key or Cloudflare Worker bindings are required. Google Sheets
is authoritative for configured guild state, with local JSON as a cache.
Google Calendar remains canonical for event content and RSVP metadata. Failed
Sheets reads or writes block configured guild operations.

## Tests

The focused suite `projects/meetup/test.js` covers Calendar URL parsing,
location parsing, Calendar-to-meetup mapping, command registration, unique
component IDs, RSVP switching/toggling, guild isolation, and access lockout
protection. Run the project and app suites from the repository root with
`npm test`.
