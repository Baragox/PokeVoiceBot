import assert from 'node:assert/strict';
import test from 'node:test';
import { DiscordBridge } from '../src/discord.js';

test('Discord starts in the selected allowed channel and gates participants by the active channel', async t => {
  const guildId = '123456789012345678';
  const first = '123456789012345671';
  const second = '123456789012345672';
  const other = '123456789012345673';
  const admin = '123456789012345674';
  const player = '123456789012345675';
  const bridge = new DiscordBridge({
    guildId,
    voiceChannelIds: new Set([first, second]),
    playerUsers: new Set([player]),
    playerRoles: new Set(),
    adminUsers: new Set([admin]),
  });
  t.after(() => bridge.client.destroy());
  const voiceStates = new Map([
    [admin, { channelId: second }],
    [player, { channelId: first }],
  ]);
  bridge.client.guilds.cache.set(guildId, { voiceStates: { cache: voiceStates } });
  const calls = [];
  bridge.session = {
    voiceChannelId: null,
    start(channelId) {
      calls.push(['start', channelId]);
      this.voiceChannelId = channelId;
      return { restored: 'fresh' };
    },
    resume(channelId) { calls.push(['resume', channelId]); },
    playing: () => true,
  };
  const invoke = (action, id) => bridge.interact({
    guildId,
    user: { id },
    options: { getSubcommand: () => action },
    reply: ({ content }) => content,
    deferReply: async () => {},
    editReply: content => content,
  });

  assert.match(await invoke('start', admin), /Adventure started/);
  assert.deepEqual(calls, [['start', second]]);
  assert.equal(bridge.canPlay(player), false);
  assert.match(await invoke('join', player), new RegExp(second));
  assert.match(await invoke('watch', player), new RegExp(second));

  voiceStates.set(player, { channelId: second });
  assert.equal(bridge.canPlay(player), true);
  assert.match(await invoke('resume', admin), /Adventure resumed/);
  assert.deepEqual(calls, [['start', second], ['resume', second]]);

  voiceStates.set(admin, { channelId: other });
  const reply = await invoke('resume', admin);
  assert.match(reply, new RegExp(first));
  assert.match(reply, new RegExp(second));
  assert.equal(calls.length, 2);
});
