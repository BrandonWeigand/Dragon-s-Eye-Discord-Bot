/**
 * @file projects/WouldYouRather/wyr.discord-command.js
 * @summary Discord slash-command module with `data` and `execute` exports for the bot loader.
 * @description Maintained source file in the DiscordBot v2 CommonJS application.
 */

const {
    ChannelType,
    EmbedBuilder,
    MessageFlags,
    SlashCommandBuilder
} = require('discord.js');
const service = require('./services/service');
const logger = require('../../utils/logger');

/**
 * Implements isAllowed.
 * @returns {*} Operation result.
 */
function isAllowed(interaction, level) {
    return service.hasAccess(
        interaction.guildId,
        interaction.user.id,
        interaction.guild?.ownerId,
        level
    );
}

/**
 * Implements requireGuild.
 * @returns {*} Operation result.
 */
async function requireGuild(interaction) {
    if (interaction.guildId && interaction.guild) return true;
    await interaction.reply({
        content: 'Would You Rather commands can only be used in a server.',
        flags: MessageFlags.Ephemeral
    });
    return false;
}

/**
 * Implements requireAccess.
 * @returns {*} Operation result.
 */
async function requireAccess(interaction, level) {
    if (await requireGuild(interaction) && isAllowed(interaction, level)) return true;
    if (interaction.guildId && interaction.guild) {
        await interaction.reply({
            content: `You need ${level} Would You Rather access to use this command.`,
            flags: MessageFlags.Ephemeral
        });
    }
    return false;
}

/**
 * Implements createCommand.
 * @returns {*} Operation result.
 */
function createCommand() {
    return new SlashCommandBuilder()
        .setName('wyr')
        .setDescription('Manage Would You Rather scenarios and polls.')
        .addSubcommandGroup(group => group.setName('scenario').setDescription('Manage poll scenarios.')
            .addSubcommand(command => command.setName('add').setDescription('Add a scenario.')
                .addStringOption(option => option.setName('prompt').setDescription('The dilemma text').setMaxLength(250).setRequired(true))
                .addIntegerOption(option => option.setName('initial_elo').setDescription('Starting rating (default 1200)').setMinValue(100).setMaxValue(3000)))
            .addSubcommand(command => command.setName('remove').setDescription('Remove a scenario from matchmaking.')
                .addStringOption(option => option.setName('scenario').setDescription('Scenario to remove').setAutocomplete(true).setRequired(true))
                .addStringOption(option => option.setName('reason').setDescription('Optional reason').setMaxLength(250)))
            .addSubcommand(command => command.setName('list').setDescription('List active scenarios and ratings.')
                .addStringOption(option => option.setName('sort').setDescription('Sort order')
                    .addChoices(
                        { name: 'Highest Elo', value: 'elo_desc' },
                        { name: 'Lowest Elo', value: 'elo_asc' },
                        { name: 'Newest', value: 'newest' }
                    )))
            .addSubcommand(command => command.setName('top').setDescription('Show the highest-rated scenarios.')
                        .addIntegerOption(option => option.setName('limit').setDescription('Number of scenarios to show').setMinValue(1).setMaxValue(12))))
        .addSubcommandGroup(group => group.setName('poll').setDescription('Start or end polls.')
            .addSubcommand(command => command.setName('start').setDescription('Start a timed poll.')
                .addIntegerOption(option => option.setName('duration_minutes').setDescription('Poll duration in minutes').setMinValue(1).setMaxValue(10080).setRequired(true))
                .addIntegerOption(option => option.setName('min_votes').setDescription('Votes required before Elo changes').setMinValue(1).setRequired(true))
                .addStringOption(option => option.setName('scenario_a').setDescription('Option A; choose automatically if omitted').setAutocomplete(true))
                .addStringOption(option => option.setName('scenario_b').setDescription('Option B; choose by Elo proximity if omitted').setAutocomplete(true))
                .addChannelOption(option => option.setName('channel').setDescription('Channel for the poll')
                    .addChannelTypes(ChannelType.GuildText, ChannelType.GuildAnnouncement)))
            .addSubcommand(command => command.setName('end').setDescription('Close a poll early and apply its results.')
                .addStringOption(option => option.setName('poll_id').setDescription('Active poll').setAutocomplete(true).setRequired(true)))
            .addSubcommand(command => command.setName('cancel').setDescription('Cancel a poll without changing Elo.')
                .addStringOption(option => option.setName('poll_id').setDescription('Active poll').setAutocomplete(true).setRequired(true))))
        .addSubcommandGroup(group => group.setName('access').setDescription('Manage project access.')
            .addSubcommand(command => command.setName('add').setDescription('Grant moderator or admin access.')
                .addUserOption(option => option.setName('user').setDescription('User to grant access').setRequired(true))
                .addStringOption(option => option.setName('level').setDescription('Access level').setRequired(true)
                    .addChoices({ name: 'Moderator', value: 'moderator' }, { name: 'Admin', value: 'admin' }))
                .addStringOption(option => option.setName('notes').setDescription('Optional note').setMaxLength(250)))
            .addSubcommand(command => command.setName('remove').setDescription('Revoke configured access.')
                .addUserOption(option => option.setName('user').setDescription('User to remove').setRequired(true)))
            .addSubcommand(command => command.setName('list').setDescription('List configured moderators and admins.')))
        .addSubcommandGroup(group => group.setName('admin').setDescription('Set up or validate local guild data.')
            .addSubcommand(command => command.setName('setup').setDescription('Initialize local guild configuration.')
                .addChannelOption(option => option.setName('default_channel').setDescription('Default poll channel')
                    .addChannelTypes(ChannelType.GuildText, ChannelType.GuildAnnouncement))
                .addIntegerOption(option => option.setName('k_factor').setDescription('Elo K-factor').setMinValue(1).setMaxValue(100))
                .addIntegerOption(option => option.setName('matchmaking_pool_size').setDescription('Closest scenarios to consider').setMinValue(1).setMaxValue(25)))
            .addSubcommand(command => command.setName('sync').setDescription('Validate and save local guild data.')));
}

