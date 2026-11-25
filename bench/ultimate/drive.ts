// Runs one bundle's item through Ultimate (the U arm) inside the bundle's `main` service, the way a person would use it:
// Ultimate starts in the item's working directory, the item's message goes to @ultimate's conversation as one input,
// and the run is over when no conversation has work left (no unfinished task, no queued input) for `--quiet-ms`.
// Nothing answers Ultimate's questions: a run that ends waiting on the person ends there.
//
//   node drive.ts --script /bench/session.json --out /logs/agent/ultimate [--port 4747] [--quiet-ms 120000]
//
// Writes into --out: result.json (times, outcome, tokens and tool calls per conversation, @ultimate's last answer),
// transcript.md (every conversation's entries), ultimate.log (the supervisor's output) and copies of state.sqlite and
// trace.sqlite.
import { spawn, type ChildProcess } from "node:child_process";
import { copyFileSync, createWriteStream, existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { setTimeout as sleep } from "node:timers/promises";
import { parseArgs } from "node:util";

const { values: args } = parseArgs({
  options: {
    script: { type: "string" },
    out: { type: "string" },
    port: { type: "string", default: "4747" },
    "quiet-ms": { type: "string", default: "120000" },
    "poll-ms": { type: "string", default: "5000" },
    ultimate: { type: "string", default: "/opt/ultimate" },
  },
});
if (!args.script || !args.out) throw new Error("usage: drive.ts --script <session.json> --out <dir>");
const out = args.out;
mkdirSync(out, { recursive: true });
const home = process.env.ULTIMATE_HOME;
if (!home) throw new Error("ULTIMATE_HOME must be set");
const quietMs = Number(args["quiet-ms"]);
const pollMs = Number(args["poll-ms"]);

type Session = {
  items: { id: string; workDir: string; source: string }[];
  messages: { id: string; item: string; label: string; text: string }[];
  limits: { wallMs: number };
};
const session: Session = JSON.parse(readFileSync(args.script, "utf8"));
if (session.items.length !== 1) throw new Error("the U arm runs one item per bundle");
const item = session.items[0];
const messages = session.messages.filter((m) => m.label === "new");
if (messages.length !== 1 || session.messages.length !== 1) throw new Error("the U arm sends exactly one message");
const project = realpathSync(item.workDir);

const journal = createWriteStream(join(out, "events.jsonl"), { flags: "a" });
const note = (event: string, data: Record<string, unknown> = {}) =>
  journal.write(`${JSON.stringify({ at: new Date().toISOString(), event, ...data })}\n`);

const startedAt = Date.now();
const log = createWriteStream(join(out, "ultimate.log"));
const supervisor: ChildProcess = spawn(
  process.execPath,
  [join(args.ultimate!, "bin/ultimate.ts"), project, "--port", args.port!, "--no-open"],
  { cwd: project, env: process.env, stdio: ["ignore", "pipe", "pipe"] },
);
supervisor.stdout!.pipe(log, { end: false });
supervisor.stderr!.pipe(log, { end: false });
const { promise: exited, resolve: onExit } = Promise.withResolvers<number | null>();
supervisor.once("exit", onExit);
note("ultimate.spawned", { pid: supervisor.pid, project });

const base = `http://127.0.0.1:${args.port}`;
const headers = { Origin: base, "content-type": "application/json" };

async function ready() {
  const deadline = Date.now() + 180_000;
  while (Date.now() < deadline) {
    try {
      const response = await fetch(`${base}/api/models`, { headers });
      if (response.ok) return;
    } catch {
      // not listening yet
    }
    if (supervisor.exitCode !== null) throw new Error(`ultimate exited with ${supervisor.exitCode} before it was ready`);
    await sleep(1000);
  }
  throw new Error("ultimate was not ready within 180 s");
}

// @ultimate's conversation: the first conversation the event stream lists, in the project's directory.
async function rootConversation(): Promise<number> {
  const controller = new AbortController();
  const response = await fetch(`${base}/api/events`, { headers, signal: controller.signal });
  const reader = response.body!.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  let event = "";
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      let newline: number;
      while ((newline = buffer.indexOf("\n")) >= 0) {
        const line = buffer.slice(0, newline);
        buffer = buffer.slice(newline + 1);
        if (line.startsWith("event: ")) event = line.slice(7);
        else if (line.startsWith("data: ") && event === "conversations") {
          const list: { id: number; cwd: string }[] = JSON.parse(line.slice(6));
          const root = list.find((c) => c.cwd === project) ?? list[0];
          if (!root) throw new Error("no conversation listed");
          return root.id;
        }
      }
    }
  } finally {
    controller.abort();
  }
  throw new Error("event stream ended before it listed conversations");
}

