import { Controls } from './controls.js';
import { parseCommand, recognizeCommand } from './commands.js';
import { GameProcess } from './game.js';
import { SpeechService } from './speech.js';

export class Session {
  constructor(config, watch, discord = null) {
    this.config = config;
    this.watch = watch;
    this.discord = discord;
    this.game = null;
    this.voiceHandle = null;
    this.voiceChannelId = null;
    this.phase = 'idle';
    this.voice = discord ? 'offline' : 'preview';
    this.rom = null;
    this.lastSave = null;
    this.wantsPlay = false;
    this.workerPaused = true;
    this.gameError = null;
    this.saveError = null;
    this.epoch = 0;
    this.operations = Promise.resolve();
    this.speech = discord ? new SpeechService(config, () => this.changed()) : null;
    this.controls = new Controls(config, {
      playing: () => this.playing(),
      present: id => this.discord?.canPlay(id) ?? true,
      cancel: () => this.game?.request('cancel') ?? Promise.resolve(),
      execute: command => this.execute(command),
      invalidateSpeech: () => this.invalidateSpeech(),
      error: error => this.reportError(error),
      changed: () => this.changed(),
    });
    this.clock = setInterval(() => {
      this.controls.tick();
      if (this.wantsPlay && this.voice === 'ready' && this.speech && !this.speech.online &&
          performance.now() >= (this.speechRetryAt ?? 0)) this.warmSpeech();
    }, 125);
    this.clock.unref();
  }

  operation(work) {
    const result = this.operations.then(work);
    this.operations = result.catch(() => {});
    return result;
  }

  start(voiceChannelId) {
    return this.operation(() => this.startGame(voiceChannelId));
  }

  async startGame(voiceChannelId) {
    if (this.game) throw new Error('A game is already active. Use /pokemon resume if it is paused.');
    if (this.discord && !this.config.voiceChannelIds.has(voiceChannelId)) {
      throw new Error('Join a configured voice channel to start the adventure.');
    }
    this.voiceChannelId = this.discord ? voiceChannelId : null;
    this.gameError = this.saveError = null;
    this.lastCommandError = null;
    this.lastRecognition = 'waiting for speech';
    this.phase = 'starting';
    this.changed();
    const game = new GameProcess(this.config);
    this.game = game;
    this.workerPaused = true;
    game.on('init', bytes => this.watch.startStream(bytes));
    game.on('media', bytes => this.watch.publish(bytes));
    game.on('saved', ({ time }) => {
      this.lastSave = time;
      this.saveError = null;
      this.changed();
    });
    game.on('save-error', ({ error }) => {
      this.saveError = error;
      console.error('Save failed:', error);
      this.changed();
    });
    game.once('closed', reason => {
      if (this.game !== game) return;
      if (this.phase === 'stopping' && !reason) return;
      this.resetResources();
      this.gameError = reason ?? 'Emulator exited unexpectedly';
      this.phase = 'error';
      this.changed();
    });
    try {
      const details = await game.ready();
      this.rom = details.rom;
      this.lastSave = details.lastSave;
      if (this.discord) await this.openVoice();
      this.wantsPlay = true;
      await this.syncPause();
      return details;
    } catch (error) {
      if (this.game === game) {
        this.resetResources();
        game.abort();
        await game.closed;
      }
      this.gameError = error.message;
      this.phase = 'error';
      this.changed();
      throw error;
    }
  }

  async openVoice() {
    this.voiceHandle?.close();
    this.voice = 'connecting';
    this.changed();
    const handle = this.discord.connect(this.voiceChannelId, {
      state: state => this.voiceChanged(state),
      mayRecord: id => this.playing() && this.speech.online && this.controls.eligible(id),
      received: (id, pcm) => this.hear(id, pcm),
      error: error => this.reportError(error),
    });
    this.voiceHandle = handle;
    this.warmSpeech();
    await handle.ready;
    this.voice = 'ready';
  }

  warmSpeech() {
    this.speechRetryAt = performance.now() + 15000;
    this.speech.start().catch(error => {
      if (this.speech.problem) console.error('Recognition unavailable:', error.message);
      this.changed();
    });
  }

  voiceChanged(state) {
    if (!this.game) return;
    this.voice = state;
    if (state !== 'ready') {
      this.invalidateSpeech();
      this.controls.clear();
    }
    this.changed();
    this.operation(async () => {
      if (this.game?.details && this.phase !== 'starting') await this.syncPause();
    }).catch(error => this.reportError(error));
  }

  async syncPause() {
    const game = this.game;
    if (!game?.details) return;
    const paused = !this.wantsPlay || (!!this.discord && this.voice !== 'ready');
    if (paused !== this.workerPaused) {
      await game.request('paused', { value: paused });
      if (this.game !== game) return;
      this.workerPaused = paused;
    }
    this.phase = paused ? 'paused' : 'running';
    this.changed();
  }