/**
 * Implements autocomplete.
 * @returns {*} Operation result.
 */
async function autocomplete(interaction) {
    try {
        if (!interaction.guildId || !isAllowed(interaction, 'moderator')) {
            await interaction.respond([]);
            return;
        }
        const group = interaction.options.getSubcommandGroup();
        const subcommand = interaction.options.getSubcommand();
        const focused = interaction.options.getFocused(true);
        const query = String(focused.value).toLowerCase();
        let choices = [];
        if (group === 'scenario' && subcommand === 'remove') {
            choices = service.getScenarioChoices(interaction.guildId, query)
                .map(item => ({ name: `${item.prompt_text} (${item.elo_rating})`.slice(0, 100), value: item.scenario_id }));
        } else if (group === 'poll' && focused.name.startsWith('scenario_')) {
            choices = service.getScenarioChoices(interaction.guildId, query)
                .map(item => ({ name: `${item.prompt_text} (${item.elo_rating})`.slice(0, 100), value: item.scenario_id }));
        } else if (group === 'poll' && ['end', 'cancel'].includes(subcommand)) {
            choices = service.listActivePolls(interaction.guildId)
                .filter(poll => poll.poll_id.toLowerCase().includes(query))
                .slice(0, 25)
                .map(poll => {
                    const state = service.readGuild(interaction.guildId);
                    const a = state.scenarios.find(item => item.scenario_id === poll.scenario_a_id)?.prompt_text || 'A';
                    const b = state.scenarios.find(item => item.scenario_id === poll.scenario_b_id)?.prompt_text || 'B';
                    return { name: `${a} vs ${b} (${poll.poll_id})`.slice(0, 100), value: poll.poll_id };
                });
        }
        await interaction.respond(choices);
    } catch (error) {
        logger.warn('Would You Rather autocomplete failed', {
            guildId: interaction.guildId, error: error.message
        });
        await interaction.respond([]);
    }
}

/**
 * Implements execute.
 * @returns {*} Operation result.
 */
