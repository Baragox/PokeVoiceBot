import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';

export class TestReceiver {
  speaking = new EventEmitter();
  streams = new Map();

  subscribe(id) {
    const stream = new PassThrough({ objectMode: true });
    this.streams.set(id, stream);
    stream.on('close', () => this.streams.delete(id));
    return stream;
  }
}
