# DiscordBot v2

DiscordBot v2 is a Node.js Discord bot using `discord.js` v14. It loads slash commands and Discord events from convention-based filenames, deploys guild slash commands through the Discord REST API, and writes operational logs and cache data to the local filesystem.

## Architecture

```text
app.js
  -> loads .env
  -> initializes Logger
  -> initializes file CacheManager
  -> constructs DiscordBot

DiscordBot
  -> loads events/*.discord-event.js
  -> recursively loads *.discord-command.js
  -> deploys guild slash commands
  -> logs in to Discord

interactionCreate event
  -> finds command by interaction.commandName
  -> calls command.execute(interaction)
```

Global runtime objects are:

- `CONFIG`: result of `dotenv.config()`
- `LOGGER`: shared logger
- `CACHE_MANAGER`: shared filesystem cache
- `DISCORD_BOT`: shared Discord bot instance

## Repository layout

```text
app.js                         Startup entry point
events/                        App-wide, shared, and diagnostic event handlers
projects/
  admin-commands/
    events/                    Announcement confirmation and cancellation
  WouldYouRather/              Scenario management, Elo rankings, and timed polls
    events/                    Project-only event handlers
  skillTree/                   Achievements, EXP progression, and moderator tools
    events/                    Project-only event handlers (when needed)
  meetup/                      Meetup and Weather commands, plus project-local storage
    events/                    Project-only event handlers (when needed)
utils/
  discordbot.js                Client, command, event, and deployment logic
  cacheManager.js              JSON file cache and recursive file discovery
  logger.js                    Console/file logging
  restManager.js               HTTP fetch wrapper with GET caching
  appPaths.js                  Platform-aware app cache and log paths
  google/
    calendar.js                Google Calendar OAuth/REST utility
    maps.js                    Google Maps URL/coordinate parser
    sheets.js                  Google Sheets relational database integration
```

## Requirements

- Node.js
- A Discord application and bot token
- The bot added to a test guild
- Permission to register guild application commands

The package declares `discord.js`, `dotenv`, and the Google Calendar OAuth dependencies.

## Configuration

Create a `.env` file in the application root:

```dotenv
DISCORD_TOKEN=your_bot_token
APP_ID=your_discord_application_id
PUBLIC_KEY=your_discord_public_key
SERVER_ID=your_test_guild_id
DEBUG_LVL=INFO
TMP_PATH=C:/temp
```

| Variable | Purpose |
|---|---|
| `DISCORD_TOKEN` | Discord bot login and REST authentication |
| `APP_ID` | Discord application ID used for command deployment |
| `PUBLIC_KEY` | Discord public key; reserved by the application configuration |
| `SERVER_ID` | Guild ID used for guild-scoped command deployment |
| `DEBUG_LVL` | Log threshold: `DEBUG`, `INFO`, `EVENT`, `WARN`, `ERROR`, or `NONE` |
| `TMP_PATH` | Base directory for logs and cache files |
| `GOOGLE_CREDENTIALS_PATH` | Google OAuth Desktop credential JSON path. Relative paths resolve from the application root. |
| `GOOGLE_TOKEN_PATH` | Google OAuth refresh-token JSON path. Relative paths resolve from the application root. |
| `GOOGLE_OAUTH_CLIENT_ID` | Google Cloud OAuth **Web application** client ID used by Discord-driven authorization. |
| `GOOGLE_OAUTH_CLIENT_SECRET` | Secret for the OAuth Web application client; configure only in the host's secret settings. |
| `GOOGLE_OAUTH_REDIRECT_URI` | Public HTTPS callback URL, exactly `https://<host>/google/oauth/callback`; register it in the Google OAuth client. |
| `GOOGLE_GUILD_TOKEN_DIR` | Directory for per-server Google OAuth token files. Defaults to `.google-guild-tokens` under the application root. |
| `GCP_WORKLOAD_IDENTITY_PROVIDER` | Render-managed GCP workload identity provider resource name; Render configures `GOOGLE_APPLICATION_CREDENTIALS` automatically. |
| `GCP_SERVICE_ACCOUNT_EMAIL` | Optional service account for Render OIDC impersonation. |
| `GOOGLE_SERVICE_ACCOUNT_JSON` | Full key-based service-account JSON. Use this on Render workspaces without managed OIDC. |
| `GOOGLE_SHEETS_GUILD_SPREADSHEETS_JSON` | Optional fallback JSON map of Discord guild IDs to spreadsheet IDs; Discord `/admin setup` mappings take precedence while present locally. |
| `GOOGLE_CALENDAR_ID` | Optional non-primary Google Calendar ID. |
| `GOOGLE_CALENDAR_NAME` | Display name used when creating a dedicated Google Calendar. |