async function execute(interaction) {
    if (!await requireGuild(interaction)) return;
    const group = interaction.options.getSubcommandGroup();
    const action = interaction.options.getSubcommand();
    const requiredLevel = group === 'access' || group === 'admin' ? 'admin' : 'moderator';
    if (!await requireAccess(interaction, requiredLevel)) return;

    if (group === 'scenario' && action === 'add') {
        const scenario = await service.addScenario(
            interaction.guildId,
            interaction.user.id,
            interaction.options.getString('prompt', true),
            interaction.options.getInteger('initial_elo') || 1200
        );
        await interaction.reply({
            content: `Added scenario \`${scenario.scenario_id}\` at Elo **${scenario.elo_rating}**.`,
            flags: MessageFlags.Ephemeral
        });
        return;
    }

    if (group === 'scenario' && action === 'remove') {
        const scenario = await service.removeScenario(
            interaction.guildId,
            interaction.user.id,
            interaction.options.getString('scenario', true),
            interaction.options.getString('reason') || ''
        );
        await interaction.reply({
            content: `Removed **${scenario.prompt_text}** from future matchmaking.`,
            flags: MessageFlags.Ephemeral
        });
        return;
    }

    if (group === 'scenario' && ['list', 'top'].includes(action)) {
        const scenarios = service.listScenarios(
            interaction.guildId,
            action === 'top' ? 'elo_desc' : interaction.options.getString('sort') || 'elo_desc'
        );
        const limit = action === 'top' ? interaction.options.getInteger('limit') || 10 : 12;
        const embed = new EmbedBuilder().setColor(0x5865f2).setTitle('Would You Rather scenarios');
        embed.setDescription(scenarios.length
            ? scenarios.slice(0, limit).map((scenario, index) =>
                `**${index + 1}.** ${scenario.prompt_text.slice(0, 180)}\n` +
                `\`${scenario.scenario_id}\` · Elo **${scenario.elo_rating}** · ${scenario.wins}W/${scenario.losses}L · ${scenario.matches_played} matches`
            ).join('\n\n') + (scenarios.length > limit ? `\n\n…and ${scenarios.length - limit} more.` : '')
            : 'No active scenarios. Add at least two before starting a poll.');
        await interaction.reply({ embeds: [embed], flags: MessageFlags.Ephemeral });
        return;
    }

    if (group === 'poll' && action === 'start') {
        await interaction.deferReply({ flags: MessageFlags.Ephemeral });
        const channel = interaction.options.getChannel('channel') ||
            (service.readGuild(interaction.guildId).config.default_channel_id
                ? await interaction.guild.channels.fetch(service.readGuild(interaction.guildId).config.default_channel_id)
                : interaction.channel);
        if (!channel?.isTextBased?.() || !channel.messages) {
            await interaction.editReply({ content: 'Choose a text channel where the bot can post polls.' });
            return;
        }
        const { poll, scenarioA, scenarioB } = await service.startPoll(interaction.guildId, interaction.user.id, {
            durationMinutes: interaction.options.getInteger('duration_minutes', true),
            minVotes: interaction.options.getInteger('min_votes', true),
            scenarioAId: interaction.options.getString('scenario_a'),
            scenarioBId: interaction.options.getString('scenario_b'),
            channelId: channel.id
        });
        try {
            const message = await channel.send(service.renderPollMessage({ poll, scenarioA, scenarioB }));
            await service.attachPollMessage(interaction.guildId, poll.poll_id, message.id, channel.id);
        } catch (error) {
            await service.cancelPoll(interaction.guildId, interaction.user.id, poll.poll_id, 'Unable to post poll message');
            throw error;
        }
        await interaction.editReply(`Poll \`${poll.poll_id}\` started in <#${channel.id}> and closes <t:${Math.floor(Date.parse(poll.expires_at) / 1000)}:R>.`);
        return;
    }

    if (group === 'poll' && ['end', 'cancel'].includes(action)) {
        await interaction.deferReply({ flags: MessageFlags.Ephemeral });
        if (action === 'cancel') {
            const pollId = interaction.options.getString('poll_id', true);
            const poll = await service.cancelPoll(interaction.guildId, interaction.user.id, pollId, 'Cancelled by moderator');
            let messageUpdated = false;
            if (poll.channel_id && poll.message_id) {
                try {
                    const state = service.readGuild(interaction.guildId);
                    await interaction.client.channels
                        .fetch(poll.channel_id)
                        .then(channel => channel.messages.fetch(poll.message_id))
                        .then(message => message.edit(service.renderPollMessage({
                            poll,
                            scenarioA: state.scenarios.find(item => item.scenario_id === poll.scenario_a_id),
                            scenarioB: state.scenarios.find(item => item.scenario_id === poll.scenario_b_id)
                        }, false)));
                    messageUpdated = true;
                } catch (error) {
                    logger.warn('Poll cancelled but its Discord message could not be updated', {
                        pollId, error: error.message
                    });
                }
                if (messageUpdated) await service.markResultsPublished(interaction.guildId, pollId);
            }
            await interaction.editReply(`Poll \`${pollId}\` cancelled without changing scenario ratings.`);
            return;
        }
        const result = await service.endPoll(
            interaction.guildId,
            interaction.user.id,
            interaction.options.getString('poll_id', true)
        );
        let messageUpdated = false;
        if (result.poll.channel_id && result.poll.message_id) {
            try {
                const channel = await interaction.client.channels.fetch(result.poll.channel_id);
                const message = await channel.messages.fetch(result.poll.message_id);
                await message.edit(service.renderPollMessage(result, false));
                messageUpdated = true;
            } catch (error) {
                logger.warn('Poll ended but its Discord message could not be updated', {
                    pollId: result.poll.poll_id, error: error.message
                });
            }
            if (messageUpdated) await service.markResultsPublished(interaction.guildId, result.poll.poll_id);
        }
        await interaction.editReply(`Poll \`${result.poll.poll_id}\` closed with **${result.poll.votes_a + result.poll.votes_b}** votes (${result.poll.status.replace('_', ' ')}).`);
        return;
    }

    if (group === 'access' && action === 'add') {
        const user = interaction.options.getUser('user', true);
        const level = interaction.options.getString('level', true);
        await service.grantAccess(interaction.guildId, interaction.user.id, user.id, level, interaction.options.getString('notes') || '');
        await interaction.reply({ content: `Granted **${level}** access to ${user}.`, flags: MessageFlags.Ephemeral });
        return;
    }

    if (group === 'access' && action === 'remove') {
        const user = interaction.options.getUser('user', true);
        await service.revokeAccess(interaction.guildId, interaction.user.id, user.id);
        await interaction.reply({ content: `Revoked Would You Rather access from ${user}.`, flags: MessageFlags.Ephemeral });
        return;
    }

    if (group === 'access' && action === 'list') {
        const state = service.readGuild(interaction.guildId);
        const entries = Object.entries(state.access);
        const shownEntries = entries.slice(0, 12);
        await interaction.reply({
            content: entries.length
                ? shownEntries.map(([userId, entry]) => `<@${userId}> — **${entry.level}**${entry.notes ? ` (${entry.notes.slice(0, 80)})` : ''}`).join('\n') +
                    (entries.length > shownEntries.length ? `\n…and ${entries.length - shownEntries.length} more.` : '')
                : 'No explicit access grants. The server owner and configured bootstrap admins still have admin access.',
            flags: MessageFlags.Ephemeral
        });
        return;
    }

    if (group === 'admin' && action === 'setup') {
        const channel = interaction.options.getChannel('default_channel');
        const state = await service.setupGuild(interaction.guildId, interaction.user.id, {
            defaultChannelId: channel?.id,
            kFactor: interaction.options.getInteger('k_factor') || undefined,
            matchmakingPoolSize: interaction.options.getInteger('matchmaking_pool_size') || undefined
        });
        await interaction.reply({
            content: `Would You Rather is set up for this guild. Default channel: ${state.config.default_channel_id ? `<#${state.config.default_channel_id}>` : 'current channel'}.`,
            flags: MessageFlags.Ephemeral
        });
        return;
    }

    if (group === 'admin' && action === 'sync') {
        const state = await service.syncGuild(interaction.guildId, interaction.user.id);
        await interaction.reply({
            content: `Guild data validated and saved: **${state.scenarios.length}** scenarios, **${state.polls.length}** polls, and **${state.audit_logs.length}** audit records.`,
            flags: MessageFlags.Ephemeral
        });
    }
}

module.exports = {
    data: createCommand(),
    execute,
    autocomplete
};
