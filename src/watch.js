import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { WebSocket, WebSocketServer } from 'ws';

const files = new Map([
  ['/', ['text/html; charset=utf-8', 'index.html']],
  ['/viewer.css', ['text/css; charset=utf-8', 'viewer.css']],
  ['/viewer.js', ['text/javascript; charset=utf-8', 'viewer.js']],
].map(([url, [type, name]]) => [url, [type, readFileSync(new URL(`../viewer/${name}`, import.meta.url))]]));

const TICKET_MS = 12 * 60 * 60 * 1000;
const BACKLOG_LIMIT = 512 * 1024;

function mimeType(init) {
  const config = init.indexOf('avcC');
  if (config < 0 || config + 8 > init.length) throw new Error('H.264 codec metadata is missing');
  const h264 = 'avc1.' + init.subarray(config + 5, config + 8).toString('hex');
  const aac = init.includes(Buffer.from('mp4a')) ? ', mp4a.40.2' : '';
  return `video/mp4; codecs="${h264}${aac}"`;
}

export class WatchServer {
  constructor(config) {
    this.config = config;
    this.secret = randomBytes(32);
    this.init = null;
    this.fragment = null;
    this.state = { phase: 'idle' };
    this.ws = new WebSocketServer({ noServer: true, maxPayload: 1024, perMessageDeflate: false });
    this.server = createServer((request, response) => this.page(request, response));
    this.server.on('upgrade', (request, socket, head) => {
      if (request.url !== '/live' || request.headers.origin !== config.watchUrl ||
          this.ws.clients.size >= config.maxViewers + 8) {
        socket.end('HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n');
        return;
      }
      this.ws.handleUpgrade(request, socket, head, ws => this.attach(ws));
    });
    this.heartbeat = setInterval(() => this.ping(), 20000);
    this.heartbeat.unref();
  }

  page(request, response) {
    const socketUrl = this.config.watchUrl.replace(/^http/, 'ws');
    response.setHeader('Cache-Control', 'no-store');
    response.setHeader('X-Content-Type-Options', 'nosniff');
    response.setHeader('Referrer-Policy', 'no-referrer');
    response.setHeader('Content-Security-Policy',
      `default-src 'none'; script-src 'self'; style-src 'self'; media-src 'self' blob:; connect-src ${socketUrl}; frame-ancestors 'none'; base-uri 'none'`);
    const file = files.get(request.url?.split('?')[0]);
    if (!file || !['GET', 'HEAD'].includes(request.method)) {
      response.writeHead(404).end();
      return;
    }
    response.writeHead(200, { 'Content-Type': file[0] }).end(request.method === 'HEAD' ? undefined : file[1]);
  }

  link() {
    const payload = `${Date.now() + TICKET_MS}.${randomBytes(12).toString('base64url')}`;
    const signature = this.sign(payload).toString('base64url');
    return `${this.config.watchUrl}/#ticket=${payload}.${signature}`;
  }

  sign(payload) {
    return createHmac('sha256', this.secret).update(payload).digest();
  }

  ticketExpiry(ticket) {
    const match = /^(\d{13})\.([A-Za-z0-9_-]{16})\.([A-Za-z0-9_-]{43})$/.exec(ticket);
    if (!match) return 0;
    const [, expires, nonce, signature] = match;
    const expected = this.sign(`${expires}.${nonce}`);
    const received = Buffer.from(signature, 'base64url');
    if (received.length !== expected.length || !timingSafeEqual(received, expected)) return 0;
    return Number(expires);
  }

  attach(ws) {
    ws.alive = true;
    ws.once('error', () => ws.terminate());
    ws.on('pong', () => { ws.alive = true; });
    const timeout = setTimeout(() => ws.close(1008, 'Watch link required'), 4500);
    ws.once('close', () => clearTimeout(timeout));
    ws.on('message', (body, binary) => {
      if (binary || ws.expiry) {
        ws.close(1008, 'Read-only viewer');
        return;
      }
      const expiry = this.ticketExpiry(body.toString());
      if (expiry <= Date.now()) {
        ws.close(1008, 'Get a new /pokemon watch link');
        return;
      }
      if ([...this.ws.clients].filter(client => client.expiry > Date.now()).length >= this.config.maxViewers) {
        ws.close(1013, 'Viewer is at capacity');
        return;
      }
      clearTimeout(timeout);
      ws.expiry = expiry;
      this.send(ws, JSON.stringify({ type: 'status', ...this.state }));
      if (this.init) {
        this.send(ws, this.init.mime);
        this.send(ws, this.init.bytes);
        if (this.fragment) this.send(ws, this.fragment);
      }
    });
  }

  send(ws, data) {
    if (ws.readyState !== WebSocket.OPEN || ws.expiry <= Date.now()) return;
    if (ws.bufferedAmount > BACKLOG_LIMIT) {
      ws.terminate();
      return;
    }
    ws.send(data, error => { if (error) ws.terminate(); });
  }

  broadcast(data) {
    for (const ws of this.ws.clients) {
      if (ws.expiry) this.send(ws, data);
    }
  }

  status(state) {
    this.state = state;
    this.broadcast(JSON.stringify({ type: 'status', ...state }));
  }

  startStream(bytes) {
    this.fragment = null;
    this.init = { bytes, mime: JSON.stringify({ type: 'stream', mime: mimeType(bytes) }) };
    this.broadcast(this.init.mime);
    this.broadcast(bytes);
  }

  publish(fragment) {
    this.fragment = fragment;
    this.broadcast(fragment);
  }

  resetStream() {
    this.init = this.fragment = null;
    this.broadcast(JSON.stringify({ type: 'reset' }));
  }

  ping() {
    for (const ws of this.ws.clients) {
      if (!ws.alive || (ws.expiry && ws.expiry <= Date.now())) ws.terminate();
      else {
        ws.alive = false;
        ws.ping();
      }
    }
  }

  listen() {
    return new Promise((resolve, reject) => {
      this.server.once('error', reject);
      this.server.listen(this.config.port, this.config.host, () => resolve(this.server.address()));
    });
  }

  close() {
    clearInterval(this.heartbeat);
    for (const client of this.ws.clients) client.terminate();
    this.ws.close();
    this.server.close();
  }
}
