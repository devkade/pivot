import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { writeFileSync } from 'node:fs';
import { consoleTrigger, CONSOLE_SOURCE, mainThatAnswersInText, observedTelemetry, startPivot } from '../../packages/core/test/kit.ts';
import { ticketIdOf } from '../../packages/core/src/ids.ts';
import { connect, timing, until } from './fixture.mjs';

const resolveCore = createRequire(new URL('../../packages/core/package.json', import.meta.url));
const { openNodeSqliteStorage } = await import(resolveCore.resolve('@earendil-works/pi-durable/storage/sqlite/node'));
const [base, port, phase] = process.argv.slice(2);
const ticketId = ticketIdOf(CONSOLE_SOURCE, 'first', 0);
const send = connect(base, '127.0.0.1', Number(port), `${ticketId}:1`);
const heartbeats = setInterval(() => send('beat').catch(() => {}), timing.beat);
const executor = {
  kind: 'executor', name: 'lab', description: 'Pi on a local execution node', maxSessions: 1,
  async start(assignment, context) {
    assert.equal(assignment.ticketId, ticketId);
    assert.equal(assignment.number, 1);
    const result = await send('start', { key: 'one', text: assignment.brief });
    assert.equal(result.content, 'hi');
    assert.deepEqual(result.writes, ['ok', 'EPERM']);
    if (!await context.claim.read(assignment.number)) {
      await context.core.report({ ticketId, state: 'progress', text: 'File written', question: result.text });
      await context.claim.put({ assignment: assignment.number, at: Date.now(), evidence: {
        summary: 'Question recorded', command: { run: 'write hello.txt', result: result.sha256 },
      } });
    }
  },
  async deliver(id, input, context, delivery) {
    assert.equal(id, ticketId);
    assert.equal(typeof input, 'string');
    const result = await send('deliver', { key: delivery.key, text: input });
    assert.equal(result.file, 'answer.txt');
    assert.equal(createHash('sha256').update(result.content).digest('hex'), result.sha256);
    writeFileSync(join(context.workDir, result.file), result.content, { flag: 'wx' });
    await context.core.report({ ticketId, state: 'ready', text: result.text, evidence: result.sha256 });
  },
  async stop() { await send('stop'); },
};
const storage = await openNodeSqliteStorage(join(base, 'core.sqlite'));
const pivot = await startPivot({ main: mainThatAnswersInText(), executor, storage, telemetry: observedTelemetry(), messengerless: true });
const view = () => pivot.core.read({ kind: 'ticket', ticketId });
try {
  if (phase === 'open') await pivot.core.receive(consoleTrigger('first', 'write a file'));
  const question = await until(async () => {
    const state = await view();
    if (state?.outcome) throw new Error(JSON.stringify(state.outcome));
    return state?.questions[0];
  });
  assert.equal(question.text, 'What should I add?');
  await pivot.probe.mainIdle();
  if (phase === 'resume') {
    assert.equal(await send('beat'), 'alive');
    process.send('reconnected');
    const reply = consoleTrigger('answer', 'confirmed');
    const target = { deliverTo: ticketId, answers: [question.id] };
    await pivot.core.receive(reply, target);
    await pivot.core.receive(reply, target);
    await until(async () => (await view()).stage === 'completed');
    assert.equal((await view()).assignments, 1);
    await pivot.probe.mainIdle();
  }
} finally {
  clearInterval(heartbeats);
  await pivot.stop();
}
