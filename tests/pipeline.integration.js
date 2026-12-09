import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import test from 'node:test';
import { setTimeout as sleep } from 'node:timers/promises';

import OpusScript from 'opusscript';
import { WebSocket } from 'ws';
import { parseCommand } from '../src/commands.js';
import { loadConfig } from '../src/config.js';
import { GameProcess } from '../src/game.js';
import { Session } from '../src/session.js';
import { VoiceCollector } from '../src/voice.js';
import { WatchServer } from '../src/watch.js';
import { openBrowser, waitFor } from './browser.js';
import { TestReceiver } from './receiver.js';

const base = {
  ...process.env,
  CORE_PATH: process.env.TEST_CORE,
  ROM_PATH: process.env.TEST_ROM,
  SAVE_INTERVAL_SECONDS: '5',
};
const model = process.env.TEST_VOSK_MODEL;

async function root() {
  const dir = await mkdtemp(join(tmpdir(), 'voice-gba-test-'));
  return dir;
}

async function battery(dataDir) {
  const [gameFolder] = await readdir(dataDir);
  return readFile(join(dataDir, gameFolder, 'game.sav'));
}

test('mGBA presses all physical keys and recovers battery and state after clean stop, kill and corruption', { timeout: 30000 }, async t => {
  const data = await root();
  const config = loadConfig({ ...base, DATA_DIR: data }, true);
  const games = [];
  t.after(async () => {
    for (const game of games) {
      game.abort();
      await game.closed;
    }
    await rm(data, { recursive: true, force: true, maxRetries: 5 });
  });
  const launch = (overrides = {}) => {
    const game = new GameProcess({ ...config, ...overrides });
    games.push(game);
    return game;
  };
  const game = launch();
  assert.equal((await game.ready()).restored, 'fresh');
  const competitor = launch();
  await assert.rejects(competitor.ready(), /already in use/);
  await game.request('paused', { value: false });

  const keyBits = ['A', 'B', 'SELECT', 'START', 'RIGHT', 'LEFT', 'UP', 'DOWN', 'R', 'L'];
  for (const [bit, key] of keyBits.entries()) {
    assert.equal((await game.request('input', { buttons: [key], repeat: 1, seconds: 0.10 })).executed, true);
    await game.request('save');
    assert.equal((await battery(data)).readUInt16LE(), 1 << bit, key);
  }
  const saved = await battery(data);
  if (process.env.TEST_FLASH === '1') assert.equal(saved.length, 128 * 1024);
  const initialCount = saved[2];
  await game.request('input', { buttons: ['RIGHT'], seconds: 0.1, repeat: 3 });
  await game.request('save');
  assert.equal((await battery(data))[2], (initialCount + 3) % 256);
  await game.request('input', { buttons: ['B', 'RIGHT'], seconds: 0.40, repeat: 1 });
  await game.request('save');
  assert.equal((await battery(data)).readUInt16LE(), 18);
  await assert.rejects(game.request('input', { buttons: ['LEFT'], seconds: 10.1, repeat: 1 }), /bound/);
  const holdStarted = performance.now();
  assert.deepEqual(await game.request('input', { buttons: ['UP'], seconds: 10, repeat: 1 }), { executed: true });
  assert(performance.now() - holdStarted >= 9900, 'the full hold crosses the former emulator timeout');
  await game.request('save');
  assert.equal((await battery(data)).readUInt16LE(), 64);
  const held = game.request('input', { buttons: ['LEFT'], seconds: 10, repeat: 1 });
  await sleep(150);
  await game.request('cancel');
  assert.deepEqual(await held, { executed: false });
  await game.request('paused', { value: true });
  await assert.rejects(game.request('input', { buttons: ['A'], seconds: 0.1, repeat: 1 }), /paused/);
  await game.stop();

  const resumed = launch();
  assert.equal((await resumed.ready()).restored, 'state');
  assert.equal((await battery(data)).readUInt16LE(), 32);
  await resumed.request('paused', { value: false });
  await resumed.request('input', { buttons: ['A'], seconds: 0.10, repeat: 1 });
  await resumed.request('save');
  resumed.abort();
  await resumed.closed;

  const crashRecovered = launch();
  assert.equal((await crashRecovered.ready()).restored, 'state');
  await crashRecovered.request('paused', { value: false });
  await sleep(300);
  await crashRecovered.request('save');
  assert.equal((await battery(data)).readUInt16LE(), 1);
  await crashRecovered.stop();

  const saveFolder = join(data, (await readdir(data))[0]);
  const newest = (await readdir(saveFolder)).filter(name => name.startsWith('checkpoint-')).sort().at(-1);
  await writeFile(join(saveFolder, newest), 'damaged archive');
  const fallback = launch();
  assert.equal((await fallback.ready()).restored, 'state');
  await fallback.stop();

  const batteryOnly = launch({ saveStates: false });
  assert.equal((await batteryOnly.ready()).restored, 'battery');
  await batteryOnly.request('paused', { value: false });
  await batteryOnly.request('input', { buttons: ['B'], seconds: 0.1, repeat: 1 });
  await batteryOnly.stop();
  assert.equal((await battery(data)).readUInt16LE(), 2);
});

