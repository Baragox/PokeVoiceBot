import {
  Client, GatewayIntentBits, ChannelType, PermissionFlagsBits, MessageFlags,
  SlashCommandBuilder, escapeMarkdown, Events,
} from 'discord.js';
import { once } from 'node:events';
import {
  entersState, generateDependencyReport, joinVoiceChannel, VoiceConnectionStatus,
  VoiceConnectionDisconnectReason,
} from '@discordjs/voice';

import { MODES } from './controls.js';
import { VoiceCollector } from './voice.js';

const ADMIN_ACTIONS = ['start', 'stop', 'resume', 'pause', 'save', 'mode', 'controller', 'settings'];
const SAFETY_MARGIN = 1950;

export const commandDefinition = new SlashCommandBuilder()
  .setName('pokemon')
  .setDescription('Play and watch the shared Pokémon adventure')
  .addSubcommand(sub => sub.setName('start').setDescription('Start or load the shared adventure'))
  .addSubcommand(sub => sub.setName('join').setDescription('Opt in to local voice recognition in the game channel'))
  .addSubcommand(sub => sub.setName('leave').setDescription('Stop recognizing your voice commands'))
  .addSubcommand(sub => sub.setName('stop').setDescription('Save and stop the shared adventure'))
  .addSubcommand(sub => sub.setName('resume').setDescription('Resume the current adventure'))
  .addSubcommand(sub => sub.setName('pause').setDescription('Pause emulation and stop accepting input'))
  .addSubcommand(sub => sub.setName('save').setDescription('Save a recovery checkpoint'))
  .addSubcommand(sub => sub.setName('status').setDescription('Show adventure, voice, stream, and save status'))
  .addSubcommand(sub => sub.setName('help').setDescription('Show how to play and watch'))
  .addSubcommand(sub => sub.setName('commands').setDescription('Show the spoken controls'))
  .addSubcommand(sub => sub.setName('watch').setDescription('Get a private link to the live viewer'))
  .addSubcommand(sub => sub.setName('mode').setDescription('Choose how voice commands are shared')
    .addStringOption(option => option.setName('type').setDescription('Control mode').setRequired(true)
      .addChoices(...MODES.map(value => ({ name: value, value })))))
  .addSubcommand(sub => sub.setName('controller').setDescription('Set the designated controller')
    .addUserOption(option => option.setName('player').setDescription('An opted-in player').setRequired(true)))
  .addSubcommand(sub => sub.setName('settings').setDescription('Show host-controlled settings'));

function safe(text) {
  return escapeMarkdown(String(text)).replace(/@/g, '@\u200b');
}

export class DiscordBridge {
  constructor(config) {
    this.config = config;
    const intents = [GatewayIntentBits.Guilds, GatewayIntentBits.GuildVoiceStates];
    if (config.playerRoles.size) intents.push(GatewayIntentBits.GuildMembers);
    this.client = new Client({ intents, allowedMentions: { parse: [] } });
    this.client.on('error', error => console.error('Discord gateway:', error.message));
  }

  async login(session) {
    this.session = session;
    this.client.on('interactionCreate', interaction => {
      if (interaction.isChatInputCommand() && interaction.commandName === 'pokemon') {
        this.interact(interaction).catch(error => console.error('Discord interaction:', error.message));
      }
    });
    this.client.on('voiceStateUpdate', (oldState, newState) => {
      const activeChannelId = session.voiceChannelId;
      if (!activeChannelId || oldState.guild.id !== this.config.guildId ||
          oldState.channelId !== activeChannelId || newState.channelId === activeChannelId) return;
      session.leave(oldState.id);
    });
    this.client.on('guildMemberUpdate', (_, member) => {
      if (member.guild.id === this.config.guildId && session.controls.players.has(member.id) &&
          !this.canPlay(member.id)) session.leave(member.id);
    });
    await this.client.login(this.config.token);
    if (!this.client.isReady()) await once(this.client, Events.ClientReady, { signal: AbortSignal.timeout(30000) });
    await this.client.application.commands.set([commandDefinition.toJSON()], this.config.guildId);
    console.log(`Discord bot ready for the configured server · ${this.config.voiceChannelIds.size} voice channel(s) configured`);
  }

  guild() {
    return this.client.guilds.cache.get(this.config.guildId);
  }

  voiceChannelFor(id) {
    return this.guild()?.voiceStates.cache.get(id)?.channelId;
  }

  canPlay(id) {
    const activeChannelId = this.session?.voiceChannelId;
    if (!activeChannelId || this.voiceChannelFor(id) !== activeChannelId) return false;
    if (this.config.playerUsers.has(id)) return true;
    const member = this.guild()?.members.cache.get(id);
    return Boolean(member && [...this.config.playerRoles].some(role => member.roles.cache.has(role)));
  }