function openState() {
  return new DatabaseSync(join(home!, "state.sqlite"), { readOnly: true });
}

// Work left anywhere: a task not finished (a model turn, a tool, a child's run, a watchdog retry) or an input not yet
// taken up.
function pending(): number {
  const db = openState();
  try {
    const tasks = db.prepare("select count(*) as n from tasks where status != 'terminal'").get() as { n: number };
    const inputs = db.prepare("select count(*) as n from submissions where status in ('queued', 'placed')").get() as { n: number };
    return tasks.n + inputs.n;
  } finally {
    db.close();
  }
}

let outcome: "quiet" | "wall" | "crashed" = "quiet";
let submittedAt = 0;
let quietSince = 0;
let root = 0;
try {
  await ready();
  note("ultimate.ready");
  root = await rootConversation();
  const response = await fetch(`${base}/api/conversations/${root}/submit`, {
    method: "POST",
    headers,
    body: JSON.stringify({ text: messages[0].text }),
  });
  if (response.status !== 202) throw new Error(`submit answered ${response.status}: ${await response.text()}`);
  submittedAt = Date.now();
  note("message.sent", { conversation: root, message: messages[0].id, submission: await response.json() });

  const wallEnd = startedAt + session.limits.wallMs;
  for (;;) {
    await sleep(pollMs);
    if (supervisor.exitCode !== null) {
      outcome = "crashed";
      break;
    }
    const now = Date.now();
    if (pending() > 0) quietSince = 0;
    else if (quietSince === 0) quietSince = now;
    if (quietSince !== 0 && now - quietSince >= quietMs) break;
    if (now >= wallEnd) {
      outcome = "wall";
      break;
    }
  }
  note("run.ended", { outcome });
} catch (error) {
  outcome = "crashed";
  note("driver.error", { error: String(error) });
}
const endedAt = Date.now();

// Stop the supervisor; it closes the core, which leaves unfinished work pending in the database.
if (supervisor.exitCode === null) {
  supervisor.kill("SIGTERM");
  const stopped = await Promise.race([exited, sleep(60_000).then(() => "timeout" as const)]);
  if (stopped === "timeout") supervisor.kill("SIGKILL");
}
await exited;
note("ultimate.stopped", { code: supervisor.exitCode });

for (const file of ["state.sqlite", "state.sqlite-wal", "trace.sqlite", "trace.sqlite-wal", "supervisor.log"]) {
  if (existsSync(join(home, file))) copyFileSync(join(home, file), join(out, file));
}

// What ran, read back from Ultimate's own records.
type Usage = { input?: number; output?: number; cacheRead?: number; cacheWrite?: number };
type Block = { type: string; text?: string; name?: string; arguments?: unknown; thinking?: string };
type Message = { role?: string; content?: string | Block[]; usage?: Usage; model?: string; provider?: string; thinkingLevel?: string; stopReason?: string; errorMessage?: string };
type Entry = { kind: string; model?: Message[]; data?: unknown };
const tokensOf = (u: Usage | undefined) => (u ? (u.input ?? 0) + (u.output ?? 0) + (u.cacheRead ?? 0) + (u.cacheWrite ?? 0) : 0);
const textOf = (m: Message | undefined) =>
  !m ? "" : typeof m.content === "string" ? m.content : (m.content ?? []).filter((b) => b.type === "text").map((b) => b.text).join("\n");

const db = openState();
const conversations = db.prepare("select id, owner_conversation_id as owner from conversations order by id").all() as { id: number; owner: number | null }[];
const entryRows = db.prepare("select id, conversation_id as conversation, record from entries order by id").all() as { id: number; conversation: number; record: string }[];
// Latest base revision of a document kind per conversation (titles and agent profiles are written whole).
const docRows = db
  .prepare(
    `select d.owner_id as owner, d.kind as kind, r.content as content from documents d join document_revisions r on r.document_id = d.id
     where d.scope_kind = 'conversation' and d.kind in ('"ultimate.metadata"', '"pi.agent"', '"ultimate.agent-profile"') and r.kind = 'base'
     order by r.seq`,
  )
  .all() as { owner: number; kind: string; content: string }[];
db.close();
const docs = new Map<string, unknown>();
for (const row of docRows) docs.set(`${row.owner}:${JSON.parse(row.kind)}`, JSON.parse(row.content));