function flite(phrase, voice, volume) {
  const result = spawnSync(process.env.FFMPEG_BIN || 'ffmpeg', [
    '-v', 'error', '-f', 'lavfi', '-i', `flite=text='${phrase}':voice=${voice}`,
    '-af', `volume=${volume}dB,adelay=60,apad=pad_dur=0.20`, '-ar', '48000', '-ac', '2', '-f', 's16le', '-',
  ]);
  if (result.error || result.status) throw new Error(result.error?.message ?? result.stderr.toString());
  return result.stdout;
}

function packets(pcm) {
  const encoder = new OpusScript(48000, 2, OpusScript.Application.VOIP);
  try {
    const result = [];
    for (let pos = 0; pos + 3840 <= pcm.length; pos += 3840) {
      result.push(encoder.encode(pcm.subarray(pos, pos + 3840), 960));
    }
    return result;
  } finally {
    encoder.delete();
  }
}

function sendSpeech(receiver, speakers) {
  const prepared = speakers.map(({ id, phrase, voice = 'slt', volume = 0 }) => ({
    id, frames: packets(flite(phrase, voice, volume)),
  }));
  for (const { id } of prepared) receiver.speaking.emit('start', id);
  const frameCount = Math.max(...prepared.map(item => item.frames.length));
  for (let i = 0; i < frameCount; i++) {
    for (const { id, frames } of prepared) {
      if (frames[i]) receiver.streams.get(id)?.write(frames[i]);
    }
  }
  for (const { id } of prepared) receiver.streams.get(id)?.end();
}