When `TMP_PATH` is set, the logger writes to `TMP_PATH/discord-bot-APP_ID/bot.log` and the cache manager writes to `TMP_PATH/discord-bot-APP_ID/cache/`. When it is unset, the app uses the platform's per-user cache and log locations (for example `%LOCALAPPDATA%` on Windows and `$XDG_CACHE_HOME` or `~/.cache` on Linux). Missing `APP_ID` values use the stable `discordbot-v2` directory name.

Do not commit real credentials or tokens.

## Run locally

Install dependencies:

```powershell
npm install
```

Start the bot:

```powershell
node app.js
```

Startup logs Discord server diagnostics, starts guild command deployment, and then attempts to log in. Guild slash commands are deployed only when their command-definition hash differs from the cached hash.

## Application setup

Run all application setup modules:

```powershell
npm run setup
```

Run the Google Calendar setup module independently:

```powershell
npm run setup:google
```

`npm run setup:google` remains available for local development. On a hosted deployment, the Google OAuth Web client settings are supplied once through the host's secret/environment dashboard; no command-line access is needed after deployment.

For browser-based setup, create a Google Cloud OAuth client of type **Web application**, register the public callback URL as an authorized redirect URI, enable the Calendar and Sheets APIs, and set `GOOGLE_OAUTH_CLIENT_ID`, `GOOGLE_OAUTH_CLIENT_SECRET`, and `GOOGLE_OAUTH_REDIRECT_URI` in the host dashboard. The redirect URI must use the exact `/google/oauth/callback` path. Then a Discord server owner runs `/admin google-auth action:connect`, opens the private sign-in link in a browser, and grants access. `/admin google-auth action:status` reports the connection state; `action:disconnect` removes the saved local token. The Google account must be shared as Editor on that server's spreadsheet and have Reader/Writer access to the relevant Calendar.

The OAuth callback stores a separate refresh token for each Discord server. The bot uses that server's token for its Sheets and Calendar requests. Token files are AES-GCM encrypted using a key derived from the OAuth client secret and use owner-only filesystem permissions where supported; keep the secret private and do not expose the token directory. Rotating the OAuth client secret requires reconnecting the servers. If the host wipes its local filesystem, the owner can reconnect from Discord. Google OAuth uses a signed, expiring state value, so the browser callback can still complete if the host restarts between opening the sign-in link and returning from Google.

Persistent state uses a separate Google spreadsheet for each configured Discord server. Run `/admin setup google_sheet_url:<share link>` in each server and share an editable Google Sheets URL; the bot extracts its spreadsheet ID, creates/validates the database tabs, and saves the server-to-sheet mapping locally. Each tab represents a table (for example `wyr_scenarios`, `wyr_polls`, and `wyr_votes`), with one row per record and guild/parent IDs on related rows. Audit payloads and other naturally nested values use JSON cells; whole project snapshots are not stored in a state blob. Once configured, Sheets is authoritative: startup and regular guild interactions hydrate the local JSON cache from the tables, and state changes are written to Sheets before the cache is updated. Reads use Sheets batch requests to reduce quota usage. Autocomplete uses the already-hydrated cache to meet Discord's response deadline; run `/admin data-sync direction:pull` after editing data directly in Sheets. If startup hydration hits a temporary Sheets error or quota limit, the bot still starts; interactions that require a fresh read fail closed and report the error. Before a sheet is configured, local JSON remains the store. Transient REST responses and Discord runtime caches are not mirrored.

Use `/admin data-sync direction:push` to explicitly replace the table data with current local state, or `direction:pull` to rebuild local files from the tables. Existing legacy `BotState` tabs are left untouched and are not read by pull. Push is intended for initial migration or an explicit local-to-Sheets overwrite.

