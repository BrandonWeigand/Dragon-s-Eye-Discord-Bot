# Would You Rather

Would You Rather is a per-guild scenario and poll system for DiscordBot v2. Moderators manage dilemmas, start timed polls, and let members vote using buttons. Completed polls that meet their quorum update scenario Elo ratings.

## Commands

- `/wyr scenario add|remove|list|top` — manage scenarios (moderator or admin).
- `/wyr poll start|end|cancel` — start, close, or cancel timed polls (moderator or admin).
- `/wyr access add|remove|list` — manage project moderators and admins (admin).
- `/wyr admin setup|sync` — initialize or validate this guild's local data (admin).

Poll options can be selected explicitly or automatically matched from active scenarios. Automatic matching picks option A uniformly at random, then picks option B uniformly from the configured number of closest Elo ratings.

Members vote using buttons labeled with each full option. Active polls show the two scenarios, minimum responses, and time remaining; Elo ratings and vote totals are hidden until voting closes. Members can change their vote while the poll is open. Moderators can cancel a poll without ratings changes. Otherwise, the final vote count must reach `min_votes` before scenario ratings or win/loss records change; ties count as matches but award no win or loss.

## Storage and expiration

Guild data is cached as JSON under the application cache directory returned by `utils/appPaths.js`, in `wouldYouRather/<guild_id>.json`. Writes use a temporary sibling file and atomic rename. Each guild has separate scenarios, polls, votes, configuration, access grants, and append-only action records. Configured guild data is stored in normalized Google Sheets tabs including `wyr_scenarios`, `wyr_polls`, `wyr_votes`, `wyr_access`, and `wyr_audit_logs`; votes are individual child rows keyed by poll and user. Sheets is authoritative for configured guilds, and failed reads/writes block interactions. Before a sheet is configured, local files are used.

Polls close automatically at their expiration time. The scheduler restores active-poll timers on bot startup, chunks timeouts that exceed Node's maximum timer delay, and sweeps overdue polls once a minute to recover from restarts or delayed timers. Timers are unreferenced and cleared on bot shutdown. Failed Discord message edits are retried by later sweeps.

The server owner and `BOOTSTRAP_ADMIN_IDS` users have admin access. Explicit guild access is managed through `/wyr access`; there is no separate role-based grant.

## Local setup and development

1. Invite the bot with the application-command and message permissions required to post polls.
2. Run `/wyr admin setup` in the guild (optionally choose a default poll channel, K-factor, and match pool size). The setup user is added as an initial project admin if they do not already have an access entry.
3. Add at least two scenarios, then start a poll.
4. For local development, run `npm run setup:google`. On a hosted deployment, a server owner can connect Google through `/admin google-auth action:connect` in Discord. Then connect an editable sheet for this guild with `/admin setup google_sheet_url:<share link>`. Startup and guild interactions hydrate from Sheets; mutations wait for the Sheets write before updating the local cache. `/admin data-sync push` is an explicit local-to-Sheets overwrite.

The command is discovered through the bot's recursive `*.discord-command.js` loader. Project button, ready, and shutdown handlers use recursive `*.discord-event.js` discovery.

Run the focused project tests with:

```sh
node --test projects/WouldYouRather/test.js
```

## Difference from the original specification

The earlier design targeted Cloudflare Workers, KV, scheduled edge events, and custom REST wrappers. Those are not part of this Node.js/discord.js bot. Local files cache state, while Google Sheets is the authoritative store for configured guilds; the bot uses the v2 loaders, per-guild Sheets tables, and local filesystem conventions.
