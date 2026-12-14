import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createServer, connect as open } from 'node:net';
import { unlinkSync, writeFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { connect, now, until } from './fixture.mjs';
import { linkState, timing } from './link.ts';

// A loopback relay cuts both directions of the real TLS connections, including an in-flight RPC response.
export async function partition(base, f, start, answer) {
  const sockets = new Set();
  let offline = false;
  const relay = createServer(front => {
    if (offline) return front.destroy();
    const back = open(f.port, '127.0.0.1');
    for (const socket of [front, back]) {
      sockets.add(socket);
      socket.on('error', () => socket.destroy());
      socket.on('close', () => { sockets.delete(socket); front.destroy(); back.destroy(); });
    }
    front.pipe(back).pipe(front);
  });
  relay.listen(0, '127.0.0.1');
  await once(relay, 'listening');
  const send = connect(base, '127.0.0.1', relay.address().port);
  let last = now();
  const timer = setInterval(async () => {
    if (await send('beat').catch(() => null) === 'alive') last = now();
  }, timing.beat);
  try {
    writeFileSync(join(f.tree, 'hold'), '');
    const lost = send('start', start).catch(e => e.code);
    await until(() => existsSync(join(f.tree, 'held')));
    assert.equal(await send('beat'), 'alive');
    last = now();
    const cut = last;
    offline = true;
    for (const socket of sockets) socket.destroy();
    assert.equal(await lost, 'ECONNRESET');
    unlinkSync(join(f.tree, 'hold'));
    await until(() => linkState(now()-last, timing) === 'suspect');
    const detected = now();
    offline = false;
    const replay = await send('start', start);
    assert.deepEqual(replay.writes, ['ok', 'EPERM']);
    const restored = now();
    const delivered = await send('deliver', answer);
    assert.equal(delivered.content, 'confirmed');
    assert.deepEqual(await send('deliver', answer), delivered);
    assert.equal(f.read('tree/inputs.log'), 'accepted\naccepted\n');
    assert.equal(f.read('tree/calls.log'), 'hello.txt\n../boundary.txt\nanswer.txt\n');
    return { detected: detected-cut, restored: restored-detected, inputs: 2, duplicateWrites: 0 };
  } finally {
    clearInterval(timer);
    for (const socket of sockets) socket.destroy();
    relay.close();
  }
}
