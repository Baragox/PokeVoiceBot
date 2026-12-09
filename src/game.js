import { EventEmitter } from 'node:events';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { MAX_HOLD_SECONDS } from './commands.js';

const REQUEST_TIMEOUT_MS = 9000;
const INPUT_TIMEOUT_MARGIN_MS = 5000;
const project = fileURLToPath(new URL('../', import.meta.url));
const { DISCORD_TOKEN: _discordToken, ...workerEnv } = process.env;

export function spawnWorker(python, entry, args) {
  return spawn(python, ['-u', '-m', entry, ...args], {
    cwd: project, env: workerEnv, stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true,
  });
}

export class GameProcess extends EventEmitter {
  constructor(config) {
    super();
    const args = [
      '--core', config.core, '--rom', config.rom, '--data', config.data,
      '--interval', String(config.interval), '--keep', String(config.keep),
    ];
    if (config.importSav) args.push('--import-sav', config.importSav);
    if (!config.saveStates) args.push('--battery-only');
    if (!config.audio) args.push('--mute');
    this.child = spawnWorker(config.python, 'worker.game', args);
    this.requests = new Map();
    this.counter = 0;
    this.buffer = Buffer.alloc(0);
    this.details = null;
    this.fault = null;
    this.stderr = '';
    this.child.stdout.on('data', chunk => {
      try {
        this.decode(chunk);
      } catch (error) {
        this.fault = error.message;
        this.abort();
      }
    });
    this.child.stderr.on('data', chunk => {
      this.stderr = (this.stderr + chunk.toString()).slice(-3000);
    });
    this.child.stdin.on('error', error => { this.fault ??= error.message; });
    this.child.on('error', error => { this.fault ??= error.message; });
    this.closed = new Promise(resolve => {
      this.child.once('close', (code, signal) => {
        this.fault ??= code === 0 ? null : `Emulator exited (${signal ?? code})`;
        for (const request of this.requests.values()) {
          clearTimeout(request.timer);
          request.reject(new Error(this.fault ?? 'Emulator stopped'));
        }
        this.requests.clear();
        if (this.fault) console.error(this.fault, this.stderr.trim());
        this.emit('closed', this.fault);
        resolve();
      });
    });
  }

  decode(chunk) {
    this.buffer = this.buffer.length ? Buffer.concat([this.buffer, chunk]) : chunk;
    while (this.buffer.length >= 5) {
      const kind = String.fromCharCode(this.buffer[0]);
      const length = this.buffer.readUInt32BE(1);
      if (length > 8 * 1024 * 1024) throw new Error('Invalid emulator packet length');
      if (this.buffer.length < 5 + length) return;
      const body = this.buffer.subarray(5, 5 + length);
      this.buffer = this.buffer.subarray(5 + length);
      if (kind === 'I') this.emit('init', body);
      else if (kind === 'M') this.emit('media', body);
      else if (kind === 'J') this.onMessage(JSON.parse(body));
      else throw new Error('Invalid emulator packet type');
    }
  }

  onMessage(message) {
    if (message.reply) {
      const request = this.requests.get(message.reply);
      if (!request) return;
      this.requests.delete(message.reply);
      clearTimeout(request.timer);
      if (message.error) request.reject(new Error(message.error));
      else request.resolve(message.result);
      return;
    }
    if (message.event === 'fatal') this.fault = message.error;
    if (message.event === 'ready') this.details = message;
    this.emit(message.event, message);
  }

  ready() {
    if (this.details) return Promise.resolve(this.details);
    return new Promise((resolve, reject) => {
      const finish = (error, info) => {
        clearTimeout(timer);
        this.off('ready', onReady);
        this.off('closed', onClose);
        if (error) reject(error);
        else resolve(info);
      };
      const onReady = info => finish(null, info);
      const onClose = error => finish(new Error(error ?? 'Emulator stopped during startup'));
      const timer = setTimeout(() => finish(new Error('Emulator startup timed out')), 15000);
      this.once('ready', onReady);
      this.once('closed', onClose);
    });
  }

  request(action, params = {}) {
    const id = ++this.counter;
    const heldMs = action === 'input' && Number.isFinite(params.seconds)
      ? Math.min(params.seconds, MAX_HOLD_SECONDS) * 1000 : 0;
    const timeout = Math.max(REQUEST_TIMEOUT_MS, heldMs + INPUT_TIMEOUT_MARGIN_MS);
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.requests.delete(id);
        this.fault = 'Emulator stopped responding';
        this.abort();
        reject(new Error(this.fault));
      }, timeout);
      this.requests.set(id, { resolve, reject, timer });
      this.child.stdin.write(JSON.stringify({ id, action, ...params }) + '\n', error => {
        if (!error || !this.requests.delete(id)) return;
        clearTimeout(timer);
        reject(error);
      });
    });
  }

  async stop() {
    await this.request('shutdown');
    this.child.stdin.end();
    const timer = setTimeout(() => this.abort(), 3000);
    try {
      await this.closed;
      if (this.fault) throw new Error(this.fault);
    } finally {
      clearTimeout(timer);
    }
  }

  abort() {
    this.child.kill('SIGKILL');
  }
}