If setup encounters incompatible headers or duplicate `_backup` table tabs, it merges their keyed records into the current table and removes the redundant tabs after the write succeeds. Existing values take precedence for duplicate keys, while missing values and legacy extra columns are retained. Tabs missing required guild/key columns are left untouched and setup fails with a diagnostic rather than discarding their data.

Run `/admin setup google_sheet_url:<share link>` in Discord to connect or update the server's spreadsheet. When the bot is on an ephemeral host and its local mapping has been wiped, repeat this command after reconnecting Google. Existing sheet data is restored before local state is mirrored, preventing a fresh deployment's empty cache from overwriting the spreadsheet. `/admin data-sync direction:pull` and `direction:push` remain available for explicit synchronization. A revoked or expired refresh token can be reconnected using `/admin google-auth action:connect`. A 403 response includes Google's error detail and setup guidance. Configured guild operations fail closed when Sheets is unavailable.

## Deploying to Render

The included [render.yaml](render.yaml) configures a free Node web service, runs `npm ci` and `npm test` during the build, then starts the app with `npm start` and checks `/healthz`. The app binds to Render's `PORT` on `0.0.0.0`; there is no need to run `npm run setup` as part of deployment. In the Render dashboard, set **Start Command** to `npm start` (or clear any override to use `render.yaml`); do not run `npm test` as part of the start command, because the service won't listen for requests until tests finish.

Set these values in the Render service's Environment settings once:

- `DISCORD_TOKEN`, `APP_ID`, and `SERVER_ID`
- `GOOGLE_OAUTH_CLIENT_ID`, `GOOGLE_OAUTH_CLIENT_SECRET`, and `GOOGLE_OAUTH_REDIRECT_URI` for Discord-driven per-server sign-in
- Optionally `GOOGLE_SHEETS_GUILD_SPREADSHEETS_JSON` with mappings such as `{"123456789012345678":"spreadsheet_id"}`; otherwise use `/admin setup google_sheet_url:<share link>` in Discord.
- Optionally `GOOGLE_GUILD_TOKEN_DIR` if you want to override the local per-server token directory
- `GOOGLE_CALENDAR_ID` only if all connected Google accounts use the same accessible calendar ID

After deployment, the server owner connects their Google account with `/admin google-auth action:connect` and configures the spreadsheet with `/admin setup google_sheet_url:<share link>`. Share the spreadsheet with that Google account as **Editor**. For `/meetup`, also share each event's source calendar with the connected account; grant **Reader** to fetch events and **Writer** if the bot updates RSVP data. `GOOGLE_CALENDAR_ID` selects the bot-managed calendar and does not grant access to a source calendar. Google may return 404 when the connected account cannot access an event's calendar.

**Free-tier limitation:** Render spins a free web service down after 15 minutes without inbound traffic; waking it can take about a minute. While it sleeps, the bot is disconnected from Discord and cannot receive slash commands. Optionally set `KEEP_ALIVE_URL` to the service's public `/healthz` URL in the Render dashboard; the bot requests it every 45 seconds while running. This timer cannot wake an already sleeping instance, so an external request may still be needed to start it. Keeping the service active consumes Render Free instance hours and can exhaust the monthly allowance. The free filesystem is ephemeral: after it is wiped, reconnect Google and rerun `/admin setup google_sheet_url:...` from Discord. No CLI is needed after deployment.

Run the app-wide and project test suites with:

```powershell
npm test
```

The root `test.js` runner executes the shared application tests and each project's `test.js`.

## Command conventions

A slash-command module must export:

```js
const { SlashCommandBuilder } = require('discord.js');

module.exports = {
  data: new SlashCommandBuilder()
    .setName('example')
    .setDescription('Example command'),
  async execute(interaction) {
    await interaction.reply('Example response');
  }
};
```

Files must end with `.discord-command.js`. Command discovery recursively searches the repository, but files under `node_modules` can be picked up unless the cache or discovery scope is corrected. The current implementation expects commands to be discovered from the working directory.

Command and event modules retain their required Discord loader shape (`data`/`execute` and `name`/`execute`). Reusable helper APIs should be methods on an exported class or class instance rather than separate function exports.

