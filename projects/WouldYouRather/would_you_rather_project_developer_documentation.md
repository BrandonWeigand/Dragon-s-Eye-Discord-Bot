# Would You Rather — DiscordBot v2 design

## Purpose and integration

`projects/WouldYouRather` implements a guild-isolated scenario ranking and timed polling feature for the long-running Node.js/discord.js bot. It deliberately follows the v2 recursive discovery conventions instead of exporting a Worker manifest:

- `wyr.discord-command.js` exports the slash-command `data`, `execute`, and `autocomplete` handlers.
- `events/*.discord-event.js` exports project event listeners discovered by the bot's recursive event loader.
- Button IDs use the namespace `WouldYouRather:` so the project listener handles only its own poll controls.
- `services/service.js` exports the shared project service instance used by command, component, and lifecycle handlers.

The root bot loads the `/wyr` definition and project event handlers through its existing recursive `*.discord-command.js` and `*.discord-event.js` discovery. There is no separate router or manifest.

## Local state model

`WouldYouRatherService` stores a JSON document per guild at:

```text
<AppPaths.getCacheDirectory()>/wouldYouRather/<guild_id>.json
```

The default directory follows `utils/appPaths.js`, including its `TMP_PATH` override. The state document contains:

```text
schema_version
guild_id
config: default_channel_id, k_factor, matchmaking_pool_size
scenarios[]
polls[]: option IDs, channel/message IDs, expiry, status, votes, tallies, Elo result
access{user_id}: level, grantor, notes
audit_logs[]: action, actor, target, payload, timestamp
```

Votes are keyed by user ID within each poll, so a member's next click replaces their previous choice. Scenarios are soft-removed to preserve poll history. Audit records include scenario changes, grants/revocations, poll starts/closures, and rating updates; individual current votes remain in each poll's vote map.

Reads use the guild JSON cache. Mutations are asynchronous: for configured guilds they write normalized tables to Sheets first, then atomically replace the local cache file. Discord interactions are serialized per guild to prevent concurrent local state changes from racing. Sheets failures are surfaced and do not update the cache.

### Setup and sync

`/wyr admin setup` initializes or updates the guild configuration, accepts an optional default channel, Elo K-factor (`1–100`), and matchmaking candidate count (`1–25`), and seeds the setup caller as an admin when no access record exists. For configured guilds the Sheets tables are authoritative; poll votes use a separate child table.

`/wyr admin sync` checks local scenario identifiers, ratings, statuses, poll identifiers/statuses, and configuration, then writes an audit record. Guild-level import/export is handled separately by `/admin data-sync`; use push to populate normalized tables or pull to replace local state from them.

## Access control

The access levels are `moderator` and `admin`; admins satisfy moderator checks. The guild owner and comma-separated `BOOTSTRAP_ADMIN_IDS` environment values receive admin access. Explicit guild grants are managed using `/wyr access add|remove|list`. The final configured admin cannot be revoked or demoted. Poll voting remains available to all server members.

The old allowlist guard and spreadsheet users table are replaced by this local project access map. Discord role-based access grants are not implemented.

## Scenario management and matchmaking

`/wyr scenario add` validates a prompt (1–250 characters) and starting Elo (100–3000; default 1200), assigns a unique scenario ID, and adds it to the active pool. `remove` marks it inactive without deleting history. `list` supports Elo ascending/descending or newest-first ordering; `top` shows up to 12 of the highest-rated active scenarios.

For `/wyr poll start`, the matchmaker requires two active scenarios:

1. If option A is omitted, choose uniformly from all active scenarios; otherwise validate the requested active scenario.
2. If option B is omitted, sort remaining active scenarios by absolute Elo difference from A, take the closest configured `matchmaking_pool_size` candidates, then select uniformly from that band.
3. If option B is supplied, validate that it is active and differs from A.

The Elo calculation uses the standard expected-score formula and configurable K-factor (default 32). A winner gets score 1, the other score 0; a tie scores 0.5 each. Ratings are rounded to integers. Quorum failures close as `invalid_quorum` without changing ratings or match records. Quorum-valid polls increment both match counts and increment only the winner's win/loss counts; ties have neither.

## Poll commands and component lifecycle

`/wyr poll start` takes a duration (1–10,080 minutes), required minimum votes, optional scenario selections, and optional channel. The configured default channel is used when available; otherwise the command channel is used. It stores a poll before publishing its message and marks it cancelled if publication fails. The active message shows both scenario texts, minimum responses, and a relative expiry timestamp, without exposing ratings or vote counts until voting closes.

Buttons have IDs `WouldYouRather:vote:<poll_id>:A` and `WouldYouRather:vote:<poll_id>:B`. Each click updates the member's vote and live counts, then acknowledges the member privately. Late votes trigger closure instead. `/wyr poll end` closes an active poll early, evaluates quorum/Elo, and edits the original message to disabled result buttons. `/wyr poll cancel` closes an active poll without evaluating quorum or changing ratings.

Poll statuses are:

- `active`: votes can be changed until the expiry timestamp.
- `completed`: quorum met; Elo and match records updated.
- `invalid_quorum`: quorum missed; no rating changes.
- `cancelled`: closed by a moderator or cancelled because publication failed; no rating changes.

Result buttons display percentages and final counts; the winning option is highlighted. Result embeds show the vote outcome and Elo deltas, or the quorum failure.

## Safe expiration lifecycle

The `clientReady.discord-event.js` listener restores timers for active polls from all per-guild files. Each poll also receives an unreferenced `setTimeout` when created. Delays are capped to Node's maximum timer delay and rescheduled in chunks for unusually distant expirations. A single unreferenced minute interval sweeps overdue polls and retries closed-poll message edits that were not confirmed. This recovers from missed timer callbacks and process restarts without requiring cron or an edge scheduled event.

Expiration updates are idempotent: only active polls can accept votes or be closed a second time. The poll state is saved before Discord message edits, and successful edits are marked for sweep retry tracking. The `handleShutdown.discord-event.js` listener clears all project timers; timers are also `unref()`'d so they do not keep the process alive.

## Differences from the legacy Worker specification

The earlier document described a Cloudflare Worker manifest, KV namespaces, cron triggers, `waitUntil`, a custom Discord REST wrapper, and remote service-account credentials. Those interfaces are not part of this bot. The v2 implementation uses discord.js interactions, recursive local command/event discovery, normalized per-guild Sheets tables, atomic local cache files, and a process-owned timer/sweep lifecycle. `setup` and `sync` validate loaded state; `/admin data-sync` handles explicit import/export.

## Tests

`node --test projects/WouldYouRather/test.js` exercises command registration, matchmaking, guild isolation and persistence, vote replacement, quorum/Elo outcomes, access protections, local setup/sync, and expiration recovery/cleanup. Tests create and remove their own data directories under the project folder.