  connect(voiceChannelId, callbacks) {
    const channel = this.guild()?.channels.cache.get(voiceChannelId);
    if (!this.config.voiceChannelIds.has(voiceChannelId) || channel?.type !== ChannelType.GuildVoice) {
      throw new Error('Choose an accessible regular voice channel listed in DISCORD_VOICE_CHANNEL_ID');
    }
    if (!channel.joinable) throw new Error('Give the bot View Channel and Connect in the game voice channel');
    const connection = joinVoiceChannel({
      channelId: channel.id,
      guildId: channel.guild.id,
      adapterCreator: channel.guild.voiceAdapterCreator,
      selfDeaf: false,
      selfMute: true,
    });
    const collector = new VoiceCollector(connection.receiver, callbacks.mayRecord, callbacks.received, callbacks.error);
    let timer;
    let attempts = 0;
    let ended = false;

    const close = () => {
      if (ended) return;
      ended = true;
      clearTimeout(timer);
      collector.close();
      connection.off('error', callbacks.error);
      connection.off('stateChange', stateChanged);
      this.client.off('voiceStateUpdate', botMoved);
      if (connection.state.status !== VoiceConnectionStatus.Destroyed) connection.destroy();
      callbacks.state('offline');
    };
    const botMoved = (oldState, newState) => {
      if (oldState.id === this.client.user.id && oldState.guild.id === channel.guild.id &&
          oldState.channelId === channel.id && newState.channelId !== channel.id) close();
    };
    const rejoin = () => {
      if (ended || connection.state.status !== VoiceConnectionStatus.Disconnected) return;
      if (attempts >= 4) {
        close();
        return;
      }
      timer = setTimeout(() => {
        attempts++;
        if (!ended && connection.state.status === VoiceConnectionStatus.Disconnected) {
          connection.rejoin();
          rejoin();
        }
      }, Math.min(1000 * 2 ** attempts, 8000));
    };
    const stateChanged = (_, next) => {
      clearTimeout(timer);
      if (next.status === VoiceConnectionStatus.Ready) {
        attempts = 0;
        callbacks.state('ready');
      } else if (next.status === VoiceConnectionStatus.Destroyed) {
        close();
      } else {
        callbacks.state('reconnecting');
        if (next.status === VoiceConnectionStatus.Disconnected) {
          if (next.reason === VoiceConnectionDisconnectReason.WebSocketClose && next.closeCode === 4014) {
            // Discord sends a new voice server when it moves a client. Do not force-rejoin a kick.
            entersState(connection, VoiceConnectionStatus.Connecting, 5000).catch(close);
          } else {
            rejoin();
          }
        } else {
          timer = setTimeout(() => {
            if (!ended && connection.state.status !== VoiceConnectionStatus.Ready) close();
          }, 20000);
        }
      }
    };
    connection.on('stateChange', stateChanged);
    connection.on('error', callbacks.error);
    this.client.on('voiceStateUpdate', botMoved);
    const ready = entersState(connection, VoiceConnectionStatus.Ready, 20000).catch(() => {
      close();
      throw new Error('Discord voice did not become ready within 20 seconds. Check permissions, DAVE, and outbound UDP.');
    });
    return {
      ready,
      close,
      closed: () => ended,
      clearCaptures: () => collector.clear(),
      drop: id => collector.drop(id),
      diagnostics: () => ({ ...collector.counts }),
    };
  }

  isAdmin(interaction) {
    return this.config.adminUsers.has(interaction.user.id) ||
      Boolean(interaction.memberPermissions?.has(PermissionFlagsBits.ManageGuild));
  }

