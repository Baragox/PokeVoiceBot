import assert from 'node:assert/strict';
import { EventEmitter, once } from 'node:events';
import test from 'node:test';
import { setImmediate } from 'node:timers/promises';
import OpusScript from 'opusscript';
import { WebSocket } from 'ws';
import { VoiceCollector, mono16k } from '../src/voice.js';
import { WatchServer } from '../src/watch.js';

import { TestReceiver } from './receiver.js';

test('resampling keeps negative values and averages both channels', () => {
  const samples = Buffer.alloc(12);
  [100, 200, 300, -100, -200, -900].forEach((value, index) => samples.writeInt16LE(value, index * 2));
  assert.equal(mono16k(samples).readInt16LE(), -100);
});

test('per-user Opus capture keeps simultaneous speakers separate and ignores unauthorized users', async () => {
  const receiver = new TestReceiver();
  const done = new Map();
  const collector = new VoiceCollector(receiver, id => id !== 'blocked',
    (id, pcm) => done.set(id, pcm), assert.fail);
  for (const id of ['one', 'two', 'blocked']) receiver.speaking.emit('start', id);
  assert.equal(receiver.streams.has('blocked'), false);
  const enc = new OpusScript(48000, 2, OpusScript.Application.VOIP);
  const silence = Buffer.alloc(3840);
  const tone = Buffer.alloc(3840);
  for (let i = 0; i < tone.length; i += 4) {
    const sample = Math.round(2000 * Math.sin(i / 4 * 0.2));
    tone.writeInt16LE(sample, i);
    tone.writeInt16LE(sample, i + 2);
  }
  for (let frame = 0; frame < 20; frame++) {
    receiver.streams.get('one').write(enc.encode(silence, 960));
    receiver.streams.get('two').write(enc.encode(tone, 960));
  }
  for (const stream of receiver.streams.values()) stream.end();
  await setImmediate();
  assert.equal(done.size, 2);
  assert.notDeepEqual(done.get('one'), done.get('two'));
  collector.close();
  enc.delete();
});

test('a live microphone stream delivers both normal and soft utterances between quiet packets', async t => {
  const receiver = new TestReceiver();
  const utterances = [];
  const collector = new VoiceCollector(receiver, () => true, (_, pcm) => utterances.push(pcm), assert.fail);
  t.after(() => collector.close());
  const encoder = new OpusScript(48000, 2, OpusScript.Application.VOIP);
  t.after(() => encoder.delete());
  const block = volume => {
    const pcm = Buffer.alloc(3840);
    for (let index = 0; index < 960; index++) {
      const sample = Math.round(volume * Math.sin(index / 7));
      pcm.writeInt16LE(sample, index * 4);
      pcm.writeInt16LE(sample, index * 4 + 2);
    }
    return pcm;
  };
  receiver.speaking.emit('start', 'player');
  const stream = receiver.streams.get('player');
  const levels = [[1600, 80], [145, 80], [1600, 150]];
  for (const [utterance, [voiceLevel, noiseLevel]] of levels.entries()) {
    const voice = block(voiceLevel);
    const roomNoise = block(noiseLevel);
    for (let i = 0; i < 20; i++) stream.write(encoder.encode(voice, 960));
    for (let i = 0; i < 11; i++) stream.write(encoder.encode(roomNoise, 960));
    assert.equal(utterances.length, utterance + 1);
    for (let i = 0; i < 29; i++) stream.write(encoder.encode(roomNoise, 960));
    assert.equal(stream.destroyed, false);
  }
  stream.end();
  await setImmediate();
  assert.equal(utterances.length, 3);
  assert.deepEqual(collector.counts, { captures: 1, packets: 180, utterances: 3, tooLong: 0 });
});

test('a pause in packets submits speech while the Discord subscription is still open', async t => {
  const receiver = new TestReceiver();
  const audio = new EventEmitter();
  const collector = new VoiceCollector(receiver, () => true, (_, pcm) => audio.emit('utterance', pcm), assert.fail);
  t.after(() => collector.close());
  const encoder = new OpusScript(48000, 2, OpusScript.Application.VOIP);
  t.after(() => encoder.delete());
  const voice = Buffer.alloc(3840);
  for (let i = 0; i < 960; i++) {
    const sample = Math.round(2000 * Math.sin(i / 7));
    voice.writeInt16LE(sample, i * 4);
    voice.writeInt16LE(sample, i * 4 + 2);
  }
  receiver.speaking.emit('start', 'player');
  const stream = receiver.streams.get('player');
  const received = once(audio, 'utterance', { signal: AbortSignal.timeout(300) });
  for (let i = 0; i < 15; i++) stream.write(encoder.encode(voice, 960));
  const [pcm] = await received;
  assert.equal(pcm.length, 9600);
  assert.equal(stream.destroyed, false);
});

test('viewer rejects forged links and allows read-only viewing with a signed link', async (t) => {
  const watch = new WatchServer({ host: '127.0.0.1', port: 0, watchUrl: 'http://127.0.0.1', maxViewers: 2 });
  t.after(() => watch.close());
  const { port } = await watch.listen();
  watch.config.watchUrl = `http://127.0.0.1:${port}`;
  const url = `ws://127.0.0.1:${port}/live`;
  const origin = watch.config.watchUrl;

  const bad = new WebSocket(url, { origin });
  await once(bad, 'open');
  bad.send('bad-token');
  assert.equal((await once(bad, 'close'))[0], 1008);

  const viewer = new WebSocket(url, { origin });
  t.after(() => viewer.terminate());
  await once(viewer, 'open');
  const token = new URLSearchParams(new URL(watch.link()).hash.slice(1)).get('ticket');
  viewer.send(token);
  assert.equal(JSON.parse((await once(viewer, 'message'))[0]).type, 'status');
  viewer.send('inject input');
  assert.equal((await once(viewer, 'close'))[0], 1008);
});
