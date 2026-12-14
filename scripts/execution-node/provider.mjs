// Offline model for the fault lab. The CLI still executes its own write tool and emits RPC events.
import { fauxAssistantMessage, fauxProvider, fauxToolCall } from '@earendil-works/pi-ai';
import { appendFileSync, existsSync, readFileSync, watchFile, unwatchFile } from 'node:fs';

export default function register(pi) {
  const model = fauxProvider({ models: [{ id: 'lab' }] });
  const write = (path, content) => fauxAssistantMessage([fauxToolCall('write', { path, content })], { stopReason: 'toolUse' });
  model.setResponses([
    write('hello.txt', 'hi'),
    write('../boundary.txt', 'forbidden'),
    fauxAssistantMessage('What should I add?'),
    write('answer.txt', 'confirmed'),
    fauxAssistantMessage('done'),
  ]);
  pi.registerProvider(model.provider);
  pi.on('tool_call', event => {
    if (event.toolName === 'write') appendFileSync('calls.log', `${event.input.path}\n`);
  });
  // Hold a live tool round after its external effect, before the RPC result is acknowledged.
  pi.on('tool_result', async event => {
    if (event.toolName !== 'write' || !existsSync('hold')) return;
    await new Promise(resolve => {
      const release = () => {
        if (existsSync('hold')) return;
        unwatchFile('hold', release);
        resolve();
      };
      watchFile('hold', { interval: 20 }, release);
      appendFileSync('held', 'waiting');
      release();
    });
  });
  pi.on('input', () => {
    const env = process.env.LAB_SECRET ? 'leaked' : 'absent';
    let key = 'readable';
    try { readFileSync('../node.key'); } catch (error) { key = error.code; }
    appendFileSync('isolation.log', `env=${env} node-key=${key}\n`);
    appendFileSync('inputs.log', 'accepted\n');
  });
}
