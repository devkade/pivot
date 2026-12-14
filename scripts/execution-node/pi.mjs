import { spawn } from 'node:child_process';
import { realpathSync } from 'node:fs';
import { resolve } from 'node:path';
import { createInterface } from 'node:readline';
import { once } from 'node:events';

const cli = realpathSync(resolve(import.meta.dirname, '../../packages/host/node_modules/@earendil-works/pi-coding-agent/dist/cli.js'));
const provider = resolve(import.meta.dirname, 'provider.mjs');

// macOS only. Deny by default, load reviewed dependencies read-only and grant writes only inside the disposable tree.
export function launch(tree) {
  const cwd = realpathSync(tree);
  const paths = [cwd, process.execPath, provider, resolve(import.meta.dirname, '../../node_modules/.pnpm'), '/System', '/usr/lib', '/usr/share', '/dev', '/private/etc'];
  const profile = `(version 1)(deny default)(import "dyld-support.sb")(allow process-exec (literal ${JSON.stringify(process.execPath)}))
    (allow sysctl-read mach-lookup file-read-metadata)
    (allow file-read* ${paths.map(p => `(subpath ${JSON.stringify(p)})`).join(' ')})
    (allow file-write* (subpath ${JSON.stringify(cwd)}) (literal "/dev/null"))`;
  const child = spawn('/usr/bin/sandbox-exec', ['-p', profile, process.execPath, cli, '--offline', '--mode', 'rpc',
    '--no-extensions', '--no-skills', '--no-context-files', '--no-mcp', '--no-themes', '--no-prompt-templates',
    '--no-session', '-e', provider, '--model', 'faux/lab', '--tools', 'write'], {
    cwd, env: { HOME: cwd, TMPDIR: cwd, PI_CODING_AGENT_DIR: resolve(cwd, '.agent'), PATH: '/usr/bin:/bin' },
    stdio: ['pipe', 'pipe', 'pipe'],
  });
  const lines = createInterface({ input: child.stdout });
  const exit = once(child, 'close');
  let pending;
  child.stderr.resume();
  child.stdin.on('error', () => child.kill('SIGKILL'));
  lines.on('line', line => {
    let event;
    try { event = JSON.parse(line); } catch { child.kill('SIGKILL'); return; }
    if (pending && event.assistantMessageEvent?.type === 'text_end') pending.text = event.assistantMessageEvent.content;
    if (event.type === 'response' && !event.success) pending?.reject(new Error('RPC rejected'));
    if (event.type === 'tool_execution_end') pending?.results.push({ ok: !event.isError, text: event.result.content[0].text });
    if (event.type === 'agent_settled') {
      pending?.resolve({ tools: pending.results, text: pending.text });
      pending = undefined;
    }
  });
  exit.then(([code, signal]) => pending?.reject(new Error(`RPC closed ${code} ${signal}`)));
  return {
    pid: child.pid,
    prompt(message) {
      if (pending) throw new Error('busy');
      return new Promise((resolve, reject) => {
        pending = { resolve, reject, results: [] };
        child.stdin.write(`${JSON.stringify({ id: 'input', type: 'prompt', message })}\n`);
      });
    },
    async stop() { child.kill('SIGKILL'); await exit; },
  };
}
