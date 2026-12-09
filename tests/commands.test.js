import assert from 'node:assert/strict';
import test from 'node:test';
import { parseCommand, recognizeCommand } from '../src/commands.js';
import { loadConfig } from '../src/config.js';

test('every GBA button has a simple spoken command and a key code', () => {
  for (const [spoken, button] of Object.entries({
    up: 'UP', down: 'DOWN', left: 'LEFT', right: 'RIGHT', alpha: 'A', bravo: 'B',
    lima: 'L', romeo: 'R', start: 'START', select: 'SELECT',
  })) {
    assert.deepEqual(parseCommand(`${spoken}.`),
      { kind: 'input', buttons: [button], seconds: 0.1, repeat: 1 });
  }
});

test('movement, repeats, scoped holds, running, save and stop parse', () => {
  assert.deepEqual(parseCommand('right three times'),
    { kind: 'input', buttons: ['RIGHT'], seconds: 0.1, repeat: 3 });
  assert.deepEqual(parseCommand('hold up for two seconds.'),
    { kind: 'input', buttons: ['UP'], seconds: 2, repeat: 1 });
  assert.deepEqual(parseCommand('run left'), { kind: 'input', buttons: ['B', 'LEFT'], seconds: 0.5, repeat: 1 });
  assert.equal(parseCommand('open menu').buttons[0], 'START');
  assert.equal(parseCommand('confirm').buttons[0], 'A');
  assert.equal(parseCommand('press Alpha').buttons[0], 'A');
  assert.equal(parseCommand('cancel').buttons[0], 'B');
  assert.equal(parseCommand('stop').kind, 'cancel');
  assert.equal(parseCommand('save the game').kind, 'save');
});

test('hold shortcuts take a duration directly after the button', () => {
  for (const text of ['hold left three', 'hold left - 3', 'hold left free']) {
    assert.deepEqual(parseCommand(text), { kind: 'input', buttons: ['LEFT'], seconds: 3, repeat: 1 });
  }
  assert.deepEqual(parseCommand('held right three'),
    { kind: 'input', buttons: ['RIGHT'], seconds: 3, repeat: 1 });
  assert.deepEqual(parseCommand('hold right to'),
    { kind: 'input', buttons: ['RIGHT'], seconds: 2, repeat: 1 });
  assert.deepEqual(parseCommand('hold right 1.5'),
    { kind: 'input', buttons: ['RIGHT'], seconds: 1.5, repeat: 1 });
  assert.deepEqual(parseCommand('hold left shoulder two'),
    { kind: 'input', buttons: ['L'], seconds: 2, repeat: 1 });
  assert.deepEqual(parseCommand('hold right four'),
    { kind: 'input', buttons: ['RIGHT'], seconds: 4, repeat: 1 });
  assert.equal(parseCommand('hold left zero'), null);
  assert.equal(parseCommand('hold right 10.1'), null);
});

test('ten-second holds work for all directions', () => {
  for (const [text, button] of [
    ['hold right ten', 'RIGHT'], ['hold left - 10', 'LEFT'], ['hold up for ten seconds', 'UP'],
    ['hold down ten', 'DOWN'],
  ]) {
    assert.deepEqual(parseCommand(text), { kind: 'input', buttons: [button], seconds: 10, repeat: 1 });
  }
});

test('hold A and hold Alpha request repeat taps for the duration', () => {
  for (const text of ['hold A 8', 'hold Alpha eight', 'hold a - 8']) {
    assert.deepEqual(parseCommand(text), {
      kind: 'input', buttons: ['A'], seconds: 8, repeat: 1, rapidTap: true,
    });
  }
  assert.deepEqual(parseCommand('hold Alpha ten'), {
    kind: 'input', buttons: ['A'], seconds: 10, repeat: 1, rapidTap: true,
  });
});

test('hold duration accepts four and its transcription variants', () => {
  for (const [text, button] of [
    ['hold right for', 'RIGHT'], ['hold left fore', 'LEFT'], ['hold up for seconds', 'UP'],
    ['hold down for for seconds', 'DOWN'], ['hold Alpha for', 'A'], ['hold A for four seconds', 'A'],
  ]) {
    const command = parseCommand(text);
    assert.equal(command?.seconds, 4);
    assert.deepEqual(command.buttons, [button]);
  }
  assert.equal(parseCommand('hold right for me'), null);
});

test('a spoken hold can recover one uncertain button word when the duration is clear', () => {
  const transcript = {
    text: 'hold alpha for',
    words: [{ word: 'hold', conf: 0.65 }, { word: 'alpha', conf: 0.34 }, { word: 'for', conf: 0.75 }],
  };
  assert.deepEqual(recognizeCommand(transcript, { minWordConfidence: 0.5 }),
    { kind: 'input', buttons: ['A'], seconds: 4, repeat: 1, rapidTap: true });
  assert.equal(recognizeCommand(transcript, { minWordConfidence: 1 }), null);
  assert.equal(recognizeCommand({
    ...transcript, words: [{ word: 'hold', conf: 1 }, { word: 'alpha', conf: 1 }, { word: 'for', conf: 0.41 }],
  }, { minWordConfidence: 0.5 }), null);
});

