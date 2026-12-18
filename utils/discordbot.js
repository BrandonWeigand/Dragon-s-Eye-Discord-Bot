/**
 * @file utils/discordbot.js
 * @summary Shared application utility used across commands and event handlers.
 * @description Maintained source file in the DiscordBot v2 CommonJS application.
 */

//const { Client, GatewayIntentBits } = require('discord.js');
/**
 * Exported DiscordBot v2 class.
 */
module.exports = class DiscordBot {
/**
 * Initializes a new instance.
 */
    constructor() {
        try {
            LOGGER.debug(`🤖 Discord Bot Initialized...`);
            this.ClientManager = require('discord.js').Client;
            this.GatewayIntentBits = require('discord.js').GatewayIntentBits;
            this.SHUTTING_DOWN=false;
            this.client = new this.ClientManager({
                intents: [
                    this.GatewayIntentBits.Guilds,
                    this.GatewayIntentBits.GuildMembers,
                    this.GatewayIntentBits.GuildModeration,
                    this.GatewayIntentBits.GuildEmojisAndStickers,
                    this.GatewayIntentBits.GuildIntegrations,
                    this.GatewayIntentBits.GuildWebhooks,
                    this.GatewayIntentBits.GuildInvites,
                    this.GatewayIntentBits.GuildVoiceStates,
                    this.GatewayIntentBits.GuildPresences,
                    this.GatewayIntentBits.GuildMessages,
                    this.GatewayIntentBits.GuildMessageReactions,
                    this.GatewayIntentBits.DirectMessages,
                    this.GatewayIntentBits.MessageContent
                ]
            });

            this.loadCommands(this.client);
            this.loadEvents(this.client);
            this.deployCommands();

            process.on('exit', this.handleShutdown.bind(this, 'exit'));
            process.on('beforeExit', this.handleShutdown.bind(this, 'beforeExit'));
            process.on('SIGINT', this.handleShutdown.bind(this, 'SIGINT'));
            process.on('SIGTERM', this.handleShutdown.bind(this, 'SIGTERM'));
        } catch (error) {
            LOGGER.error(`🤬 Discord Bot Initialization Failed!`, error);
            throw error;
        }
    }

/**
 * Executes login.
 * @returns {*|Promise<*>} Operation result.
 */
    async login() {
        try {
            LOGGER.info('🫡 Logging info Discord');
            return await this.client.login(process.env.DISCORD_TOKEN);
        } catch(error) {
            LOGGER.error('🤬 Unable to login to discord?!', error);
            throw error;
        }
    }

    // ==========================================
    // Graceful Shutdown Handlers (SIGINT / SIGTERM)
    // ==========================================
/**
 * Executes handleShutdown.
 * @returns {*|Promise<*>} Operation result.
 */
    async handleShutdown(signal) {
        LOGGER.event(`Received ${signal} Event. Initiating graceful shutdown...\n`);
        if(this.SHUTTING_DOWN) {
            LOGGER.event('👿 Graceful shutdown already completed on:', this.SHUTTING_DOWN);
        } else {
            try {
                this.client.emit('handleShutdown', signal);
                this.client.destroy();
                this.SHUTTING_DOWN = signal;
                LOGGER.debug('💀 [Discord] Client destroyed on:', signal);
                process.exit(0);
            } catch (err) {
                LOGGER.error('🤬 Error during graceful shutdown:', JSON.stringify(err));
                process.exit(1);
            }
        }
    }

/**
 * Executes loadCommands.
 * @returns {*|Promise<*>} Operation result.
 */
    loadCommands(client = this.client) {
        let commandFiles = CACHE_MANAGER.cacheFileSystem(`./`, '.discord-command.js', true);
        if(commandFiles && commandFiles.length > 0) {
            this.CollectionManager ??= require('discord.js').Collection;
            client.commands ??= new this.CollectionManager();
            for (let fileObj of commandFiles) {
                let command = require(fileObj.path);
                if ('data' in command && 'execute' in command) {
                    client.commands.set(command.data.name, command);
                    LOGGER.debug(`👾 Command Loaded: ${command.data.name}`, { file: fileObj.name });
                } else {
                    LOGGER.error(`🤬 Command at ${fileObj.path} is missing required "data" or "execute" properties.`);
                }
            }
        } else {
            LOGGER.warn('⚠️ No command files found to load.');
        }
        return commandFiles;
    }

/**
 * Executes flushCommandsCache.
 * @returns {*|Promise<*>} Operation result.
 */
    async flushCommandsCache() {
        this.RESTManager ??= new (require('discord.js').REST)().setToken(process.env.DISCORD_TOKEN);
        this.RoutesManager ??= require('discord.js').Routes;
        
        try {
            // For Guild-scoped commands (instant updates, used for testing)
            await this.RESTManager.put(
                this.RoutesManager.applicationGuildCommands(process.env.APP_ID, process.env.SERVER_ID),
                { body: [] }
            );

            // For Global-scoped commands (used for production)
            await this.RESTManager.put(
                this.RoutesManager.applicationCommands(process.env.APP_ID),
                { body: [] }
            );

            
            LOGGER.info('🗑️ Cleared all guild slash commands from Discord server.');

        } catch (error) {
            LOGGER.error('🤬 Error clearing guild slash commands:', error);
        }
    }
    
/**
 * Executes loadEvents.
 * @returns {*|Promise<*>} Operation result.
 */
    loadEvents(client = this.client) {
        this.EventsManager ??= require('discord.js').Events;
        let eventFiles = CACHE_MANAGER.cacheFileSystem(`./`, '.discord-event.js', true);
        if(eventFiles && eventFiles.length > 0) {
            for (let fileObj of eventFiles) {
                let event = require(fileObj.path);
                if ('name' in event && 'execute' in event) {
                    if (event.once) {
                        client.once(event.name, (...args) => event.execute(...args));
                    } else {
                        client.on(event.name, (...args) => event.execute(...args));
                    }
                    LOGGER.debug(`💋 Event Loaded: ${event.name}`, { file: fileObj.name });
                } else {
                    LOGGER.error(`🤬 Event at ${fileObj.path} is missing required "name" or "execute" properties.`);
                }
            }
        } else {
            LOGGER.warn('⚠️ No event files found to load.');
        }
        return eventFiles;
    }

/**
 * Executes deployCommands.
 * @returns {*|Promise<*>} Operation result.
 */
    async deployCommands(client = this.client) {
        try {
            LOGGER.debug('🛻 Deploy Helper Loaded...');

            if (!process.env.DISCORD_TOKEN || !process.env.APP_ID || !process.env.SERVER_ID) {
                LOGGER.error('🚨 Missing DISCORD_TOKEN, APP_ID, or SERVER_ID in your .env file!');
                return false;
            }

            if (!client?.commands) {
                LOGGER.error('🚨 client.commands is undefined! Ensure commands are loaded before deploying.');
                return false;
            }

            // Safely extract commands whether stored in a Map, Collection, or plain Object
            const rawCommands = client.commands instanceof Map
                ? [...client.commands.values()]
                : Object.values(client.commands);

            const commands = rawCommands
                .filter(cmd => cmd && cmd.data)
                .map(cmd => (typeof cmd.data.toJSON === 'function' ? cmd.data.toJSON() : cmd.data));

            // Compare MD5 hash against cached MD5 hash
            const currentHash = CACHE_MANAGER.cacheDataKey(commands);
            const cachedHash = CACHE_MANAGER.cacheGet('deployedCommands', 'system');

            if (cachedHash === currentHash) {
                LOGGER.info('🚌 Slash command definitions are unchanged. Skipping deployment.');
                return true;
            }

            this.RESTManager ??= new (require('discord.js').REST)().setToken(process.env.DISCORD_TOKEN);
            this.RoutesManager ??= require('discord.js').Routes;

            LOGGER.info(`✈️ Started refreshing ${commands.length} guild slash commands automatically...`);
            
            const data = await this.RESTManager.put(
                this.RoutesManager.applicationGuildCommands(process.env.APP_ID, process.env.SERVER_ID),
                { body: commands },
            );

            // Store the hash string (not the raw array) so future comparisons match
            CACHE_MANAGER.cacheSet('deployedCommands', currentHash, 'system');
            LOGGER.info(`👍 Successfully reloaded ${data.length} guild slash commands.`);
            return true;
        } catch (error) {
            LOGGER.error(`🤬 Failed to deploy commands automatically: ${error.stack || error.message}`);
            return false;
        }
    }

/**
 * Executes setAppStatus.
 * @returns {*|Promise<*>} Operation result.
 */
    async setAppStatus(status = 'online', activityName = 'Starting up...', activityMessage='', activityType = 'Playing') {
        try {
            this.ActivityTypeManager ??= require('discord.js').ActivityType;
            this.PresenceUpdateStatusManager ??= require('discord.js').PresenceUpdateStatus;
            activityType = this.ActivityTypeManager[(this.ActivityTypeManager[activityType] !== undefined) ? activityType : 'Custom'];
            let statusMap = {
                online: this.PresenceUpdateStatusManager.Online,
                idle: this.PresenceUpdateStatusManager.Idle,
                dnd: this.PresenceUpdateStatusManager.DoNotDisturb,
                invisible: this.PresenceUpdateStatusManager.Invisible
            };
            status = statusMap[status] || this.PresenceUpdateStatusManager.dnd;
            await this.client.user.setPresence({
                    activities: [{ 
                        name: activityName, // Required, but hidden by ActivityType.Custom in some contexts
                        state: activityMessage, // The actual text displayed to users
                        type: activityType
                    }],
                    status: status, // online, idle, dnd, invisible
                });
            LOGGER.info(`🤖 Application status set to: ${status}, Activity: ${activityName}, Type: ${activityType}`);
        } catch (error) {
            LOGGER.error(`🤬 Failed to set application status: ${error.stack || error.message}`);
        }
    }

/**
 * Executes auditBotPermissions.
 * @returns {*|Promise<*>} Operation result.
 */
    auditBotPermissions(client) {
        LOGGER.event('🛡️ Running Bot Permission Audit across connected guilds...');
        if (this.client.guilds.cache.size === 0) {
            LOGGER.warn('⚠️ The bot is not currently inside any Discord servers!');
            return;
        }

        this.client.guilds.cache.forEach((guild) => {
            const botMember = guild.members.me;
            if (!botMember) {
                LOGGER.warn(`⚠️ Could not resolve bot member for guild: ${guild.name}`);
                return;
            }

            const hasAdmin = botMember.permissions.has('Administrator');
            const canSend = botMember.permissions.has('SendMessages');
            const canView = botMember.permissions.has('ViewChannel');
            const permNames = botMember.permissions.toArray();

            if (hasAdmin) {
                LOGGER.event(`✅ [${guild.name}] Bot has Administrator privileges.`, permNames);
            } else if (canSend && canView) {
                LOGGER.event(`✅ [${guild.name}] Standard text permissions verified.`, permNames);
            } else {
                LOGGER.warn(`⚠️ [${guild.name}] Missing critical permissions (ViewChannel/SendMessages)!`, permNames);
            }
        });
    }
}
