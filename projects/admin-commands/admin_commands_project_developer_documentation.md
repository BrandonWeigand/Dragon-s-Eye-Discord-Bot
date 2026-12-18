# Admin Commands: Developer Documentation

## Architecture

`projects/admin-commands` is a project module in the DiscordBot v2 CommonJS application. `utils/discordbot.js` recursively discovers files ending in `.discord-command.js` and `.discord-event.js` from the process working directory. Command modules export `data` and `execute`; event modules export `name` and `execute`. Do not add a Worker entry point, app-wrapper manifest, remote Discord client, or KV namespace. Once a guild has an editable share link configured with `/admin setup`, its normalized Google Sheets tables are authoritative; local JSON is a cache.

```text
projects/admin-commands/
├── admin.discord-command.js                 # /admin command definition and handlers
├── announcementConfirm.discord-event.js      # adminCommands: announcement buttons
├── services/
│   └── AdminService.js                      # project-local domain logic and persistence
├── ping.discord-command.js                  # existing /ping command
├── permissions.discord-command.js           # existing /permissions command
├── server.discord-command.js                # existing /server command
├── user.discord-command.js                  # existing /user command
├── README.md
├── admin_commands_project_developer_documentation.md
└── test.js
```

The root `events/interactionCreate.discord-event.js` continues to route slash commands. The project event listens to the same discord.js interaction event and handles only its `adminCommands:` buttons. Button IDs include the guild and draft IDs (`adminCommands:announce_confirm:<guild_id>:<draft_id>` and `adminCommands:announce_cancel:<guild_id>:<draft_id>`); this makes routing explicit and prevents cross-guild draft lookup.

## Local data model

`AdminService` caches each guild independently at `<app cache directory>/admin-commands/<guild_id>.json`, using `utils/appPaths.js` for the platform-aware cache root. For a configured guild it writes normalized table rows to Sheets before atomically updating the cache file. Guild IDs are validated before they are used in a path. Startup and interactions hydrate configured guilds from Sheets; failed Sheets reads or writes block the operation.

```json
{
  "version": 1,
  "guildId": "123456789",
  "config": {
    "defaultChannelId": null,
    "embedColor": "#5865F2",
    "updatedAt": null
  },
  "access": [
    {
      "userId": "123456789",
      "level": "admin",
      "addedBy": "123456789",
      "notes": "",
      "createdAt": "ISO-8601",
      "updatedAt": "ISO-8601"
    }
  ],
  "announcements": [],
  "drafts": [],
  "auditLogs": []
}
```

Announcement records include a generated ID, channel and message IDs, title/body, optional pinged role, author, and publication timestamp. Draft records include the same content, author and guild IDs, expiration time, and `pending`/`publishing` state. Drafts are valid for 10 minutes. Audit entries are append-only application records with a generated ID, actor, action type, target, payload, and timestamp.

Audit action types include `PING_CHECK`, `UPDATE_CONFIG`, `SYNC_LOCAL_DATA`, `GRANT_ACCESS`, `REVOKE_ACCESS`, `CREATE_ANNOUNCEMENT_DRAFT`, `CANCEL_ANNOUNCEMENT_DRAFT`, and `SEND_ANNOUNCEMENT`.

## Access model

Access is evaluated by `AdminService.getAccessLevel()` and `hasAccess()`:

1. Guild owner is always an admin.
2. IDs in comma-separated `BOOTSTRAP_ADMIN_IDS` are admins in every guild.
3. Configured `admin` members satisfy both admin and moderator checks.
4. Configured `moderator` members can ping and announce.
5. Other members have no access.

`/admin setup` is available to an admin (including owner/bootstrap admin) to initialize local settings. All other `/admin` operations except ping/announcement require admin access. Access changes are persisted and audited. Removing or demoting the last configured admin throws before writing the change. Guild-owner and bootstrap access are independent of this configured-admin count.

## Slash command behavior

### Ping

`/admin ping [ephemeral]` measures elapsed time from interaction creation, includes discord.js websocket ping, and stores a `PING_CHECK` audit record. A successful response reports the project active and local storage healthy, confirming that the audit write completed. The response is ephemeral unless explicitly disabled.

### Announcement and button flow

`/admin announcement` accepts a title, body, optional text/announcement channel, optional role mention, and an optional preview flag (default true). The target defaults to the channel configured by setup. Before creating a draft, it verifies the channel is text-sendable and the bot can send messages and embeds. A ping role must be mentionable or the bot must have `Mention Everyone`.

With preview enabled, the response is ephemeral and includes a formatted embed and confirm/cancel buttons. Confirmation requires the original author and moderator-level access, reserves the pending draft before network I/O to avoid duplicate posts, fetches the channel and role, posts the embed, records the message and audit entry, then removes the draft. On send failure the draft is released for retry. Cancellation is limited to the draft author and records an audit event. Expired, already processing, missing, or cross-guild drafts cannot be used. With preview disabled, the same publish path is called directly.

Role pings use an explicit `allowedMentions.roles` allowlist; arbitrary role/user mentions are not parsed. Announcement text is represented in an embed.

### Access management

- `/admin access add user level [notes]` adds or updates an admin/moderator entry.
- `/admin access remove user` removes a configured entry, except the last configured admin.
- `/admin access list` lists configured entries. Guild owner and bootstrap admins are not stored in this list.

### Setup and sync

- `/admin setup [default_channel] [embed_color]` saves local announcement defaults. Color must be a six-digit hex value; existing settings are retained for omitted options.
- `/admin sync` normalizes the loaded state, drops expired drafts, writes it to Sheets when configured, and audits counts. It does not retrieve remote data.

## Runtime configuration

`BOOTSTRAP_ADMIN_IDS` is the only project-specific environment value. Existing root variables such as the Discord token/server ID continue to be managed by the v2 application. Local JSON files are private to the bot host and are not replicated automatically.

## Tests and extension guidance

Run `node projects/admin-commands/test.js` for focused project coverage, or `npm test` for the repository suite. Tests should exercise service logic with an isolated storage adapter. Keep domain rules and persistence in this project; use shared application utilities only for cross-project concerns such as platform cache paths and logging. New command/event files must retain the recursive `.discord-command.js` and `.discord-event.js` suffixes.
