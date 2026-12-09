import { createInterface } from 'node:readline';
import { spawnWorker } from './game.js';

export class SpeechService {
  constructor(config, changed = () => {}) {
    this.config = config;
    this.changed = changed;
    this.worker = null;
    this.online = false;
    this.starting = null;
    this.active = null;
    this.pending = [];
    this.problem = null;
  }

  start() {
    if (this.online) return Promise.resolve();
    if (this.starting) return this.starting;
    const child = spawnWorker(this.config.python, 'worker.speech', [this.config.model]);
    this.worker = child;
    let stderr = '';
    const lines = createInterface({ input: child.stdout });
    this.starting = new Promise((resolve, reject) => {
      const timeout = setTimeout(() => child.kill('SIGKILL'), 20000);
      const fail = reason => {
        clearTimeout(timeout);
        if (this.worker !== child) {
          reject(new Error('Recognition stopped'));
          return;
        }
        this.worker = null;
        this.online = false;
        this.starting = null;
        this.problem = reason;
        this.finish(new Error(reason));
        this.clear();
        reject(new Error(reason));
        this.changed();
      };
      child.once('error', error => fail(error.message));
      child.once('close', () => {
        lines.close();
        if (this.worker === child) fail(stderr.trim().split('\n').at(-1) || 'Recognition worker stopped');
        else {
          clearTimeout(timeout);
          reject(new Error('Recognition stopped'));
        }
      });
      child.stdin.on('error', () => child.kill('SIGKILL'));
      child.stderr.on('data', chunk => { stderr = (stderr + chunk.toString()).slice(-2000); });
      lines.on('line', line => {
        if (this.worker !== child) return;
        try {
          const message = JSON.parse(line);
          if (message.ready) {
            clearTimeout(timeout);
            this.online = true;
            this.starting = null;
            this.problem = null;
            resolve();
            this.changed();
          } else {
            this.finish(null, message);
            this.dispatch();
          }
        } catch {
          child.kill('SIGKILL');
        }
      });
    });
    return this.starting;
  }

  hear(id, pcm) {
    if (!this.online || this.pending.length >= 4 ||
        this.pending.some(item => item.id === id) || this.active?.id === id) return Promise.resolve(null);
    return new Promise((resolve, reject) => {
      this.pending.push({ id, pcm, resolve, reject, time: performance.now() });
      this.dispatch();
    });
  }

  dispatch() {
    if (!this.online || this.active) return;
    while (this.pending.length) {
      const item = this.pending.shift();
      if (performance.now() - item.time > 2000) {
        item.resolve(null);
        continue;
      }
      this.active = item;
      const header = Buffer.alloc(4);
      header.writeUInt32BE(item.pcm.length);
      item.timer = setTimeout(() => this.worker?.kill('SIGKILL'), 6000);
      this.worker.stdin.write(Buffer.concat([header, item.pcm]));
      return;
    }
  }

  finish(error, message) {
    const item = this.active;
    if (!item) return;
    clearTimeout(item.timer);
    this.active = null;
    if (error) item.reject(error);
    else item.resolve(message);
  }

  clear() {
    for (const item of this.pending.splice(0)) item.resolve(null);
  }

  stop() {
    const child = this.worker;
    this.worker = null;
    this.online = false;
    this.starting = null;
    this.problem = null;
    this.finish(null, null);
    this.clear();
    child?.kill();
  }
}
