# Skill Tree

The Skill Tree project provides per-server achievements, prerequisite paths, EXP progress, moderator-reviewed EXP recommendations, access management, and optional cosmetic Discord roles.

It follows DiscordBot v2's command/event conventions. Commands are discovered recursively from files ending in `.discord-command.js`; Skill Tree component interactions are handled by the project-local `events/interactionCreate.discord-event.js`.

## Project layout

```text
projects/skillTree/
  services/ProgressionService.js       Guild state, progression rules, audit log, roles
  SkillTreeAccess.js                   Project permission checks and autocomplete
  *.discord-command.js                 Slash commands
  events/interactionCreate.discord-event.js  Project component interactions
  test.js                              Skill Tree behavior tests
```

## Setup

1. Invite the bot with `applications.commands` and `Manage Roles` if achievement roles are desired.
2. Run `/skilltree-admin setup` as the guild owner or an authorized Skill Tree admin. Select a text channel for recommendation reviews and optionally a moderator role.
3. Use `/skilltree-admin add_node` to create achievements and `/skilltree-admin add_dependency` to define prerequisite links before members begin progressing in the dependent achievement.
4. Use `/access add` to authorize members and moderators.

The guild owner is seeded as an admin during setup and always retains admin access. IDs listed in `BOOTSTRAP_ADMIN_IDS` also have admin access.

Achievement autocomplete uses the locally hydrated cache to respond within Discord's autocomplete timeout. Changes made directly in Google Sheets become available after restart or `/admin data-sync direction:pull`.

## Commands

| Command | Minimum access | Behavior |
|---|---|---|
| `/tree` | user | Displays a member's achievement status and EXP; select a node for details and prerequisite state. |
| `/progress` | user | Summarizes total EXP, completed achievements, and progress by status. |
| `/recommend` | user | Sends an EXP recommendation to the configured moderation channel. |
| `/grant` | moderator | Adds or removes EXP directly; positive EXP cannot be applied to a locked achievement. |
| `/revoke` | moderator | Resets an achievement's EXP and recalculates dependent nodes. |
| `/access add` | admin | Grants `user`, `moderator`, or `admin` project access. |
| `/access remove` | admin | Removes project access without allowing the last configured admin to be removed or demoted. |
| `/access list` | admin | Lists explicit project access entries. |
| `/skilltree-admin setup` | admin / guild owner | Configures the moderation channel and optional moderator role. |
| `/skilltree-admin add_node` | admin | Adds an achievement with a title, goal, description, and category. |
| `/skilltree-admin add_dependency` | admin | Makes one achievement require another; cycles are rejected. |
| `/skilltree-admin sync` | admin | Validates local achievement and prerequisite references and records a sync audit entry. |

## Progression and roles

- Achievements without prerequisites are available for EXP immediately.
- A node with prerequisites remains locked until all prerequisite achievements are completed.
- Reaching `goal_exp` completes a node. Removing EXP or revoking a prerequisite recalculates affected descendants.
- Adding an achievement creates or reuses a zero-permission Discord role with the same name and maps it to the node. Completion assigns the role; revocation or loss of a prerequisite removes it where possible.
- EXP changes persist even if Discord role assignment fails. The failure is logged and reported to the command user; ensure the bot's role is above managed achievement roles.
- Recommendation buttons use the `skillTree:` custom ID namespace. Only project moderators, admins, configured moderator-role holders, and the guild owner can review them.

## Persistence

Skill Tree state is stored as one JSON file per guild under the application's cache directory:

```text
<app cache directory>/skillTree/<guild_id>.json
```

The directory follows the shared `AppPaths` rules: `TMP_PATH/discord-bot-APP_ID/cache` when `TMP_PATH` is configured, or the platform's user cache directory otherwise. Writes are atomic and restricted to the local account. State includes project config, achievements, dependencies, member progress, recommendations, access entries, and a bounded audit log.

Guild JSON files are the local cache. Setup, access, achievement, and progress data are stored under that guild's ID and survive bot restarts; they do not need to be configured again. Once `/admin setup` connects an editable share link, Google Sheets is authoritative and stores normalized tabs such as `skill_achievements`, `skill_dependencies`, `skill_user_achievements`, and `skill_exp_recommendations`. Startup and interactions hydrate from Sheets; mutations wait for the Sheets write before updating the cache. If Sheets is unavailable, the operation is blocked and its error is reported. The tables do not include transient REST responses or Discord runtime caches.

## Tests

Run all application and project tests from the repository root:

```powershell
npm test
```
