# Skill Tree Project Developer Documentation

## Runtime integration

Skill Tree is a regular DiscordBot v2 project under `projects/skillTree`. The application recursively discovers:

- `*.discord-command.js` for Discord slash commands.
- `*.discord-event.js` for Discord event handlers, including the project-local component router in `events/`.

Command modules export the application command contract (`data` and `execute`, with optional `autocomplete`). The project event handles `skillTree:` component IDs. Shared Discord client, command registration, logging, and app-cache path resolution remain owned by the application.

This project uses no Cloudflare Worker, KV namespace, REST Discord wrapper, graph renderer package, or app-wrapper manifest. For configured guilds, normalized Google Sheets tables are authoritative; local JSON snapshots are a cache.

## Project files

```text
projects/skillTree/
  services/ProgressionService.js
  SkillTreeAccess.js
  admin.discord-command.js
  access.discord-command.js
  grant.discord-command.js
  progress.discord-command.js
  recommend.discord-command.js
  revoke.discord-command.js
  tree.discord-command.js
  events/interactionCreate.discord-event.js
  test.js
```

`ProgressionService` owns guild state, validation, access levels, progression rules, recommendations, audit records, and cosmetic-role synchronization. `SkillTreeAccess` owns interaction-level authorization and achievement autocomplete.

## State and storage

`ProgressionService` persists each guild to:

```text
<AppPaths cache directory>/skillTree/<guild_id>.json
```

The path is shared with the app cache convention: `TMP_PATH/discord-bot-APP_ID/cache` if configured, otherwise the platform's standard per-user cache directory. Each write is written to a temporary file and atomically renamed into place.

The JSON document contains:

- `config`: moderator channel and optional moderator role.
- `achievements`: achievement ID, title, description, EXP goal, category, and role ID.
- `achievement_dependencies`: directed prerequisite edges.
- `user_achievements`: member EXP, status, and completion time.
- `exp_recommendations`: recommendation, review state, and reviewer.
- `approved_users`: per-guild `user`, `moderator`, or `admin` access.
- `system_action_logs`: append-only state-change records, capped at 1,000 entries.

Mutations await writes to the configured Google Sheets tables before updating local cache files. Startup and interactions hydrate from Sheets, and failed reads/writes block the operation. Before a guild connects a sheet, its local JSON file is the store. Do not edit cache files while the bot is running.

## Access model

Access levels are ordered `user < moderator < admin`.

- Guild owner and `BOOTSTRAP_ADMIN_IDS` have admin access.
- Explicit access comes from the guild's `approved_users`.
- A configured moderator role grants moderator access.
- Member-facing commands require `user`; direct EXP grants/revokes and recommendation review require `moderator`; setup, node/dependency management, and access management require `admin`.
- The last configured admin cannot be removed or demoted.

The app's Discord command definitions remain visible through the normal Discord registration flow; project handlers enforce the per-guild access checks.

## Commands

| Command | Purpose |
|---|---|
| `/tree [user] [category]` | Lists node status and EXP, with a select menu for prerequisite and node details. |
| `/progress [user] [status]` | Filters a member's progress and reports total EXP and completion counts. |
| `/recommend user achievement amount [reason]` | Creates a pending recommendation and posts an approval card in the configured channel. |
| `/grant user achievement amount [reason]` | Applies signed EXP directly. Positive grants are rejected for locked achievements. |
| `/revoke user achievement [reason]` | Resets the achievement and updates descendant lock states. |
| `/access add user level [notes]` | Adds or updates project access. |
| `/access remove user` | Removes a configured access entry with last-admin protection. |
| `/access list` | Displays explicit access entries. |
| `/skilltree-admin setup mod_channel [mod_role]` | Sets moderation configuration and seeds the guild owner as admin. |
| `/skilltree-admin add_node title goal_exp [description] [category]` | Adds an achievement. IDs are generated from the title and made unique within the guild. |
| `/skilltree-admin add_dependency achievement prerequisite` | Adds an edge after checking both nodes and rejecting self-links, duplicates, and cycles. |
| `/skilltree-admin sync` | Checks data references and writes a local sync audit entry. |

The setup and node-management commands make the project usable without manually editing state files.

## Progression rules

1. A new node with no prerequisites starts `in_progress` for a member; a node with incomplete prerequisites is `locked`.
2. A positive EXP change is allowed only for an unlocked node.
3. EXP is clamped at zero. A node completes when `current_exp >= goal_exp`.
4. Every grant or revoke recalculates dependent-node status. A revoked prerequisite locks its descendants.
5. Recommendation approval applies the recommended EXP and transitions the recommendation from `pending` to `approved`; rejection transitions it to `rejected`. Resolved recommendations cannot be reviewed twice.
6. Recommendation delivery failures are recorded as `delivery_failed` and reported to the nominator.

## Discord roles

When progress changes node status, the service tries to create or locate a role named after the achievement. Newly created roles have no permissions, are not hoisted, and are mentionable. The role ID is retained in guild state. Roles are added on completion and removed when completion is revoked.

Role failures are logged and surfaced without rolling back persisted EXP or recommendation decisions. Configure `Manage Roles` and place the bot role above achievement roles.

## Components and event ownership

The project-local `events/interactionCreate.discord-event.js` handles:

- `skillTree:review:approve:<recommendation_id>`
- `skillTree:review:reject:<recommendation_id>`
- `skillTree:inspect:<invoker_id>:<target_id>`

Review buttons validate the current moderator access and configured moderation channel. Inspection menus are bound to their original invoker. The root app interaction handler remains responsible for regular chat-input command and autocomplete dispatch.

## Validation

Skill Tree tests cover unique command registration, guild isolation, dependency-cycle rejection, locked-node EXP protection, dependent status changes, recommendation review idempotency, admin lockout protection, role assignment, and access hierarchy.

Run the project tests with `npm test` from the repository root.
