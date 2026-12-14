// A separate timer can stop Pi even when the network process is stalled or killed mid-call.
import { launch } from './pi.mjs';
const pi = launch('tree');
let expiry;
let stopping = false;
async function stop() {
  if (stopping) return;
  stopping = true;
  await pi.stop();
  process.exit(0);
}
process.once('disconnect', stop);
process.on('message', async message => {
  if (stopping) return;
  if (message.until) {
    clearTimeout(expiry);
    const remaining = message.until - Date.now();
    if (remaining <= 0) return stop();
    expiry = setTimeout(stop, remaining);
    return;
  }
  const result = await pi.prompt(message.text).catch(() => null);
  if (process.connected && !stopping) process.send({ result });
});
process.send({ pid: pi.pid });
