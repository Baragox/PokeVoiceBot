const video = document.querySelector('#game');
const screen = document.querySelector('#screen');
const mount = document.querySelector('#mount');
const status = document.querySelector('#status');
const overlay = document.querySelector('#overlay');
const command = document.querySelector('#command');
const floatButton = document.querySelector('#float');
const sound = document.querySelector('#sound');

// Start playback only after the live buffer has filled.
video.autoplay = false;

const ticketInUrl = new URLSearchParams(location.hash.slice(1)).get('ticket');
if (ticketInUrl) {
  sessionStorage.setItem('watchTicket', ticketInUrl);
  history.replaceState(null, '', '/');
}
const ticket = sessionStorage.getItem('watchTicket');
let socket;
let media;
let objectUrl;
let source;
let pending = [];
let reconnect = 750;
let phase = 'idle';
let waitingForBuffer = true;
const LOW_BUFFER_SECONDS = 0.10;
const LIVE_BUFFER_SECONDS = 0.35;
const SEEK_BEHIND_SECONDS = 1.25;

function message(text) {
  status.textContent = text;
  overlay.textContent = text;
  overlay.hidden = !text;
}

function clearMedia() {
  pending = [];
  waitingForBuffer = true;
  source = null;
  media = null;
  if (objectUrl) URL.revokeObjectURL(objectUrl);
  objectUrl = null;
  video.removeAttribute('src');
  video.load();
  floatButton.disabled = true;
  sound.disabled = true;
}

function useStream(mime) {
  clearMedia();
  if (!window.MediaSource?.isTypeSupported(mime)) {
    message('This browser cannot play this H.264 stream. Open the link in Chrome or Edge.');
    return;
  }
  const mediaSource = new MediaSource();
  media = mediaSource;
  objectUrl = URL.createObjectURL(mediaSource);
  mediaSource.addEventListener('sourceopen', () => {
    if (media !== mediaSource) return;
    const buffer = mediaSource.addSourceBuffer(mime);
    source = buffer;
    buffer.addEventListener('error', () => socket?.close(4000, 'Playback reset'));
    buffer.addEventListener('updateend', () => {
      if (source !== buffer) return;
      syncPlayback();
      append();
    });
    append();
  }, { once: true });
  video.src = objectUrl;
}

function syncPlayback() {
  const ranges = video.buffered;
  if (!ranges.length) return;
  const start = ranges.start(ranges.length - 1);
  const end = ranges.end(ranges.length - 1);
  const position = video.currentTime;
  const behind = end - position;
  const tooFarBehind = behind > SEEK_BEHIND_SECONDS;

  if (waitingForBuffer || tooFarBehind) {
    if (end - start < LIVE_BUFFER_SECONDS) return;
    if (position < start || position > end || tooFarBehind) {
      video.currentTime = Math.max(start, end - LIVE_BUFFER_SECONDS);
    } else if (behind < LIVE_BUFFER_SECONDS) {
      return;
    }
    waitingForBuffer = false;
  }
  if (video.paused) video.play().catch(() => {});
}

function append() {
  if (!source || source.updating) return;
  try {
    if (source.buffered.length && video.currentTime - source.buffered.start(0) > 16) {
      source.remove(0, video.currentTime - 4);
    } else if (pending.length) {
      source.appendBuffer(pending.shift());
    }
  } catch {
    socket?.close(4000, 'Playback reset');
  }
}

function renderState(state) {
  phase = state.phase;
  if (phase === 'running') {
    status.textContent = state.rom ? `${state.rom} · ${state.mode}` : 'Live';
    overlay.hidden = video.readyState >= 2;
    if (!overlay.hidden) overlay.textContent = 'Loading live gameplay…';
  } else {
    const labels = {
      idle: 'Waiting for /pokemon start',
      starting: 'Starting the game…',
      paused: state.voice === 'reconnecting' ? 'Paused while Discord reconnects' : 'Game paused',
      stopped: 'Game stopped. Waiting for /pokemon resume',
      error: 'Game stopped. An administrator can check /pokemon status',
    };
    message(labels[phase] ?? 'Waiting for the game');
  }
  const last = state.active ?? state.last?.[0];
  command.textContent = last ? [last.actor, last.button].filter(Boolean).join(' · ') : '';
}

function connect() {
  const url = new URL('/live', location.href);
  url.protocol = location.protocol === 'https:' ? 'wss:' : 'ws:';
  const connection = new WebSocket(url);
  socket = connection;
  connection.binaryType = 'arraybuffer';
  connection.addEventListener('open', () => connection.send(ticket));
  connection.addEventListener('message', event => {
    reconnect = 750;
    if (typeof event.data === 'string') {
      const info = JSON.parse(event.data);
      if (info.type === 'stream') useStream(info.mime);
      else if (info.type === 'reset') clearMedia();
      else if (info.type === 'status') renderState(info);
      return;
    }
    if (!media) return;
    if (pending.length >= 16) {
      connection.close(4000, 'Live buffer reset');
      return;
    }
    pending.push(event.data);
    append();
  });
  connection.addEventListener('close', event => {
    clearMedia();
    if (event.code === 1008) {
      message('This watch link expired. Get a new one with /pokemon watch.');
      return;
    }
    message(event.code === 1013 ? 'Viewer is full. Reconnecting…' : 'Reconnecting to the game…');
    setTimeout(connect, reconnect);
    reconnect = Math.min(reconnect * 2, 8000);
  });
}

video.addEventListener('loadeddata', () => {
  if (phase === 'running') overlay.hidden = true;
  floatButton.disabled = !('documentPictureInPicture' in window || document.pictureInPictureEnabled);
  sound.disabled = false;
});
video.addEventListener('waiting', () => {
  if (!source || video.paused || video.seeking) return;
  const ranges = video.buffered;
  const last = ranges.length - 1;
  if (last >= 0 && video.currentTime >= ranges.start(last) &&
      ranges.end(last) - video.currentTime >= LOW_BUFFER_SECONDS) return;

  waitingForBuffer = true;
  video.pause();
});
video.addEventListener('error', () => {
  if (media) socket?.close(4000, 'Video decoder reset');
});
sound.addEventListener('click', () => {
  video.muted = !video.muted;
  sound.textContent = video.muted ? 'Unmute game' : 'Mute game';
  if (!video.muted) syncPlayback();
});
floatButton.addEventListener('click', async () => {
  try {
    if (window.documentPictureInPicture) {
      const floating = await documentPictureInPicture.requestWindow({ width: 360, height: 240 });
      const stylesheet = floating.document.createElement('link');
      stylesheet.rel = 'stylesheet';
      stylesheet.href = new URL('/viewer.css', location.href).href;
      floating.document.head.append(stylesheet);
      floating.document.title = 'Voice Plays GBA';
      floating.document.body.classList.add('floating');
      floating.document.body.append(screen);
      floating.addEventListener('pagehide', () => mount.append(screen), { once: true });
    } else if (document.pictureInPictureEnabled) {
      await video.requestPictureInPicture();
    }
  } catch {
    status.textContent = 'The browser could not open picture-in-picture.';
  }
});

if (ticket) connect();
else message('Use /pokemon watch in Discord to get a private viewer link.');