  async interact(interaction) {
    const reply = (content, flags = MessageFlags.Ephemeral) => interaction.reply({ content, flags });
    if (interaction.guildId !== this.config.guildId) return reply('This bot is configured for a different server.');
    const action = interaction.options.getSubcommand();
    const admin = this.isAdmin(interaction);
    const s = this.session;
    if (ADMIN_ACTIONS.includes(action) && !admin) return reply('A game administrator must run that command.');
    let voiceChannelId;
    if (['start', 'resume', 'join', 'watch'].includes(action)) {
      voiceChannelId = this.voiceChannelFor(interaction.user.id);
      const activeChannelId = s.voiceChannelId;
      if (activeChannelId && ['join', 'watch'].includes(action) && voiceChannelId !== activeChannelId) {
        return reply(`Join <#${activeChannelId}> first. The adventure is running there.`);
      }
      if (!this.config.voiceChannelIds.has(voiceChannelId)) {
        const channels = [...this.config.voiceChannelIds].map(id => `<#${id}>`).join(' or ');
        return reply(`Join ${channels} first.`.slice(0, SAFETY_MARGIN));
      }
    }
    try {
      if (['start', 'stop', 'resume', 'pause', 'save'].includes(action)) {
        if (action === 'start') await interaction.deferReply();
        else await interaction.deferReply({ flags: MessageFlags.Ephemeral });
        const result = await s[action](voiceChannelId);
        const text = {
          start: `Adventure started (${result?.restored ?? 'ready'}). Eligible players can opt in with /pokemon join. Speech is processed locally in memory. Use /pokemon watch for a private viewer link.`,
          stop: 'Adventure stopped. Use /pokemon resume to return to the latest checkpoint.',
          resume: s.playing() ? 'Adventure resumed. Use /pokemon watch for the live viewer.' : 'Waiting for the voice connection to recover.',
          pause: 'Adventure paused.',
          save: `Recovery checkpoint saved at ${result}. You can also save from the game’s own menu.`,
        };
        return interaction.editReply(text[action]);
      }
      if (action === 'join') {
        if (!s.voiceChannelId) return reply('Ask an administrator to start or resume the adventure first.');
        if (!this.canPlay(interaction.user.id)) return reply('Your user or role needs permission to control this adventure.');
        s.join(interaction.user.id, interaction.user.username);
        return reply('Voice commands are enabled for you while the adventure is running. Say “right” or “Alpha” on its own. Use /pokemon leave to opt out.');
      }
      if (action === 'leave') {
        s.leave(interaction.user.id);
        return reply('Voice recognition disabled for you.');
      }
      if (action === 'watch') {
        return reply(`[Open the live viewer](<${s.watch.link()}>)\nIn Chrome or Edge, use **Float window** and return focus to MapleStory.`);
      }
      if (action === 'mode') {
        const mode = interaction.options.getString('type', true);
        s.mode(mode);
        return reply(`Control mode set to **${mode}**.`);
      }
      if (action === 'controller') {
        const user = interaction.options.getUser('player', true);
        s.controller(user.id);
        return reply(`Designated controller set to **${safe(user.username)}**.`);
      }
      if (action === 'status') return reply(this.status(admin));
      if (action === 'settings') {
        return reply([
          'Wake phrase **off**',
          `Vote window **${s.config.voteMs / 1000}s** · Turn **${s.config.turnSeconds}s**`,
          `Checkpoints every **${s.config.interval}s** · Keep **${s.config.keep}**`,
          `Save states **${s.config.saveStates ? 'on' : 'off'}** · Game audio **${s.config.audio ? 'on' : 'off'}**`,
        ].join('\n'));
      }
      if (action === 'commands') {
        return reply('Say one command at a time. Try “left”, “right three times”, “Alpha”, “Bravo”, “Lima”, “Romeo”, “start”, “select”, “hold right ten”, “hold Alpha eight”, “run right”, “stop”, or “save the game”.');
      }
      return reply('Join the game voice channel. An admin starts the adventure with /pokemon start. Use /pokemon join to speak, /pokemon commands for phrasing, /pokemon watch for live gameplay, and /pokemon leave to opt out.');
    } catch (error) {
      const content = safe(error.message).slice(0, SAFETY_MARGIN);
      if (interaction.deferred || interaction.replied) return interaction.editReply(content);
      return reply(content);
    }
  }

  status(admin) {
    const s = this.session.status();
    const history = s.last?.map(item =>
      [item.actor && safe(item.actor), safe(item.button), item.votes && `${item.votes} votes`].filter(Boolean).join(' · '));
    const lines = [
      `**Adventure** ${safe(s.rom ?? 'waiting')} · ${s.phase}`,
      `**Voice** ${s.voiceChannelId ? `<#${s.voiceChannelId}>` : 'waiting for a channel'} · ${s.voice} · recognition ${s.speechActive ? 'active for opted-in players' : 'inactive'}`,
      `**Mode** ${s.mode ?? 'anarchy'} · ${s.participants ?? 0} opted in${s.controller ? ` · ${safe(s.controller)} controlling` : ''}`,
      `**Viewer** ${s.stream ? 'available' : 'waiting for video'} · **Last save** ${s.lastSave ?? 'none'}`,
    ];
    if (s.core) lines.push(`**mGBA** ${safe(s.core)}`);
    if (history?.length) lines.push('**Recent commands**', ...history);
    if (admin) {
      if (s.voiceDiagnostics) {
        const { captures, packets, utterances, tooLong } = s.voiceDiagnostics;
        lines.push(`**Voice input** ${captures} captures · ${packets} decoded packets · ${utterances} utterances`);
        if (tooLong) lines.push(`**Long utterances skipped** ${tooLong}`);
        lines.push(`**Last recognition** ${s.lastRecognition}`);
      }
      for (const error of [s.gameError, s.saveError, s.speechError, s.lastCommandError]) {
        if (error) lines.push(`**Error** ${safe(error).slice(0, 280)}`);
      }
    }
    return lines.join('\n').slice(0, SAFETY_MARGIN);
  }

  close() {
    this.client.destroy();
  }
}

export { generateDependencyReport };