const perConversation = new Map<number, { assistant: number; tokens: number; toolCalls: Record<string, number>; models: Set<string>; thinking: Set<string>; errors: number }>();
const transcript: string[] = [];
let lastRootAnswer: Message | undefined;
for (const row of entryRows) {
  const entry: Entry = JSON.parse(row.record);
  const stats = perConversation.get(row.conversation) ?? { assistant: 0, tokens: 0, toolCalls: {}, models: new Set(), thinking: new Set(), errors: 0 };
  perConversation.set(row.conversation, stats);
  const message = entry.model?.[0];
  if (entry.kind === "pi.assistant" && message) {
    stats.assistant += 1;
    stats.tokens += tokensOf(message.usage);
    if (message.model) stats.models.add(`${message.provider}/${message.model}`);
    if (message.thinkingLevel) stats.thinking.add(message.thinkingLevel);
    if (message.stopReason === "error") stats.errors += 1;
    for (const block of Array.isArray(message.content) ? message.content : [])
      if (block.type === "toolCall" && block.name) stats.toolCalls[block.name] = (stats.toolCalls[block.name] ?? 0) + 1;
    if (row.conversation === root && textOf(message).trim()) lastRootAnswer = message;
  }
  transcript.push(`## #${row.conversation} entry ${row.id} ${entry.kind}`);
  if (message) {
    if (typeof message.content === "string") transcript.push(message.content);
    else
      for (const block of message.content ?? []) {
        if (block.type === "text") transcript.push(block.text ?? "");
        else if (block.type === "thinking") transcript.push(`[thinking] ${block.thinking ?? ""}`);
        else if (block.type === "toolCall") transcript.push(`[tool ${block.name}] ${JSON.stringify(block.arguments)}`);
        else transcript.push(`[${block.type}]`);
      }
    if (message.errorMessage) transcript.push(`[error] ${message.errorMessage}`);
  } else if (entry.data !== undefined) transcript.push(JSON.stringify(entry.data));
  transcript.push("");
}
writeFileSync(join(out, "transcript.md"), transcript.join("\n"));

// Background model calls (titles, summaries, intent) are not entries; the trace has every model call.
let traceTokens = 0;
let traceCalls = 0;
if (existsSync(join(home, "trace.sqlite"))) {
  const trace = new DatabaseSync(join(home, "trace.sqlite"), { readOnly: true });
  for (const row of trace.prepare("select result from calls where kind = 'model'").all() as { result: string | null }[]) {
    traceCalls += 1;
    try {
      const result = row.result ? JSON.parse(row.result) : undefined;
      traceTokens += tokensOf(result);
    } catch {
      // a result that is not JSON carries no usage
    }
  }
  trace.close();
}

const agents = conversations
  .filter((c) => perConversation.get(c.id)?.assistant)
  .map((c) => {
    const stats = perConversation.get(c.id)!;
    const metadata = docs.get(`${c.id}:ultimate.metadata`) as { title?: string; label?: string } | undefined;
    const profile = docs.get(`${c.id}:ultimate.agent-profile`) as { name?: string; agent?: string } | undefined;
    return {
      id: c.id,
      owner: c.owner,
      root: c.id === root,
      label: metadata?.label ?? null,
      title: metadata?.title ?? null,
      profile: profile ?? null,
      assistantMessages: stats.assistant,
      tokens: stats.tokens,
      toolCalls: stats.toolCalls,
      models: [...stats.models],
      thinkingLevels: [...stats.thinking],
      errorMessages: stats.errors,
    };
  });
const sum = (f: (a: (typeof agents)[number]) => number) => agents.reduce((n, a) => n + f(a), 0);
const result = {
  item: item.id,
  source: item.source,
  project,
  rootConversation: root,
  outcome,
  startedAt: new Date(startedAt).toISOString(),
  submittedAt: submittedAt ? new Date(submittedAt).toISOString() : null,
  quietAt: quietSince ? new Date(quietSince).toISOString() : null,
  endedAt: new Date(endedAt).toISOString(),
  // From the message to the moment work ran out (the quiet window is not work).
  workMs: submittedAt ? (outcome === "quiet" && quietSince ? quietSince : endedAt) - submittedAt : null,
  wallClockMs: endedAt - startedAt,
  quietMs,
  tokens: sum((a) => a.tokens),
  rootTokens: sum((a) => (a.root ? a.tokens : 0)),
  childTokens: sum((a) => (a.root ? 0 : a.tokens)),
  toolCalls: sum((a) => Object.values(a.toolCalls).reduce((n, v) => n + v, 0)),
  agentConversations: agents.length,
  traceModelCalls: traceCalls,
  traceTokens,
  lastRootAnswer: lastRootAnswer ? textOf(lastRootAnswer) : null,
  agents,
};
writeFileSync(join(out, "result.json"), `${JSON.stringify(result, null, 1)}\n`);
note("result.written", { outcome, tokens: result.tokens });
journal.end();
log.end();
process.exit(outcome === "crashed" ? 1 : 0);
