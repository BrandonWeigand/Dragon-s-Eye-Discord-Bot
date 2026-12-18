# Admin Commands

This project provides guild-scoped administrative commands for the DiscordBot v2 Node.js application. It uses discord.js interactions and local JSON cache files, with Google Sheets as the authoritative store for configured guilds.

## Commands

Existing root commands remain available:

- `/ping` — bot and websocket latency.
- `/server` — server name and member count.
- `/permissions` — the bot's server permissions.
- `/user` — invoking user's name and join date.

New `/admin` subcommands:

- `/admin ping [ephemeral]` — latency, active-project status, and successful local audit persistence, defaulting to an ephemeral response.
- `/admin announcement title message [channel] [ping_role] [preview]` — creates an ephemeral preview with confirm/cancel buttons by default. Set `preview` to false to publish immediately. Drafts expire after 10 minutes.
- `/admin access add user level [notes]`, `/admin access remove user`, and `/admin access list` — manage per-guild moderator/admin access. The last configured admin cannot be removed or demoted.
- `/admin setup [default_channel] [embed_color] [google_sheet_url]` — configure announcement defaults and optionally connect this server's Google Sheets share link.
- `/admin data-sync direction` — push this server's local data to its table tabs, or pull the tables and replace local versions. Rows belonging to other guilds are ignored.
- `/admin sync` — validate the loaded guild data, remove expired drafts, and record a sync audit entry.

## Access and onboarding

The guild owner and IDs in `BOOTSTRAP_ADMIN_IDS` (comma-separated) always have admin access. Other users must be added with `/admin access add`. Moderators can use `/admin ping` and `/admin announcement`; admins can additionally configure settings and manage access. `/admin setup` can be run by an admin or the guild owner, so the owner can initialize a guild before adding its first admin.

The bot needs permission to send messages and embeds in announcement channels. Role mentions are sent only for the selected role; the role must be mentionable or the bot must have `Mention Everyone`.

## Architecture and data

`DiscordBot.loadCommands()` recursively discovers `*.discord-command.js` modules. `admin.discord-command.js` registers the `/admin` command, while `announcementConfirm.discord-event.js` handles its `adminCommands:` buttons using the existing recursive `*.discord-event.js` discovery. Existing commands in this directory are unchanged.

`services/AdminService.js` owns the project's access rules, configuration, drafts, announcements, and audit records. Each guild is cached as JSON under the platform-aware application cache directory from `utils/appPaths.js`, in `admin-commands/<guild_id>.json`. Configured Sheets are written before the cache. Setup creates/validates table tabs such as `admin_config`, `admin_access`, `admin_announcements`, `admin_drafts`, and `admin_audit_logs`; each collection row includes its guild ID. A `/admin setup google_sheet_url:<share link>` selection is validated and the spreadsheet ID is saved locally per guild. Guild data is not sent to another guild's sheet.

Audit entries capture the actor, action, target, payload, and timestamp. Announcement records include the target channel, posted message, content, author, and time. For configured guilds, startup and interactions load state from Sheets, and failed reads/writes block the operation with an error. Before connecting a sheet, local JSON is used.

`/admin data-sync direction:push` explicitly replaces the configured server sheet's table rows with current local data. `direction:pull` reconstructs local files from table rows and ignores rows for other guild IDs. Meetup Calendar event metadata remains canonical in Google Calendar and is excluded from manual sheet sync.

## Tests

Run the project tests from the repository root with `node projects/admin-commands/test.js`, or run the full suite with `npm test`.
