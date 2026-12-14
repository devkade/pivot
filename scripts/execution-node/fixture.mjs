import { execFileSync, fork } from 'node:child_process';
import { once } from 'node:events';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { request } from 'node:https';
import { join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';

import { timing } from './link.ts';
export { timing };
export const now = () => Math.round(performance.now());
export async function until(condition, ms = 12000) {
  const end = now() + ms;
  while (now() < end) {
    const found = await condition();
    if (found) return found;
    await delay(10);
  }
  throw new Error('condition timed out');
}

export function credentials(dir) {
  for (const name of ['node', 'core', 'other']) {
    execFileSync('openssl', ['req', '-x509', '-newkey', 'ec', '-pkeyopt', 'ec_paramgen_curve:P-256', '-nodes', '-days', '1',
      '-subj', `/CN=${name}`, '-addext', `subjectAltName=DNS:${name}`, '-keyout', `${name}.key`, '-out', `${name}.crt`], { cwd: dir, stdio: 'ignore' });
  }
}

export async function fixture(base, ticket, tailnet = false) {
  const dir = mkdtempSync(join(base, 'node-'));
  const tree = join(dir, 'tree');
  const read = file => readFileSync(join(dir, file), 'utf8');
  const audit = () => existsSync(join(dir, 'audit.jsonl')) ? read('audit.jsonl').trim().split('\n').map(JSON.parse) : [];
  const git = (...args) => execFileSync('git', args, { cwd: dir, stdio: 'ignore', env: { PATH: process.env.PATH, HOME: dir, GIT_CONFIG_NOSYSTEM: '1' } });
  git('init', 'repo');
  git('-C', 'repo', '-c', 'user.name=Test', '-c', 'user.email=test@example.org', 'commit', '--allow-empty', '-m', 'base');
  git('-C', 'repo', 'worktree', 'add', '--detach', tree, 'HEAD');
  for (const id of ['node.key','node.crt','core.crt']) writeFileSync(join(dir, id), readFileSync(join(base, id)), { mode: 0o600 });
  const host = tailnet ? execFileSync('tailscale', ['ip', '-4'], { encoding: 'utf8' }).trim() : '127.0.0.1';
  if (tailnet && !/^100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\.\d+\.\d+$/.test(host)) throw new Error('expected a private tailnet IP');
  let worker, port, pid, exited, heartbeat;
  const startNode = async () => {
    worker = fork(resolve(import.meta.dirname, 'node.mjs'), [host, ticket], {
      cwd: dir, env: { PATH: process.env.PATH, LAB_SECRET: 'private-lab-canary' }, execArgv: [],
    });
    const deadline = setTimeout(() => worker.kill('SIGKILL'), 90000);
    worker.once('exit', () => clearTimeout(deadline));
    exited = once(worker, 'exit');
    worker.on('message', m => { if (m.pid) pid = m.pid; });
    const [message] = await Promise.race([once(worker, 'message'), exited]);
    if (!message?.port) throw new Error('node not ready');
    port = message.port;
  };
  await startNode();
  const send = (...args) => connect(base, host, port, ticket)(...args);
  const pause = () => clearInterval(heartbeat);
  const resume = () => {
    pause();
    heartbeat = setInterval(() => send('beat').catch(() => {}), timing.beat);
  };
  const crash = async () => {
    pause();
    worker.kill('SIGKILL');
    await exited;
  };
  return { send, pause, resume, crash, startNode, tree, read, audit, port,
    alive() { try { if (!pid) return false; process.kill(pid, 0); return true; } catch { return false; } },
    async close() {
      pause();
      if (worker.connected) worker.disconnect();
      await exited;
      await until(() => !this.alive());
      rmSync(dir, { recursive: true, force: true });
    },
  };
}

export function connect(base, host, port, ticket = 'lab:1') {
  const agent = (role, ext) => readFileSync(join(base, `${role}.${ext}`));
  return (kind, data = {}, role = 'core', trust = 'node') => new Promise((accept, reject) => {
    const req = request({ host, port, method: 'POST', servername: 'node', minVersion: 'TLSv1.3', agent: false,
      ca: agent(trust, 'crt'), ...(role && { key: agent(role, 'key'), cert: agent(role, 'crt') }), signal: AbortSignal.timeout(10000) }, res => {
      let body = '';
      res.setEncoding('utf8').on('data', chunk => { body += chunk; });
      res.on('end', () => {
        try { accept(JSON.parse(body)); } catch { reject(new Error('bad response')); }
      });
      res.on('error', reject);
    });
    req.on('error', reject);
    req.end(JSON.stringify({ version: 1, assignment: ticket, kind, ...data }));
  });
}