test('synthetic speech through per-user Opus and Vosk drives shared mGBA and a playable live feed', { timeout: 45000 }, async t => {
  assert(model, 'Set TEST_VOSK_MODEL to the installed model directory');
  const dir = await root();
  const config = {
    ...loadConfig({ ...base, DATA_DIR: join(dir, 'data'), WAKE_WORD: 'press' }, true),
    model: resolve(model), host: '127.0.0.1', port: 0,
    voiceChannelIds: new Set(['first', 'second']),
  };
  const watch = new WatchServer(config);
  const { port } = await watch.listen();
  config.watchUrl = `http://127.0.0.1:${port}`;
  const receiver = new TestReceiver();
  let events;
  const connections = [];
  const bridge = {
    canPlay: id => id === 'one' || id === 'two',
    connect(channelId, callbacks) {
      connections.push(channelId);
      events = callbacks;
      const collector = new VoiceCollector(receiver, callbacks.mayRecord, callbacks.received, callbacks.error);
      return {
        ready: Promise.resolve(),
        close: () => collector.close(),
        closed: () => false,
        clearCaptures: () => collector.clear(),
        drop: id => collector.drop(id),
      };
    },
  };
  const session = new Session(config, watch, bridge);
  const cleanups = [];
  t.after(async () => {
    cleanups.reverse().forEach(fn => fn());
    try {
      await session.shutdown();
    } finally {
      watch.close();
      await rm(dir, { recursive: true, force: true, maxRetries: 5 });
    }
  });
  await assert.rejects(session.start('outside'), /configured voice channel/);
  await session.start('first');
  assert.equal(session.status().voiceChannelId, 'first');
  await assert.rejects(session.resume('second'), /active in/);
  assert.deepEqual(connections, ['first']);
  session.join('one', 'One');
  session.join('two', 'Two');
  await waitFor(() => session.speech.online && watch.fragment, 'recognition and video startup');
  const url = watch.link();
  const viewer = new WebSocket(`ws://127.0.0.1:${port}/live`, { origin: config.watchUrl });
  cleanups.push(() => viewer.terminate());
  const videoPackets = [];
  viewer.on('message', (data, binary) => { if (binary) videoPackets.push(data); });
  await once(viewer, 'open');
  viewer.send(new URLSearchParams(new URL(url).hash.slice(1)).get('ticket'));
  await waitFor(() => videoPackets.length >= 4, 'fragmented video over the watch socket');

  let evaluate;
  let initialPixel;
  const pixelProbe = `(() => {
    const video = document.querySelector('video');
    if (!video || video.readyState < 2) return null;
    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = 1;
    canvas.getContext('2d').drawImage(video, 120, 80, 1, 1, 0, 0, 1, 1);
    return [...canvas.getContext('2d').getImageData(0, 0, 1, 1).data];
  })()`;
  if (process.env.TEST_BROWSER) {
    evaluate = await openBrowser(process.env.TEST_BROWSER, join(dir, 'chromium'), url, fn => cleanups.push(fn));
    await waitFor(() => evaluate('document.querySelector("video")?.currentTime > 0.2'), 'real browser playback');
    initialPixel = await waitFor(() => evaluate(pixelProbe), 'first decoded browser frame');
    assert.equal(await evaluate('document.querySelector("video").videoWidth'), 480);
    // Headless browsers may expose the API without an available desktop surface.
    const floating = await evaluate(`(async () => {
      if (!window.documentPictureInPicture) return false;
      document.querySelector('#float').click();
      await new Promise(resolve => setTimeout(resolve, 450));
      const pip = documentPictureInPicture.window;
      const showingVideo = Boolean(pip?.document.querySelector('video'));
      pip?.close();
      return showingVideo;
    })()`, { userGesture: true, awaitPromise: true });
    t.diagnostic(`Chromium Document Picture-in-Picture accepted in this environment: ${floating}`);
  }

  sendSpeech(receiver, [
    { id: 'one', phrase: 'we should go right in maple' },
    { id: 'two', phrase: 'elsa', voice: 'rms' },
    { id: 'blocked', phrase: 'alpha', voice: 'rms' },
  ]);
  await waitFor(() => !receiver.streams.size && !session.speech.active && !session.speech.pending.length, 'ordinary speech processing');
  assert.equal(session.controls.last.length, 0);

  sendSpeech(receiver, [
    { id: 'one', phrase: 'right' },
    { id: 'two', phrase: 'alpha', voice: 'rms', volume: -18 },
  ]);
  const endOfUtterances = performance.now();
  await waitFor(() => session.controls.last.length === 2, 'two recognized and serialized commands');
  assert.deepEqual(session.controls.last.map(item => item.button).sort(), ['A', 'RIGHT']);
  // Simultaneous speakers enter the queue in recognition order, which can vary with the pause.
  const lastMask = session.controls.last[0].button === 'A' ? 1 : 16;
  await session.save();
  assert.equal((await battery(config.data)).readUInt16LE(), lastMask);
  if (evaluate) {
    await waitFor(async () => {
      const pixel = await evaluate(pixelProbe);
      return pixel && Math.abs(pixel[0] - initialPixel[0]) > 30 &&
        Math.abs(pixel[0] - lastMask * 8) < 25 && pixel[1] < 25 && pixel[2] < 25;
    }, 'visible browser frame after spoken command');
    t.diagnostic(`End of injected utterances to last command visible in Chromium: ${Math.round(performance.now() - endOfUtterances)} ms`);
  }

  const previousPresses = (await battery(config.data))[2];
  const timedTaps = parseCommand('hold A 8');
  await waitFor(() => session.controls.offer('one', timedTaps), 'acceptance of timed A taps');
  const tappingStarted = performance.now();
  await waitFor(() => session.controls.last[0]?.button === 'Tap A · 8s', 'eight seconds of A taps');
  assert(performance.now() - tappingStarted >= 7900);
  await session.save();
  const afterTaps = await battery(config.data);
  assert.equal(afterTaps.readUInt16LE(), 1);
  const taps = (afterTaps[2] - previousPresses + 256) % 256;
  assert(taps >= 55 && taps <= 80, `expected rapid separate taps, got ${taps}`);
  t.diagnostic(`The emulator registered ${taps} separate A presses in eight seconds.`);

  await waitFor(() => session.controls.offer('one', timedTaps), 'acceptance of another timed A input');
  await sleep(250);
  assert(session.controls.offer('one', parseCommand('stop')));
  await waitFor(() => !session.controls.active, 'timed A input cancelled');
  await session.save();
  const stoppedCount = (await battery(config.data))[2];
  await sleep(250);
  await session.save();
  assert.equal((await battery(config.data))[2], stoppedCount);

  events.state('reconnecting');
  await waitFor(() => session.phase === 'paused', 'automatic pause during a voice disconnect');
  assert.equal(session.status().speechActive, false);
  events.state('ready');
  await waitFor(() => session.playing(), 'automatic resume when voice recovers');

  if (process.platform === 'linux') {
    const processes = { node: process.pid, emulator: session.game.child.pid, vosk: session.speech.worker.pid };
    const rss = [];
    for (const [name, pid] of Object.entries(processes)) {
      const status = await readFile(`/proc/${pid}/status`, 'utf8').catch(() => '');
      const match = /^VmRSS:\s+(\d+)/m.exec(status);
      if (match) rss.push(`${name} ${Math.round(Number(match[1]) / 1024)} MiB`);
    }
    if (rss.length) t.diagnostic(`Resident memory snapshot while playing: ${rss.join(', ')}`);
  }
  const oldRecognition = session.speech.worker;
  oldRecognition.kill('SIGKILL');
  await waitFor(() => !session.speech.online, 'speech failure detection');
  assert.equal(session.playing(), true);
  session.speechRetryAt = 0;
  await waitFor(() => session.speech.online && session.speech.worker !== oldRecognition, 'speech recovery');

  const mp4 = join(dir, 'capture.mp4');
  const recording = Buffer.concat(videoPackets);
  await writeFile(mp4, recording);
  const probe = spawnSync(process.env.FFPROBE_BIN || 'ffprobe', [
    '-v', 'error', '-show_entries', 'stream=codec_name,width,height:format=duration', '-of', 'json', mp4,
  ]);
  assert.equal(probe.status, 0, probe.stderr?.toString());
  const { streams, format } = JSON.parse(probe.stdout);
  assert.deepEqual(streams, [{ codec_name: 'h264', width: 480, height: 320 }, { codec_name: 'aac' }]);
  const audio = spawnSync(process.env.FFMPEG_BIN || 'ffmpeg', [
    '-v', 'error', '-i', mp4, '-map', '0:a', '-t', '1.5', '-f', 's16le', '-',
  ]);
  assert.equal(audio.status, 0, audio.stderr?.toString());
  assert(audio.stdout.some(byte => byte !== 0), 'test cartridge produced audible PCM');
  await session.stop();
  assert.equal(session.phase, 'stopped');
  assert.equal(session.status().voiceChannelId, null);
  assert.equal((await session.resume('second')).restored, 'state');
  assert.equal(session.status().voiceChannelId, 'second');
  assert.deepEqual(connections, ['first', 'second']);
  const payloadBytes = recording.length - videoPackets[0].length;
  t.diagnostic(`Watch socket average payload for the test cartridge: ${Math.round(payloadBytes * 8 / Number(format.duration))} bit/s`);
});
