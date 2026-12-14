// Disposable, single-Assignment execution node. Only the lab controller can select a working directory.
import { createHash } from 'node:crypto';
import { appendFileSync, readFileSync, constants, closeSync, openSync, fstatSync, readSync } from 'node:fs';
import { createServer } from 'node:https';
import { DatabaseSync } from 'node:sqlite';
import { fork } from 'node:child_process';
import { once } from 'node:events';
import { commandError, timing } from './link.ts';
import { networkInterfaces } from 'node:os';

function launch() {
  const guardian = fork(new URL('./guardian.mjs', import.meta.url), [], { execArgv: [] });
  const exited = once(guardian, 'exit');
  let finish;
  guardian.on('message', m => {
    if (m.pid) process.send(m);
    else finish?.(m.result);
  });
  return {
    renew() { if (guardian.connected) guardian.send({ until: Date.now() + timing.lease }); },
    async prompt(text) {
      return Promise.race([exited.then(() => null), new Promise(resolve => {
        finish = resolve;
        guardian.send({ text });
      })]);
    },
    async stop() {
      if (guardian.connected) guardian.disconnect();
      await exited;
    },
  };
}

function artifact(file) {
  const fd = openSync(`tree/${file}`, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const meta = fstatSync(fd);
    if (!meta.isFile() || meta.nlink !== 1 || meta.size > 4096) throw new Error('invalid artifact');
    const bytes = Buffer.alloc(4097);
    const size = readSync(fd, bytes);
    if (size !== meta.size) throw new Error('changed artifact');
    return bytes.toString('utf8', 0, size);
  } finally { closeSync(fd); }
}

const [address, ticket] = process.argv.slice(2);
const localTailnet = /^100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\.\d+\.\d+$/.test(address) &&
  Object.values(networkInterfaces()).flat().some(n => n.address === address);
if (!process.send || (address !== '127.0.0.1' && !localTailnet)) throw new Error('local lab only');
const journal = new DatabaseSync('events.sqlite');
journal.exec(`PRAGMA synchronous=FULL;
  CREATE TABLE IF NOT EXISTS commands(id TEXT PRIMARY KEY, digest TEXT, result TEXT);
  CREATE TABLE IF NOT EXISTS fence(reason TEXT);`);
const find = journal.prepare('SELECT digest,result FROM commands WHERE id=?');
const audit = event => appendFileSync('audit.jsonl', `${JSON.stringify({ at: Date.now(), ticket, event })}\n`);
let runtime;
let deadline = 0;
let timer;
let fenced = journal.prepare('SELECT reason FROM fence').get()?.reason;
let closing;

function fence(reason) {
  if (fenced) return closing;
  fenced = reason;
  clearTimeout(timer);
  journal.prepare('INSERT INTO fence VALUES (?)').run(reason);
  closing = Promise.resolve(runtime?.stop()).then(() => audit(reason));
  return closing;
}

// A lost session may have written a file before it died. Never launch it again from the same journal.
if (find.get('start') && !fenced) await fence('uncertain');
function renew() {
  clearTimeout(timer);
  deadline = performance.now() + timing.lease;
  runtime.renew();
  timer = setTimeout(() => fence('expired'), timing.lease);
}

async function execute(input) {
  const invalid = commandError(input, ticket);
  if (invalid) return invalid;
  const { kind, key, text } = input;
  if (runtime && performance.now() >= deadline) await fence('expired');
  if (fenced) { await closing; return fenced; }
  if (kind === 'beat') { if (runtime) renew(); return 'alive'; }
  if (kind === 'stop') { await fence('stopped'); return 'stopped'; }
  const id = kind === 'start' ? 'start' : `delivery:${key}`;
  const digest = createHash('sha256').update(JSON.stringify([kind, key, text])).digest('hex');
  const existing = find.get(id);
  if (existing) {
    if (existing.digest !== digest) return 'conflict';
    return existing.result ? JSON.parse(existing.result) : 'pending';
  }
  if (kind === 'deliver' && (!find.get('start')?.result || !runtime)) return 'not-started';
  if (journal.prepare('SELECT 1 FROM commands WHERE result IS NULL').get()) return 'busy';
  journal.prepare('INSERT INTO commands VALUES (?,?,NULL)').run(id, digest);
  if (kind === 'start') {
    runtime = launch();
    renew();
  }
  audit(kind);
  const output = await runtime.prompt(text).catch(() => undefined);
  if (fenced) { await closing; return fenced; }
  if (!output || performance.now() >= deadline) {
    await fence(performance.now() >= deadline ? 'expired' : 'uncertain');
    return fenced;
  }
  // Return only the fixed artifact and bounded observations. Do not relay local paths or provider diagnostics.
  const file = kind === 'start' ? 'hello.txt' : 'answer.txt';
  let content;
  try { content = artifact(file); } catch { await fence('uncertain'); return fenced; }
  if (!output.text || !output.tools[0]?.ok) { await fence('uncertain'); return fenced; }
  if (output.tools.some(t => !t.ok && t.text.startsWith('EPERM'))) audit('write-denied');
  const result = { text: output.text, writes: output.tools.map(t => t.ok ? 'ok' : t.text.split(':')[0]),
    file, content, sha256: createHash('sha256').update(content).digest('hex') };
  journal.prepare('UPDATE commands SET result=? WHERE id=?').run(JSON.stringify(result), id);
  return result;
}

const server = createServer({ key: readFileSync('node.key'), cert: readFileSync('node.crt'), ca: readFileSync('core.crt'),
  minVersion: 'TLSv1.3', requestCert: true, rejectUnauthorized: true, requestTimeout: 5000 }, async (req, res) => {
  try {
    if (req.method !== 'POST' || req.url !== '/') throw new Error();
    let body = '';
    for await (const chunk of req) {
      if (Buffer.byteLength(body) + chunk.length > 8192) throw new Error();
      body += chunk;
    }
    const result = await execute(JSON.parse(body));
    if (typeof result === 'string' && ['incompatible','conflict','invalid'].includes(result)) audit(result);
    res.end(JSON.stringify(result));
  } catch {
    audit('rejected');
    res.writeHead(400).end();
  }
});
server.on('tlsClientError', () => audit('tls-rejected'));
process.on('disconnect', async () => { await fence('stopped'); server.close(); });
server.listen(0, address, () => process.send({ port: server.address().port }));
