import assert from 'node:assert/strict';
import test from 'node:test';
import { setImmediate } from 'node:timers/promises';
import { Controls } from '../src/controls.js';

const key = button => ({ kind: 'input', buttons: [button], repeat: 1, seconds: 0.1 });

function setup() {
  let clock = 100;
  let enabled = true;
  const present = new Set(['one', 'two', 'three', 'four']);
  const calls = [];
  const commandPromises = [];
  let invalidations = 0;
  let cancellations = 0;
  const control = new Controls({ voteMs: 2200, turnSeconds: 5, showPlayer: true }, {
    present: id => present.has(id),
    playing: () => enabled,
    execute: command => {
      calls.push(command);
      return new Promise(resolve => commandPromises.push(resolve));
    },
    cancel: async () => {
      cancellations++;
      commandPromises.shift()?.(false);
    },
    invalidateSpeech: () => { invalidations++; },
    error: error => assert.fail(error),
    changed: () => {},
  }, () => clock);
  for (const id of ['one', 'two', 'three']) control.join(id, id);
  return {
    control, calls, present,
    disable: () => { enabled = false; },
    advance: ms => { clock += ms; control.tick(); },
    done: async () => { commandPromises.shift()?.(true); await setImmediate(); },
    cancelled: () => cancellations,
    invalidated: () => invalidations,
  };
}

test('anarchy serializes contradictory input, rate limits and checks eligibility at dispatch', async () => {
  const { control, calls, present, done } = setup();
  assert.equal(control.offer('one', key('UP')), true);
  assert.equal(control.offer('one', key('LEFT')), false);
  assert.equal(control.offer('two', key('DOWN')), true);
  assert.equal(control.offer('four', key('DOWN')), false);
  assert.deepEqual(calls.map(item => item.buttons[0]), ['UP']);
  present.delete('two');
  await done();
  assert.deepEqual(calls.map(item => item.buttons[0]), ['UP']);
  assert.deepEqual(control.last, [{ button: 'UP', actor: 'one', votes: undefined }]);
});

test('democracy gives each player one vote, executes a majority and resolves ties by arrival', async () => {
  const { control, calls, advance, done } = setup();
  control.setMode('democracy');
  assert.equal(control.offer('one', key('L')), true);
  advance(700);
  assert.equal(control.offer('one', key('R')), false);
  control.offer('two', key('R'));
  control.offer('three', key('R'));
  assert.equal(calls.length, 0);
  advance(1500);
  assert.equal(calls[0].buttons[0], 'R');
  await done();
  assert.equal(control.last[0].votes, 2);
  control.offer('one', key('START'));
  control.offer('two', key('SELECT'));
  advance(2200);
  assert.equal(calls[1].buttons[0], 'START');
  await done();
});

test('single controller and round robin respect opt-in and release on turn changes', async () => {
  const { control, advance, cancelled, invalidated, calls, done } = setup();
  control.setMode('single');
  assert.throws(() => control.setController('four'), /opt in/);
  control.setController('two');
  assert.equal(control.offer('one', key('A')), false);
  assert.equal(control.offer('two', key('B')), true);
  await done();
  control.setMode('turn');
  assert.equal(control.snapshot().controller, 'one');
  assert.equal(control.offer('one', key('LEFT')), true);
  advance(5000);
  assert.equal(control.snapshot().controller, 'two');
  assert.equal(cancelled(), 1);
  assert.equal(invalidated(), 2);
  await setImmediate();
  control.leave('two');
  assert.equal(control.snapshot().controller, 'three');
  advance(5000);
  assert.equal(control.snapshot().controller, 'one');
  assert.deepEqual(calls.map(item => item.buttons[0]), ['B', 'LEFT']);
});

test('stop clears remaining commands, releases active input and ignores input while paused', async () => {
  const { control, calls, cancelled, invalidated, disable } = setup();
  control.offer('one', key('LEFT'));
  control.offer('two', key('RIGHT'));
  assert.equal(control.offer('one', { kind: 'cancel' }), true);
  await setImmediate();
  assert.equal(calls.length, 1);
  assert.equal(cancelled(), 1);
  assert.equal(invalidated(), 1);
  disable();
  assert.equal(control.offer('three', key('A')), false);
});
