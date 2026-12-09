import { resolve } from 'node:path';

const ids = (value = '') => new Set(value.split(/[ ,]+/).filter(Boolean).map(id => {
  if (!/^\d{17,22}$/.test(id)) throw new Error('Discord IDs must be numeric snowflakes');
  return id;
}));

function required(env, key) {
  if (!env[key]?.trim()) throw new Error(`Set ${key} in .env`);
  return env[key].trim();
}

function integer(env, key, fallback, min, max) {
  const value = Number(env[key] ?? fallback);
  if (!Number.isInteger(value) || value < min || value > max) {
    throw new Error(`${key} must be an integer between ${min} and ${max}`);
  }
  return value;
}

export function loadConfig(env, preview) {
  const port = integer(env, 'WATCH_PORT', 8787, 1, 65535);
  const watchUrl = new URL(env.WATCH_PUBLIC_URL || `http://127.0.0.1:${port}`);
  const local = ['127.0.0.1', 'localhost', '[::1]'].includes(watchUrl.hostname);
  if ((watchUrl.protocol !== 'https:' && !(local && watchUrl.protocol === 'http:')) ||
      watchUrl.pathname !== '/' || watchUrl.search || watchUrl.hash || watchUrl.username || watchUrl.password) {
    throw new Error('WATCH_PUBLIC_URL must be an HTTPS origin or an HTTP loopback origin');
  }
  const config = {
    python: env.PYTHON_BIN || (process.platform === 'win32' ? 'python.exe' : 'python3'),
    core: resolve(required(env, 'CORE_PATH')),
    rom: resolve(required(env, 'ROM_PATH')),
    data: resolve(env.DATA_DIR || 'data'),
    importSav: env.IMPORT_SAV ? resolve(env.IMPORT_SAV) : null,
    model: preview ? null : resolve(required(env, 'VOSK_MODEL')),
    interval: integer(env, 'SAVE_INTERVAL_SECONDS', 30, 5, 3600),
    keep: integer(env, 'BACKUPS_TO_KEEP', 30, 2, 1000),
    saveStates: env.SAVE_STATES !== '0',
    audio: env.GAME_AUDIO !== '0',
    showPlayer: env.SHOW_PLAYER !== '0',
    voteMs: integer(env, 'VOTE_MS', 2200, 1000, 5000),
    turnSeconds: integer(env, 'TURN_SECONDS', 25, 5, 300),
    minWordConfidence: integer(env, 'MIN_WORD_CONFIDENCE_PERCENT', 50, 0, 100) / 100,
    maxViewers: integer(env, 'MAX_VIEWERS', 12, 1, 50),
    host: env.WATCH_BIND || '127.0.0.1',
    port,
    watchUrl: watchUrl.origin,
    preview,
  };
  if (!preview) {
    Object.assign(config, {
      token: required(env, 'DISCORD_TOKEN'),
      guildId: [...ids(required(env, 'DISCORD_GUILD_ID'))][0],
      voiceChannelIds: ids(required(env, 'DISCORD_VOICE_CHANNEL_ID')),
      playerUsers: ids(env.PLAYER_USER_IDS),
      playerRoles: ids(env.PLAYER_ROLE_IDS),
      adminUsers: ids(env.ADMIN_USER_IDS),
    });
    if (!config.voiceChannelIds.size) {
      throw new Error('Set at least one voice channel ID in DISCORD_VOICE_CHANNEL_ID');
    }
    if (!config.playerUsers.size && !config.playerRoles.size) {
      throw new Error('Set PLAYER_USER_IDS or PLAYER_ROLE_IDS for authorized speakers');
    }
  }
  return config;
}