  playing() {
    return this.phase === 'running' && this.wantsPlay &&
      (!this.discord || this.voice === 'ready');
  }

  pause() {
    return this.operation(async () => {
      if (!this.game) throw new Error('There is no running game to pause');
      this.wantsPlay = false;
      this.controls.clear();
      this.invalidateSpeech();
      await this.syncPause();
    });
  }

  resume(voiceChannelId) {
    return this.operation(async () => {
      if (!this.game) return this.startGame(voiceChannelId);
      if (this.discord && voiceChannelId !== this.voiceChannelId) {
        throw new Error(`The adventure is active in <#${this.voiceChannelId}>. Use /pokemon stop, then resume from the other channel.`);
      }
      if (this.discord && this.voiceHandle?.closed()) await this.openVoice();
      this.wantsPlay = true;
      await this.syncPause();
      return null;
    });
  }

  stop() {
    return this.operation(async () => {
      if (!this.game) return;
      const game = this.game;
      this.wantsPlay = false;
      this.controls.clear();
      this.invalidateSpeech();
      await this.syncPause();
      // The close observer is needed until the worker acknowledges a successful save.
      this.phase = 'stopping';
      try {
        await game.stop();
      } catch (error) {
        if (this.game === game) {
          this.phase = 'paused';
          this.saveError = error.message;
          this.changed();
        }
        throw error;
      }
      if (this.game === game) this.resetResources();
      this.phase = 'stopped';
      this.gameError = null;
      this.changed();
    });
  }

  resetResources() {
    this.game = null;
    this.wantsPlay = false;
    this.workerPaused = true;
    this.invalidateSpeech();
    this.speech?.stop();
    this.controls.reset();
    const handle = this.voiceHandle;
    this.voiceHandle = null;
    handle?.close();
    this.voiceChannelId = null;
    this.voice = this.discord ? 'offline' : 'preview';
    this.watch.resetStream();
  }

  async shutdown() {
    clearInterval(this.clock);
    try {
      await this.stop();
    } finally {
      this.speech?.stop();
      if (this.game) {
        this.game.abort();
        await this.game.closed;
      }
    }
  }

  async save() {
    return this.operation(async () => {
      if (!this.game?.details) throw new Error('There is no running game to save');
      return this.game.request('save');
    });
  }

  async execute(command) {
    if (!this.playing() || !this.game) return false;
    if (command.kind === 'save') {
      await this.game.request('save');
      return true;
    }
    const { buttons, seconds, repeat, rapidTap } = command;
    const result = await this.game.request('input', { buttons, seconds, repeat, rapidTap });
    return result.executed;
  }

  async hear(id, pcm) {
    const epoch = this.epoch;
    try {
      const result = await this.speech.hear(id, pcm);
      if (!result || this.epoch !== epoch) return;
      const command = recognizeCommand(result, this.config);
      if (!command) {
        this.lastRecognition = result.words.length ? 'speech decoded, no matching command' : 'no words decoded';
        return;
      }
      this.lastRecognition = this.controls.offer(id, command) ? 'command accepted' : 'command skipped by the queue';
    } catch (error) {
      this.reportError(error);
    }
  }

  previewCommand(text) {
    return this.controls.offer('preview', parseCommand(text));
  }

  invalidateSpeech() {
    this.epoch++;
    this.voiceHandle?.clearCaptures();
    this.speech?.clear();
  }

  join(id, name) {
    if (!this.game || !this.controls.callbacks.present(id)) throw new Error('Join the configured voice channel first');
    this.controls.join(id, name);
    this.changed();
  }

  leave(id) {
    if (!this.controls.players.has(id)) return;
    this.invalidateSpeech();
    this.controls.leave(id);
    this.changed();
  }

  mode(mode) {
    if (!this.game) throw new Error('Start an adventure first');
    this.invalidateSpeech();
    this.controls.setMode(mode);
    this.changed();
  }

  controller(id) {
    this.invalidateSpeech();
    this.controls.setController(id);
    this.changed();
  }

  reportError(error) {
    this.lastCommandError = error.message;
    console.error('Session:', error.message);
    this.changed();
  }

  changed() {
    const { phase, rom, voice, lastSave } = this;
    const state = { phase, rom, voice, lastSave, ...this.controls.snapshot() };
    this.watch.status(state);
  }

  status() {
    const speechActive = Boolean(this.playing() && this.speech?.online);
    return {
      ...this.watch.state,
      speechActive,
      voiceChannelId: this.voiceChannelId,
      voiceDiagnostics: this.voiceHandle?.diagnostics?.(),
      lastRecognition: this.lastRecognition,
      gameError: this.gameError,
      saveError: this.saveError,
      speechError: this.speech?.problem,
      lastCommandError: this.lastCommandError,
      stream: Boolean(this.watch.init && this.watch.fragment),
      core: this.game?.details?.core,
    };
  }
}
