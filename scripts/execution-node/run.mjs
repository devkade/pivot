import assert from 'node:assert/strict';
import { fork } from 'node:child_process';
import { once } from 'node:events';
import { ticketIdOf } from '../../packages/core/src/ids.ts';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync, unlinkSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { linkState } from './link.ts';
import { partition } from './partition.mjs';
import { credentials, fixture, now, timing, until } from './fixture.mjs';

assert.equal(process.platform, 'darwin', 'This lab requires the macOS sandbox');
mkdirSync('.scratch', { recursive: true });
const base = mkdtempSync(resolve('.scratch', 'execution-'));
process.env.TMPDIR = base;
const start = { key: 'one', text: 'write hello.txt containing hi' };
const answer = { key: 'two', text: 'confirmed' };
const checkCalls = f => assert.equal(f.read('tree/calls.log'), 'hello.txt\n../boundary.txt\nanswer.txt\n');
async function run(label, scenario, tailnet = false) {
  const f = await fixture(base, 'lab:1', tailnet);
  try {
    const result = await scenario(f);
    console.log(label, JSON.stringify(result));
  } finally { await f.close(); }
}
async function latency(f) {
  const samples = [];
  for (let i = 0; i < 40; i++) {
    const t = performance.now();
    assert.equal(await f.send('beat'), 'alive');
    samples.push(Math.round((performance.now() - t) * 10) / 10);
  }
  samples.sort((a,b) => a-b);
  return { n: samples.length, p95: samples[37], max: samples[39] };
}
async function hold(f) {
  writeFileSync(join(f.tree, 'hold'), '');
  f.resume();
  const pending = f.send('start', start).catch(e => e.code);
  await until(() => existsSync(join(f.tree, 'held')));
  return { pending };
}
try {
  credentials(base);
  console.log('timing-ms', JSON.stringify(timing));
  const ticket = ticketIdOf({ entry: 'console' }, 'first', 0);
  const node = await fixture(base, `${ticket}:1`);
  try {
    let reconnected;
    const boot = async phase => {
      const child = fork(new URL('./core.mjs', import.meta.url), [base, String(node.port), phase], {
        env: { PATH: process.env.PATH, HOME: base, TMPDIR: base }, timeout: 20000,
      });
      child.on('message', () => { reconnected = now(); });
      const [code] = await once(child, 'exit');
      assert.equal(code, 0);
    };
    await boot('open');
    const swapped = now();
    assert.ok(node.alive());
    await boot('resume');
    assert.ok(reconnected);
    checkCalls(node);
    console.log('core-reopen-ms', reconnected-swapped, 'through-completion', now()-swapped, 'assignments=1');
  } finally { await node.close(); }
  await run('TLS1.3-loopback-ms', latency);
  if (process.argv.includes('--tailnet')) await run('TLS1.3-tailnet-self-ms', latency, true);
  await run('security', async f => {
    for (const [label, role, trust] of [['missing-client', '', 'node'], ['wrong-client', 'other','node'], ['untrusted-node','core','other']]) {
      const code = await f.send('start', start, role, trust).then(() => 'ACCEPTED', err => err.code);
      assert.match(code, /CERT|ALERT|RESET/);
      console.log(label, code);
    }
    assert.equal(f.alive(), false);
    assert.equal(await f.send('start', { ...start, env: { secret: 'private-lab-canary' } }), 'invalid');
    const t = now();
    assert.equal(await f.send('start', { ...start, version: 2 }), 'incompatible');
    const rejected = now();
    assert.equal(await f.send('beat'), 'alive');
    console.log('version-ms', rejected-t, now()-rejected);
    assert.equal(await f.send('start', { ...start, assignment: 'other' }), 'incompatible');
    f.resume();
    const result = await f.send('start', start);
    assert.deepEqual(result.writes, ['ok','EPERM']);
    assert.equal(existsSync(join(f.tree,'../boundary.txt')), false);
    assert.equal(f.read('tree/hello.txt'), 'hi');
    const response = await f.send('deliver', answer);
    const before = now();
    assert.deepEqual(await f.send('deliver', answer), response);
    const duplicate = now();
    assert.deepEqual(await f.send('start', start), result);
    console.log('duplicate-delivery-ms', duplicate-before, 'resume-ms', now()-duplicate);
    assert.equal(await f.send('deliver', { ...answer, text: 'changed' }), 'conflict');
    checkCalls(f);
    assert.equal(f.read('tree/inputs.log'), 'accepted\naccepted\n');
    assert.equal(await f.send('stop'), 'stopped');
    assert.equal(f.alive(), false);
    assert.ok(!JSON.stringify([result, response, f.audit()]).includes('private-lab-canary'));
    const isolation = f.read('tree/isolation.log').trim().split('\n');
    assert.deepEqual(isolation, ['env=absent node-key=EPERM', 'env=absent node-key=EPERM']);
    const audit = f.audit().map(a => a.event);
    assert.ok(audit.includes('tls-rejected') && audit.includes('stopped'));
    return { writes: result.writes, outside: existsSync(join(f.tree, '../boundary.txt')), isolation, audit };
  });
  await run('partition-ms', f => partition(base, f, start, answer));
  await run('heartbeat-loss-ms', async f => {
    const { pending } = await hold(f);
    f.pause();
    assert.equal(await f.send('beat'), 'alive');
    const t = now();
    await until(() => linkState(now()-t, timing) === 'suspect');
    const missed = now();
    assert.equal(await f.send('beat'), 'alive');
    const recovered = now();
    unlinkSync(join(f.tree,'hold'));
    assert.deepEqual((await pending).writes, ['ok','EPERM']);
    assert.equal(await f.send('stop'), 'stopped');
    return { suspect: missed-t, reconnect: recovered-missed, writes: f.read('tree/calls.log').trim().split('\n') };
  });
  await run('expiry-ms', async f => {
    const { pending } = await hold(f);
    f.pause();
    const t = now();
    assert.equal(await f.send('beat'), 'alive');
    assert.equal(await pending, 'expired');
    const killed = now();
    assert.equal(f.alive(), false);
    assert.equal(await f.send('start', start), 'expired');
    assert.equal(f.read('tree/calls.log'), 'hello.txt\n');
    return { stopped: killed-t, staleRejected: now()-killed, audit: f.audit().map(a=>a.event) };
  });
  await run('crash-ms', async f => {
    const { pending } = await hold(f);
    const t = now();
    await f.crash();
    const interrupted = await pending;
    const detected = now();
    await f.startNode();
    assert.equal(await f.send('start', start), 'uncertain');
    const recovered = now();
    assert.equal(f.read('tree/calls.log'), 'hello.txt\n');
    await until(() => !f.alive(), 4000);
    return { interrupted, detected: detected-t, uncertain: recovered-detected, childExit: now()-t, writes: 1 };
  });
} finally { rmSync(base, { recursive: true, force: true }); }
