import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { WebSocket } from 'ws';

export async function waitFor(check, description, timeout = 15000) {
  const deadline = performance.now() + timeout;
  while (performance.now() < deadline) {
    const value = await check();
    if (value) return value;
    await sleep(50);
  }
  throw new Error(`Timed out waiting for ${description}`);
}

export async function openBrowser(binary, profile, url, cleanup) {
  const child = spawn(binary, [
    '--headless', '--no-sandbox', '--disable-dev-shm-usage', '--disable-background-networking',
    '--remote-debugging-port=0', `--user-data-dir=${profile}`, 'about:blank',
  ], { stdio: 'ignore' });
  let error;
  child.on('error', reason => { error = reason; });
  child.on('exit', code => { error ??= new Error(`Browser exited (${code})`); });
  cleanup(() => child.kill());
  const port = await waitFor(async () => {
    if (error) throw error;
    try {
      return (await readFile(join(profile, 'DevToolsActivePort'), 'utf8')).split('\n')[0];
    } catch (reason) {
      if (reason.code !== 'ENOENT') throw reason;
      return null;
    }
  }, 'Chromium DevTools');
  const targets = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json();
  const page = new WebSocket(targets.find(target => target.type === 'page').webSocketDebuggerUrl);
  cleanup(() => page.terminate());
  await once(page, 'open');
  let counter = 0;
  const replies = new Map();
  page.on('message', bytes => {
    const result = JSON.parse(bytes);
    if (!result.id) return;
    replies.get(result.id)?.(result);
    replies.delete(result.id);
  });
  const command = (method, params) => new Promise((resolve, reject) => {
    const id = ++counter;
    replies.set(id, result => result.error ? reject(new Error(result.error.message)) : resolve(result.result));
    page.send(JSON.stringify({ id, method, params }));
  });
  await command('Page.navigate', { url });
  return async (expression, options = {}) => {
    const result = await command('Runtime.evaluate', { expression, returnByValue: true, ...options });
    if (result.exceptionDetails) throw new Error(result.exceptionDetails.exception.description);
    return result.result.value;
  };
}
