import { createInterface } from 'node:readline';
import { loadConfig } from './config.js';
import { DiscordBridge, generateDependencyReport } from './discord.js';
import { Session } from './session.js';
import { WatchServer } from './watch.js';

if (process.argv.includes('--check-voice')) {
  console.log(generateDependencyReport());
  process.exit(0);
}

let watch;
let bridge;
let session;
let input;
let ending = false;

async function shutdown(exitCode = 0) {
  if (ending) return;
  ending = true;
  input?.close();
  process.stdin.pause();
  try {
    await session?.shutdown();
  } catch (error) {
    console.error('Shutdown checkpoint:', error.message);
    exitCode = 1;
  } finally {
    bridge?.close();
    watch?.close();
    process.exitCode = exitCode;
  }
}

for (const signal of ['SIGINT', 'SIGTERM']) process.once(signal, () => void shutdown());
try {
  const preview = process.argv.includes('--preview');
  const config = loadConfig(process.env, preview);
  watch = new WatchServer(config);
  await watch.listen();
  bridge = preview ? null : new DiscordBridge(config);
  session = new Session(config, watch, bridge);
  if (bridge) {
    await bridge.login(session);
    console.log(`Viewer listening on ${config.host}:${config.port}`);
  } else {
    const details = await session.start();
    session.join('preview', 'Host preview');
    console.log(`Local preview (${details.restored}): ${watch.link()}`);
    console.log('Enter “right” or :pause, :resume, :save, :status, :quit.');
    input = createInterface({ input: process.stdin });
    input.on('line', async line => {
      try {
        if (line === ':quit') await shutdown();
        else if (line === ':pause') await session.pause();
        else if (line === ':resume') await session.resume();
        else if (line === ':save') console.log(await session.save());
        else if (line === ':status') console.log(session.status());
        else if (!session.previewCommand(line)) console.log('Ignored or rate limited');
      } catch (error) {
        console.error(error.message);
      }
    });
  }
} catch (error) {
  console.error(error.message);
  await shutdown(1);
}