test('a clear direction supports a less certain hold verb and number', () => {
  const config = { minWordConfidence: 0.5 };
  for (const [text, scores, button, seconds] of [
    ['hold up three', [0.24, 0.9, 0.25], 'UP', 3],
    ['old down tree', [0.26, 0.91, 0.25], 'DOWN', 3],
    ['hole left won', [0.32, 0.85, 0.27], 'LEFT', 1],
    ['held right for four seconds', [0.27, 0.89, 0.87, 0.22, 0.8], 'RIGHT', 4],
    ['hold down for for seconds', [0.24, 0.88, 0.73, 0.23, 0.78], 'DOWN', 4],
    ['hold down ten', [0.24, 0.88, 0.22], 'DOWN', 10],
  ]) {
    const words = text.split(' ').map((word, index) => ({ word, conf: scores[index] }));
    assert.deepEqual(recognizeCommand({ text, words }, config),
      { kind: 'input', buttons: [button], seconds, repeat: 1 }, text);
  }

  const words = [{ word: 'hold', conf: 0.3 }, { word: 'alpha', conf: 0.9 }, { word: 'ate', conf: 0.24 }];
  assert.deepEqual(recognizeCommand({ text: 'hold alpha ate', words }, config),
    { kind: 'input', buttons: ['A'], seconds: 8, repeat: 1, rapidTap: true });
});

test('the lower hold threshold requires a complete phrase and a clear button', () => {
  const config = { minWordConfidence: 0.5 };
  for (const [text, scores] of [
    ['hold down six', [0.24, 0.41, 0.25]],
    ['hold down three', [0.8, 0.87, 0.19]],
    ['hold down three', [0.19, 0.87, 0.8]],
    ['hold right to', [0.9, 0.9, 0.25]],
    ['hold right for', [0.9, 0.9, 0.25]],
    ['hold right', [0.9, 0.9]],
    ['hold up three people', [0.9, 0.9, 0.9, 0.9]],
    ['hold right 11', [0.9, 0.9, 0.9]],
    ['old friend won', [0.9, 0.9, 0.9]],
    ['right', [0.3]],
    ['three', [0.9]],
  ]) {
    const words = text.split(' ').map((word, index) => ({ word, conf: scores[index] }));
    assert.equal(recognizeCommand({ text, words }, config), null, text);
  }
});

test('ordinary conversation, ambiguous commands and low-confidence words are discarded', () => {
  for (const line of [
    '', 'go left', 'I think right is correct', 'Pokémon is fun', 'right but after dinner',
    'be', 'are', 'hold A for 60 seconds', 'move right ten times', 'reset', 'erase the save',
    'use thunderbolt', 'walk alpha', 'press right 0 times',
  ]) assert.equal(parseCommand(line), null, line);
  assert.equal(recognizeCommand({
    text: 'up', words: [{ conf: 0.31 }],
  }, { minWordConfidence: 0.5 }), null);
});

test('a close decoder alternative can recover a short button command', () => {
  const config = { minWordConfidence: 0.5 };
  const transcript = {
    text: 'elsa', words: [{ conf: 0.63 }],
    alternatives: [{ text: 'elsa', confidence: 85 }, { text: 'alpha', confidence: 84 }],
  };
  assert.equal(recognizeCommand(transcript, config).buttons[0], 'A');
  assert.equal(recognizeCommand(transcript, { minWordConfidence: 1 }), null);
  assert.equal(recognizeCommand({ ...transcript, words: [{ conf: 1 }, { conf: 1 }] }, config), null);
  assert.equal(recognizeCommand({
    ...transcript, alternatives: [{ text: 'elsa', confidence: 90 }, { text: 'alpha', confidence: 84 }],
  }, config), null);
});

test('the remote viewer requires an HTTPS origin and valid Discord ACLs', () => {
  const common = { CORE_PATH: 'fake-core', ROM_PATH: 'fake.gba' };
  assert.throws(() => loadConfig({ ...common, WATCH_PUBLIC_URL: 'http://home.example.com' }, true), /HTTPS/);
  assert.throws(() => loadConfig({ ...common, WATCH_PUBLIC_URL: 'https://home.example.com/path' }, true), /origin/);
  assert.equal(loadConfig(common, true).watchUrl, 'http://127.0.0.1:8787');
  const discord = { ...common, DISCORD_TOKEN: 'test', VOSK_MODEL: 'models',
    DISCORD_GUILD_ID: '123456789012345678', DISCORD_VOICE_CHANNEL_ID: '123456789012345677' };
  assert.throws(() => loadConfig(discord, false), /PLAYER_USER_IDS/);
  assert.throws(() => loadConfig({ ...discord, PLAYER_ROLE_IDS: 'friend' }, false), /snowflakes/);
});

test('the same setting accepts one voice channel or a comma-separated allowlist', () => {
  const env = {
    CORE_PATH: 'fake-core', ROM_PATH: 'fake.gba', DISCORD_TOKEN: 'test',
    VOSK_MODEL: 'models', DISCORD_GUILD_ID: '123456789012345678', PLAYER_USER_IDS: '123456789012345676',
  };
  const first = '123456789012345671';
  const second = '123456789012345672';
  assert.deepEqual([...loadConfig({ ...env, DISCORD_VOICE_CHANNEL_ID: first }, false).voiceChannelIds], [first]);
  assert.deepEqual(
    [...loadConfig({ ...env, DISCORD_VOICE_CHANNEL_ID: `${first}, ${second}` }, false).voiceChannelIds],
    [first, second],
  );
  assert.throws(() => loadConfig({ ...env, DISCORD_VOICE_CHANNEL_ID: ',' }, false), /at least one voice channel ID/);
});
