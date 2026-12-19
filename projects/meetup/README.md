# Meetup and weather

The Meetup project adds a Google Calendar-backed RSVP post and the `/weather`
forecast command to DiscordBot v2. It follows the repository's CommonJS,
discord.js command discovery and shared Google Calendar OAuth utility. Meetup
configuration, recovery references, and bot-managed Calendar metadata are
stored in the owning guild's configured Google Sheets tables. Google Calendar
remains canonical for event content and RSVP metadata.

## Meetup commands

- `/meetup admin setup`: server owner or meetup admin optionally sets the
  fallback Calendar ID, post channel, and imperial/metric weather units.
- `/meetup access add`: meetup admin grants a user moderator or admin access.
- `/meetup access remove` and `/meetup access list`: manage and inspect the
  server's organizer allowlist. The last configured admin cannot be removed or
  demoted.
- `/meetup post`: a moderator or admin imports a Calendar event URL and posts
  its title, description, local time/time zone, location, weather, RSVP totals,
  and attendee mentions. An optional channel overrides the configured default.
  Recurring events post upcoming occurrences (up to 20 within 90 days).
- `/meetup refresh`: updates the linked post from the current Calendar event and
  refreshes weather. Supply the event URL; `message_id` selects a post if that
  event has multiple posts in the server.
- `/meetup status`: privately shows event status, weather, RSVP counts and
  attendees, and the Discord post link.

Meetup posts include **Going**, **Can't attend**, and **Maybe** buttons, plus
Refresh, Open map, and (when available) Open Calendar links. Each button carries
a `meetup:` custom ID containing that post's unique meetup key. A user's RSVP
switches to a newly selected response; clicking their current response removes
it. Calendar event metadata is the RSVP and event-link source of truth.

Organizer permissions are checked in the command handler. The guild owner and
IDs in `BOOTSTRAP_ADMIN_IDS` (comma-separated in the bot environment) are admins;
other organizers must be added with `/meetup access add`. Setup and access
administration require admin access; post, refresh, and status require moderator
or admin access.

## Weather

`/weather` searches Open-Meteo locations and presents forecast selectors.
Meetup weather uses the event location and scheduled time, with Open-Meteo
forecasts and geocoding (and Nominatim as a fallback). Missing or unresolved
locations and provider errors produce an actionable forecast message; dates
outside the provider's window include the dates currently covered. Weather
failures do not prevent a meetup from posting or RSVP updates.

## Local Google Calendar setup

Local development can use `credentials.json` and
`.google-token.json` in the application root:

1. Add Google OAuth Desktop credentials as `credentials.json`.
2. Run `npm run setup:google` and grant Calendar and Sheets access in the
   browser. The authorized account must be able to access the source calendar
   and edit the server's sheet.
3. Run `/admin setup google_sheet_url:<share link>` and provide an editable
   Google Sheets share link for this server.
4. Optionally set `GOOGLE_CALENDAR_ID` and `GOOGLE_CALENDAR_NAME` in `.env`.
5. Share event calendars with the account authorized by the bot, with edit
   access. Meetup metadata is written to the source Calendar event.
6. In Discord, run `/meetup admin setup`, then grant organizers access.

## Hosted setup

For browser-based per-server authorization, configure the OAuth Web client ID,
secret, and public callback URL in the host dashboard once. A Discord server
owner then runs `/admin google-auth action:connect` and completes Google
consent in their browser. Run `/admin setup google_sheet_url:<share link>` to
connect the server's spreadsheet. Share that sheet with the authorized account
as **Editor**, and each event's source Calendar with it as **Writer** so the bot
can read event details and update RSVP metadata.

On ephemeral hosts such as Render's free tier, the local token and spreadsheet
mapping files may be wiped on redeploy. After a wipe, reconnect with
`/admin google-auth action:connect` and rerun `/admin setup` in Discord; the
existing sheet data is restored before local state is mirrored. No CLI is
needed after deployment. Host-managed service-account/OIDC auth remains
available as an alternative shared identity.

Run `/admin google-auth action:status` to see which type of identity is active.
If it reports a service account, share the source Calendar with the displayed
service-account email using **Make changes to events**, and share the Sheet as
Editor. Alternatively, the server owner can connect a Google account that
already has access using `/admin google-auth action:connect`; a saved
per-server connection takes priority over the shared host identity. If it is
lost on redeploy, the bot falls back to the host identity and may need to be
reconnected. Google authorization commands remain available if Sheets cannot
be loaded.

## Google Calendar diagnostics

If Calendar requests fail, check the host logs for `Google OAuth callback
failed`, `Google OAuth access token request failed`, or `Google Calendar API
request failed`. The structured fields identify the Discord server, failing
stage, auth source, HTTP status, and Google's error/provider message. A
`GOOGLE_OAUTH_INVALID_GRANT` error requires reconnecting with
`/admin google-auth action:connect`. A Calendar `403` usually means the
authorized account needs access to the source Calendar; a `404` can mean the
event or Calendar is missing or inaccessible. Share the relevant error entry
when reporting a problem, but never share OAuth codes, access/refresh tokens,
authorization headers, or client secrets.

Event URLs normally identify their own Calendar. The configured default
Calendar ID is an optional fallback for supported event URLs that omit their
calendar context. Guild configuration is persisted separately and does not
need to be set up again after a bot restart.

## Local persistence

Guild defaults, allowlists, and Calendar recovery references are stored under
the platform-aware application cache directory resolved by `AppPaths`, or
under `TMP_PATH/discord-bot-APP_ID/cache/meetup/` when configured. Writes use
temporary files and atomic renames. Calendar event `extendedProperties.private`
stores per-post Discord references and compact RSVP maps capped at 25 attendees
per post to stay within Calendar metadata limits; ETag conflicts are re-read
and retried.

On hosts with durable local storage, configured guild state is written to
Google Sheets before updating local cache files; startup and interactions
hydrate the cache from those tables. If Sheets is unavailable, state-changing
operations are blocked and the error is reported. Google Calendar remains canonical for event content and RSVP
metadata; the Sheets tables store its bot-managed `discord*` metadata, including
meetup links and RSVP maps.

The `/weather` command uses the shared request/cache utilities. Tests are run
with `npm test` from the application root; Meetup coverage is in `test.js`.
