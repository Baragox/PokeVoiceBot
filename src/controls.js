import { labelCommand } from './commands.js';

export const MODES = ['anarchy', 'democracy', 'single', 'turn'];
const INPUT_MAX_AGE_MS = 6000;

export class Controls {
  constructor(config, callbacks, now = () => performance.now()) {
    this.config = config;
    this.callbacks = callbacks;
    this.now = now;
    this.mode = 'anarchy';
    this.players = new Map();
    this.queue = [];
    this.votes = new Map();
    this.voteDue = null;
    this.cooldown = new Map();
    this.active = null;
    this.controller = null;
    this.turnPlayer = null;
    this.turnDue = 0;
    this.stopCooldown = -Infinity;
    this.last = [];
  }

  join(id, name) {
    this.players.set(id, name);
    this.tick();
  }

  leave(id) {
    const order = this.mode === 'turn' && this.turnPlayer === id ? [...this.players.keys()] : null;
    this.players.delete(id);
    this.cooldown.delete(id);
    this.votes.delete(id);
    this.queue = this.queue.filter(entry => entry.id !== id);
    if (this.active?.id === id) this.cancelActive();
    if (order) {
      const nextIndex = order.indexOf(id) + 1;
      this.turnPlayer = [...order.slice(nextIndex), ...order.slice(0, nextIndex)]
        .find(candidate => this.players.has(candidate) && this.callbacks.present(candidate)) ?? null;
      this.turnDue = this.now() + this.config.turnSeconds * 1000;
      this.clear();
      this.callbacks.invalidateSpeech();
    }
    this.tick();
  }

  clear() {
    this.queue.length = 0;
    this.votes.clear();
    this.voteDue = null;
    this.cancelActive();
  }

  reset() {
    this.clear();
    this.players.clear();
    this.cooldown.clear();
    this.last.length = 0;
    this.stopCooldown = -Infinity;
    this.turnPlayer = null;
    this.turnDue = 0;
    this.controller = null;
    this.mode = 'anarchy';
  }

  setMode(mode) {
    if (!MODES.includes(mode)) throw new Error('Unknown control mode');
    this.clear();
    this.mode = mode;
    this.turnPlayer = null;
    this.turnDue = 0;
    this.tick();
  }

  setController(id) {
    if (!this.players.has(id) || !this.callbacks.present(id)) {
      throw new Error('The controller must opt in from the game voice channel');
    }
    if (this.mode === 'single') this.clear();
    this.controller = id;
  }

  eligible(id) {
    if (!this.players.has(id) || !this.callbacks.present(id)) return false;
    if (this.mode === 'single') return this.controller === id;
    if (this.mode === 'turn') return this.turnPlayer === id;
    return true;
  }

  offer(id, command) {
    if (!command || !this.callbacks.playing() || !this.eligible(id)) return false;
    const now = this.now();
    if (command.kind === 'cancel') {
      if (this.stopCooldown > now) return false;
      this.stopCooldown = now + 350;
      this.clear();
      this.callbacks.invalidateSpeech();
      this.record({ id, command });
      return true;
    }
    if ((this.cooldown.get(id) ?? 0) > now) return false;
    const entry = { id, command, time: now };
    if (this.mode === 'democracy' && command.kind === 'input') {
      if (this.votes.has(id)) return false;
      this.votes.set(id, entry);
      this.voteDue ??= now + this.config.voteMs;
    } else {
      if (this.queue.length >= 8 || this.queue.some(item => item.id === id)) return false;
      this.queue.push(entry);
    }
    this.cooldown.set(id, now + 650);
    this.dispatch();
    return true;
  }

  tick() {
    const now = this.now();
    if (this.mode === 'turn') {
      const players = [...this.players.keys()].filter(id => this.callbacks.present(id));
      if (now >= this.turnDue || !players.includes(this.turnPlayer)) {
        const index = players.indexOf(this.turnPlayer);
        const next = players.length ? players[(index + 1) % players.length] : null;
        if (next !== this.turnPlayer) {
          this.clear();
          this.callbacks.invalidateSpeech();
          this.turnPlayer = next;
        }
        this.turnDue = now + this.config.turnSeconds * 1000;
      }
    }
    if (this.voteDue !== null && now >= this.voteDue) this.finishVote();
    this.dispatch();
  }

  finishVote() {
    const tally = new Map();
    for (const entry of this.votes.values()) {
      if (!this.eligible(entry.id)) continue;
      const key = JSON.stringify(entry.command);
      const group = tally.get(key) ?? [];
      group.push(entry);
      tally.set(key, group);
    }
    const winner = [...tally.values()].sort((a, b) => b.length - a.length)[0];
    if (winner && this.queue.length < 8) {
      this.queue.push({ ...winner[0], supporters: winner.map(entry => entry.id) });
    }
    this.votes.clear();
    this.voteDue = null;
  }

  cancelActive() {
    if (this.active && !this.active.cancelled) {
      this.active.cancelled = true;
      this.callbacks.cancel().catch(this.callbacks.error);
    }
  }

  dispatch() {
    if (this.active || !this.callbacks.playing()) return;
    while (this.queue.length) {
      const next = this.queue.shift();
      if (this.now() - next.time > INPUT_MAX_AGE_MS) continue;
      if (!this.eligible(next.id)) {
        const replacement = next.supporters?.find(id => this.eligible(id));
        if (!replacement) continue;
        next.id = replacement;
      }
      this.active = next;
      this.callbacks.changed();
      this.callbacks.execute(next.command).then(executed => {
        if (executed && !next.cancelled) this.record(next);
      }).catch(this.callbacks.error).finally(() => {
        if (this.active === next) this.active = null;
        this.callbacks.changed();
        this.dispatch();
      });
      return;
    }
  }

  record(entry) {
    const name = this.players.get(entry.id);
    this.last.unshift({
      button: labelCommand(entry.command),
      actor: name && this.config.showPlayer ? name : undefined,
      votes: entry.supporters?.length,
    });
    this.last.length = Math.min(6, this.last.length);
    this.callbacks.changed();
  }

  snapshot() {
    const controller = this.mode === 'turn' ? this.turnPlayer : this.controller;
    const active = this.active && !this.active.cancelled ? {
      button: labelCommand(this.active.command),
      actor: this.config.showPlayer ? this.players.get(this.active.id) : undefined,
    } : null;
    return {
      mode: this.mode,
      controller: ['turn', 'single'].includes(this.mode) ? this.players.get(controller) : null,
      participants: this.players.size,
      active,
      last: this.last,
    };
  }
}