## Logging and caching conventions

- Use the shared logger from `utils/logger.js` for application logs. Log unexpected failures with useful context before rethrowing or handling them; avoid logging expected user-input validation errors twice.
- Route public HTTP GET requests through `utils/restManager.js` and set a TTL appropriate to how quickly the data changes. Successful GETs are cached by URL and request headers, and concurrent identical requests share one fetch. Requests that change data are not cached.
- Do not persist private or frequently changing authenticated API responses without a deliberate freshness and data-sensitivity review. Discord.js also maintains its own runtime caches for Discord entities.
- Cache deterministic, expensive computations through the shared `CACHE_MANAGER`; avoid caching cheap calculations or values that change per interaction.

## Event conventions

Event files use the `.discord-event.js` suffix and export `name` and `execute`:

```js
module.exports = {
  name: 'interactionCreate',
  async execute(...args) {
    // Handle the Discord event.
  }
};
```

Set `once: true` for an event that should run only once.

Store events according to their scope:

- Put shared events, application lifecycle handlers, and events used for app-wide debugging in the root `events/` directory.
- Put handlers required only by one feature in that project's `projects/<project>/events/` directory. This keeps feature behavior with its owning project.

`DiscordBot.loadEvents()` recursively discovers `.discord-event.js` files from the process working directory, including project event directories, and registers them with the Discord client. Avoid defining the same event behavior in both locations. The root `interactionCreate` handler routes commands, autocomplete, Weather selectors, and Meetup controls. Project-owned `interactionCreate` handlers process Admin announcement buttons, Skill Tree components, and Would You Rather votes.

## Current implementation status

Implemented:

- Discord login and client lifecycle
- Guild slash-command discovery and deployment
- Chat-input interaction routing
- Console and file logging
- Local file cache
- Generic HTTP REST/cache helper
- `/ping` slash command
- Login, ready, error, and shutdown events
- `/server`, `/permissions`, and `/user` slash commands
- `/weather` location and hourly forecast command
- `/meetup` Google Calendar RSVP and weather command
- `/admin` announcement, access-control, and audit commands
- `/wyr` scenario management, Elo-based matchmaking, and timed polls
- Skill Tree achievement, EXP, recommendation, access, role management, and `/skilltree-admin` setup commands
- Weather, Meetup, and Discord REST file-cache support
- Message create, update, delete, bulk-delete, and reaction events
- Component routing for Admin announcements, Meetup RSVP buttons, Weather selectors, Skill Tree, and Would You Rather polls
- Google Maps location parsing
- Google Calendar OAuth/REST utility

The projects cache feature state locally using the app cache/data paths, with Google Sheets as the authoritative store for configured guilds. This application does not implement a Cloudflare Worker runtime.

Project READMEs describe each project's implementation and storage approach.

## Google utilities

The repository also contains optional Google-related variables and utilities:

- `GOOGLE_CALENDAR_ID`
- `GOOGLE_CALENDAR_NAME`

The calendar utility is [calendar.js](utils/google/calendar.js). Local development can use `npm run setup:google`; hosted deployments can authorize each Discord server through `/admin google-auth action:connect` and the public OAuth callback.

Local OAuth file locations are configurable with `GOOGLE_CREDENTIALS_PATH` and
`GOOGLE_TOKEN_PATH`. Discord-authorized per-server tokens are stored under
`GOOGLE_GUILD_TOKEN_DIR`; relative paths resolve from the application project
root, and missing directories are created automatically. The hosted OAuth
client ID, secret, and callback URL are configured through the host dashboard,
not through Discord.

## Source-file documentation guide

Every maintained JavaScript source file in the repository starts with a `@file`
header that identifies its role, public exports, and integration points. Event
and command modules follow the Discord loader conventions described above.
Project READMEs document feature behavior; this table identifies the
implementation surface for each area.

### Application entry points

| File | Responsibility |
|---|---|
| [app.js](app.js) | Loads environment configuration, shared services, Google state hydration, and the Discord client. |
| [setup.js](setup.js) | Runs interactive setup modules in sequence. |
| [test.js](test.js) | Runs every shared and project Node test suite. |

### Shared utilities

| File | Responsibility |
|---|---|
| [utils/discordbot.js](utils/discordbot.js) | Discord client lifecycle, command and event loading, deployment, presence, and shutdown. |
| [utils/cacheManager.js](utils/cacheManager.js) | Platform-aware JSON cache, TTL envelopes, pruning, and file discovery. |
| [utils/logger.js](utils/logger.js) | Thresholded console/file logging and credential-aware log sanitization. |
| [utils/appPaths.js](utils/appPaths.js) | Resolves cache and log directories for Windows and Unix-like platforms. |
| [utils/restManager.js](utils/restManager.js) | Cached and de-duplicated HTTP GET requests plus HTTPS redirect resolution. |
| [utils/emojiManager.js](utils/emojiManager.js) | Discord emoji lookup and reaction formatting helpers. |
| [utils/serverDiagnostics.js](utils/serverDiagnostics.js) | Diagnostic data collected from connected Discord guilds. |
| [utils/google/guildState.js](utils/google/guildState.js) | Guild interaction hydration and cross-project Sheets state coordination. |
| [utils/google/sheets.js](utils/google/sheets.js) | Google Sheets configuration, normalized storage, and guild hydration. |
| [utils/google/sheetsSchema.js](utils/google/sheetsSchema.js) | Table names, headers, backup merging, and spreadsheet schema rules. |
| [utils/google/calendar.js](utils/google/calendar.js) | Google Calendar OAuth and event operations. |
| [utils/google/maps.js](utils/google/maps.js) | Location parsing and Google Maps URL generation. |
| [utils/google/setup/setupGoogleCalendar.js](utils/google/setup/setupGoogleCalendar.js) | Interactive Google OAuth authorization setup. |

### Shared Discord events

The files in [events/](events/) implement login, readiness, shutdown, interaction
routing, message diagnostics, reaction diagnostics, and bulk-delete handling.
Each file exports the Discord event name and an `execute(...args)` function.

### Project implementation map

| Project | Key files |
|---|---|
| [Admin commands](projects/admin-commands/README.md) | [admin.discord-command.js](projects/admin-commands/admin.discord-command.js), [AdminService.js](projects/admin-commands/services/AdminService.js), [announcementConfirm.discord-event.js](projects/admin-commands/announcementConfirm.discord-event.js), [ping/server/user/permissions commands](projects/admin-commands/) |
| [Meetup](projects/meetup/README.md) | [meetup.discord-command.js](projects/meetup/meetup.discord-command.js), [weather.discord-command.js](projects/meetup/weather.discord-command.js), [MeetupStore.js](projects/meetup/MeetupStore.js), [MeetupConfigStore.js](projects/meetup/MeetupConfigStore.js) |
| [Would You Rather](projects/WouldYouRather/README.md) | [wyr.discord-command.js](projects/WouldYouRather/wyr.discord-command.js), [WouldYouRatherService.js](projects/WouldYouRather/services/WouldYouRatherService.js), [EloMatchmaker.js](projects/WouldYouRather/services/EloMatchmaker.js), [service.js](projects/WouldYouRather/services/service.js) |
| [Skill Tree](projects/skillTree/README.md) | [admin.discord-command.js](projects/skillTree/admin.discord-command.js), [tree/progress/recommend/grant/revoke/access commands](projects/skillTree/), [ProgressionService.js](projects/skillTree/services/ProgressionService.js), [SkillTreeAccess.js](projects/skillTree/SkillTreeAccess.js), [component event](projects/skillTree/events/interactionCreate.discord-event.js) |

### Test layout

| File | Coverage |
|---|---|
| [tests/app.test.js](tests/app.test.js) | Shared application, cache, logger, REST, and command-loading behavior. |
| [projects/admin-commands/test.js](projects/admin-commands/test.js) | Admin access, setup, announcements, drafts, and audits. |
| [projects/meetup/test.js](projects/meetup/test.js) | Meetup configuration, Calendar/Sheets persistence, weather, and RSVP behavior. |
| [projects/WouldYouRather/test.js](projects/WouldYouRather/test.js) | Scenarios, Elo matching, timed polls, votes, access, and persistence. |
| [projects/skillTree/test.js](projects/skillTree/test.js) | Achievements, prerequisites, EXP, recommendations, access, and roles. |
