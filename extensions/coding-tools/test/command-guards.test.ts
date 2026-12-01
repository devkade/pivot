// allow-comment: the guards are wrappers, so these tests go through a real conversation and check what the model saw
// and what the command did, which is the only place both are visible.
import assert from "node:assert/strict";
import { mkdtemp, readdir, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { test } from "node:test";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";

import { createRegistry, defineExtension, Harness, type Extension, type JsonObject } from "@earendil-works/pi-durable";
import { NodeExecutionEnv } from "@earendil-works/pi-durable/env/node";
import { MemoryStorage } from "@earendil-works/pi-durable/storage/memory";
import { createModels } from "@earendil-works/pi-ai/models";
import { fauxAssistantMessage, fauxProvider, fauxText, fauxToolCall } from "@earendil-works/pi-ai/providers/faux";
import { CORE_EXTENSION_NAMES } from "@pivot/extension-api";
import { createFakeHostServices } from "@pivot/extension-api/testing";
import { COMMAND_TIMEOUT_MAX_SECONDS, COMMAND_TIMEOUT_SECONDS, isReadOnlyCommand, MAIN_READ_ONLY_REFUSAL, pivotExtension, withCommandTimeout } from "../src/index.ts";

const ctx = BACKGROUND_CONTEXT;
const INSTANCE = "command-guards-test";

type Tool = "bash" | "write" | "edit";

interface Settings {
  readonly executorCommandSeconds?: number;
  readonly mainAccess?: "read-only" | "full";
  readonly mainCommandSeconds?: number;
}

function guardedTool(tool: Tool, settings: Settings, agentHome: string) {
  const durable = pivotExtension.create({ tool, ...settings }, createFakeHostServices({ agentHome, instance: INSTANCE })).agent!.durable;
  return durable.tools![0]!;
}

// allow-comment: the core extension is the only thing that tells Main from an Executor at run time
function core(role: "main" | "executor" | undefined): readonly Extension[] {
  if (role === undefined) return [];
  return [defineExtension({ name: role === "main" ? CORE_EXTENSION_NAMES.main : CORE_EXTENSION_NAMES.executor })];
}

async function runTool(options: {
  readonly role: "main" | "executor" | undefined;
  readonly tool: Tool;
  readonly args: JsonObject;
  readonly settings?: Settings;
  readonly setup?: (work: string) => Promise<void>;
}) {
  const work = await mkdtemp(join(tmpdir(), "pivot-command-guards-"));
  await options.setup?.(work);
  const models = createModels();
  const faux = fauxProvider({});
  models.setProvider(faux.provider);
  let result: { text: string; isError: boolean } | undefined;
  const read = (context: { messages: readonly { role: string; content: { type: string; text?: string }[]; isError?: boolean }[] }) => {
    for (const message of context.messages) {
      if (message.role !== "toolResult") continue;
      result = { text: message.content.map((part) => (part.type === "text" ? part.text : "")).join("\n"), isError: message.isError === true };
    }
  };
  faux.setResponses([
    () => fauxAssistantMessage([fauxToolCall(options.tool, options.args)], { stopReason: "toolUse" }),
    (context) => {
      read(context as never);
      return fauxAssistantMessage([fauxText("done")]);
    },
  ]);
  const tool = guardedTool(options.tool, options.settings ?? {}, work);
  const extension = defineExtension({ name: `pivot.tool.${options.tool}`, tools: [tool] });
  const extensions = [...core(options.role), extension];
  const registry = createRegistry();
  for (const candidate of extensions) registry.install(candidate);
  const harness = await Harness.open(new MemoryStorage(), { models, registry, env: (target) => new NodeExecutionEnv({ cwd: target.cwd ?? work }) }, ctx);
  try {
    const root = await harness.root(ctx, { agent: { model: { provider: "faux", modelId: "faux-1" }, extensions, cwd: work } });
    harness.resume();
    await (await root.submit({ type: "input", content: "run it" }, ctx)).wait(ctx);
    assert.ok(result, "the model saw a tool result");
    return { ...result, work };
  } finally {
    await harness.close(ctx);
  }
}

test("the default timeout is 10 minutes, a call may ask for up to 60, and both name themselves in the schema", () => {
  assert.equal(COMMAND_TIMEOUT_SECONDS, 600);
  assert.equal(COMMAND_TIMEOUT_MAX_SECONDS, 3600);
  const schema = pivotExtension.settingsSchema as { properties: Record<string, { description?: string }> };
  assert.match(schema.properties.executorCommandSeconds?.description ?? "", /up to 3600\./);
  assert.match(schema.properties.executorCommandSeconds?.description ?? "", /Default 600\./);
  assert.match(schema.properties.mainAccess?.description ?? "", /Default "read-only"\./);
});

test("in Main, a mutating command is refused and does nothing", async () => {
  for (const command of ["go test ./...", "echo x > guarded.txt", "sed -i s/a/b/ guarded.txt"]) {
    const { text, isError, work } = await runTool({
      role: "main",
      tool: "bash",
      args: { command },
      setup: async (dir) => writeFile(join(dir, "guarded.txt"), "a\n"),
    });
    assert.equal(isError, true, command);
    assert.equal(text.trim(), MAIN_READ_ONLY_REFUSAL, command);
    assert.match(text, /create_ticket/);
    assert.deepEqual(await readdir(work), ["guarded.txt"], `${command} left nothing behind`);
    assert.equal(await readFile(join(work, "guarded.txt"), "utf8"), "a\n", "the file is unchanged");
  }
});

test("in Main, a mutating command is refused before Main's shell runner sees it", async () => {
  const { isError } = await runTool({ role: "main", tool: "bash", args: { command: "sleep 5" }, settings: { mainCommandSeconds: 1 } });
  assert.equal(isError, true);
  const jobs = await readdir(join(tmpdir(), `pivot-${INSTANCE}`, "jobs")).catch(() => []);
  assert.deepEqual(jobs, [], "no job files, so the runner never started");
});

const REPO = fileURLToPath(new URL("../../../", import.meta.url));

test("in Main, a read-only command runs", async () => {
  for (const command of ["ls", "cat f.txt | grep x", `cd "${REPO}" && ls package.json`]) {
    const { text, isError } = await runTool({
      role: "main",
      tool: "bash",
      args: { command },
      settings: { mainCommandSeconds: 0 },
      setup: async (dir) => writeFile(join(dir, "f.txt"), "x\n"),
    });
    assert.equal(isError, false, `${command}: ${text}`);
    if (command === "cat f.txt | grep x") assert.match(text, /x/);
  }
});

test("in Main, write and edit are refused", async () => {
  const written = await runTool({ role: "main", tool: "write", args: { path: "made.txt", content: "hi" } });
  assert.equal(written.isError, true);
  assert.equal(written.text.trim(), MAIN_READ_ONLY_REFUSAL);
  assert.deepEqual(await readdir(written.work), [], "write made no file");
  const edited = await runTool({
    role: "main",
    tool: "edit",
    args: { path: "f.txt", edits: [{ oldText: "a", newText: "b" }] },
    setup: async (dir) => writeFile(join(dir, "f.txt"), "a\n"),
  });
  assert.equal(edited.isError, true);
  assert.equal(edited.text.trim(), MAIN_READ_ONLY_REFUSAL);
  assert.equal(await readFile(join(edited.work, "f.txt"), "utf8"), "a\n", "edit changed nothing");
});

test("an Executor's command and writes are untouched", async () => {
  const ran = await runTool({ role: "executor", tool: "bash", args: { command: "echo x > made.txt" } });
  assert.equal(ran.isError, false, ran.text);
  assert.deepEqual(await readdir(ran.work), ["made.txt"]);
  const wrote = await runTool({ role: "executor", tool: "write", args: { path: "made.txt", content: "hi" } });
  assert.equal(wrote.isError, false, wrote.text);
  assert.equal(await readFile(join(wrote.work, "made.txt"), "utf8"), "hi");
});

test('mainAccess "full" leaves Main\'s tools as they were', async () => {
  const ran = await runTool({ role: "main", tool: "bash", args: { command: "echo x > made.txt" }, settings: { mainAccess: "full", mainCommandSeconds: 0 } });
  assert.equal(ran.isError, false, ran.text);
  assert.deepEqual(await readdir(ran.work), ["made.txt"]);
  const wrote = await runTool({ role: "main", tool: "write", args: { path: "made.txt", content: "hi" }, settings: { mainAccess: "full" } });
  assert.equal(wrote.isError, false, wrote.text);
  assert.equal(await readFile(join(wrote.work, "made.txt"), "utf8"), "hi");
});

test("an Executor's command past the default is stopped, keeps its output and says what to do", async () => {
  const { text, isError } = await runTool({
    role: "executor",
    tool: "bash",
    args: { command: "echo going; sleep 5" },
    settings: { executorCommandSeconds: 1 },
  });
  assert.equal(isError, true, text);
  assert.match(text, /going/, "the output so far is kept");
  assert.match(text, /Timed out after 1 s \(1 s\), the default limit for one command/);
  assert.match(text, /run it again with `timeout` in seconds, up to 3600 \(60 min\)/);
  assert.match(text, /background/, "a long job may also go to the background");
});

test("a call that asks for more than 60 minutes runs with 60, and the default is what a call without one gets", async () => {
  const seen: unknown[] = [];
  const inner = {
    name: "bash",
    execute: async (args: unknown) => {
      seen.push(args);
      return { output: [] };
    },
  } as never;
  const api = { agent: async () => ({ extensions: [] }) } as never;
  const tool = withCommandTimeout(inner, COMMAND_TIMEOUT_SECONDS);
  await tool.execute({ command: "make", timeout: 99_999 }, api, ctx as never);
  await tool.execute({ command: "make", timeout: 1200 }, api, ctx as never);
  await tool.execute({ command: "make" }, api, ctx as never);
  assert.deepEqual(seen, [
    { command: "make", timeout: 3600 },
    { command: "make", timeout: 1200 },
    { command: "make", timeout: 600 },
  ]);
});

test("an explicit timeout is kept, both when it is larger and when it is the caller's own", async () => {
  const kept = await runTool({
    role: "executor",
    tool: "bash",
    args: { command: "sleep 2; echo finished", timeout: 20 },
    settings: { executorCommandSeconds: 1 },
  });
  assert.equal(kept.isError, false, kept.text);
  assert.match(kept.text, /finished/);
  const stopped = await runTool({ role: "executor", tool: "bash", args: { command: "sleep 5", timeout: 1 } });
  assert.equal(stopped.isError, true);
  assert.match(stopped.text, /Timed out after 1 s \(1 s\), the timeout this call asked for/);
});

test("executorCommandSeconds 0 keeps Durable's own message", async () => {
  const { text, isError } = await runTool({
    role: "executor",
    tool: "bash",
    args: { command: "sleep 5", timeout: 1 },
    settings: { executorCommandSeconds: 0 },
  });
  assert.equal(isError, true);
  assert.match(text, /Command timed out after 1 seconds/);
});

const READ_ONLY: readonly string[] = [
  "ls",
  "ls -la",
  "cat f.txt | grep x",
  "cd /tmp && ls",
  "ls 2>&1 | head -3",
  "ls >&2",
  "ls 2>&- ; ls",
  "grep -rn foo .",
  "rg --files-with-matches foo",
  "find . -name '*.ts'",
  "sort f.txt | uniq -c",
  "sed -n '1,3p' f.txt",
  "sed -n -e '10,$p' f.txt",
  "sed 20q f.txt",
  "jq '.a' f.txt",
  "printf '%s\\n' a b",
  "date +%Y-%m-%d",
  "uname -n",
  "test -f f.txt",
  "wc -l f.txt",
  "echo 'a > b'",
  "ls > /dev/null",
  "ls 2>&1",
  "ls &> /dev/null",
  "ls 2>/dev/null | head -3",
];

const MUTATING: readonly string[] = [
  "",
  "go test ./...",
  "npm install",
  "make",
  "rm -rf build",
  "mv a b",
  "sleep 5",
  "echo x > f.txt",
  "echo x >> f.txt",
  "ls >| f.txt",
  "ls &> f.txt",
  "sed -i s/a/b/ f.txt",
  "sed -i.bak s/a/b/ f.txt",
  "sed -ni 's/a/b/p' f.txt",
  "sed --in-place s/a/b/ f.txt",
  "sed -e 's/a/b/' f.txt",
  "sed -n 'w out.txt' f.txt",
  "sed '1e touch pwned' f.txt",
  "sed 's/a/b/w out.txt' f.txt",
  "sed -n '1,3p' -f script.sed f.txt",
  "find . -delete",
  "find . -name x -exec rm {} ;",
  "find . -fprint out.txt",
  "sort -o out.txt f.txt",
  "FOO=1 ls",
  "GIT_EXTERNAL_DIFF='touch /tmp/x' git diff",
  "GIT_CONFIG_COUNT=1 GIT_CONFIG_KEY_0=core.pager GIT_CONFIG_VALUE_0='touch x' git status",
  "printf 'touch /tmp/p\\n' | sort -S 1 --compress-program=sh",
  "sort --compress-program sh f.txt",
  "sort -T /tmp f.txt",
  "tree -R -H . -L 1",
  "hostname foo",
  "date 11261200",
  "rg --hostname-bin=sh foo",
  "git diff --ext-diff",
  "find /tmp/x ${x:--delete}",
  "find /tmp/x ${IFS}-delete",
  "find /tmp/x $'-delete'",
  "find /tmp/x -de{l,l}ete",
  "find /tmp/x ?delete",
  "sort ${x:--o}/tmp/s /etc/hosts",
  "rg --pr${x}e=sh x .",
  "git log --out${x}put=/tmp/p -1",
  "git diff --ext${x}-diff",
  'cat "$HOME/x"',
  "sort --outp=/tmp/s /etc/hosts",
  "sort --compress-prog=sh f.txt",
  "git log --outp=/tmp/p",
  "git cat-file --textconv HEAD:f.txt",
  "git cat-file --filters HEAD:f.txt",
  "git show --textconv HEAD",
  "uniq f.txt g.txt",
  "cat $(ls)",
  "cat `ls`",
  "cat <(ls)",
  "ls &",
  "ls && rm x",
  "echo hi | xargs rm",
  "eval ls",
  "exec ls",
  "source x",
  ". x",
  "sudo ls",
  "git push",
  "git branch new-thing",
  "git remote add origin https://example.com/r.git",
  "git diff --output=f.txt",
  "git status",
  "git log --oneline -5",
  "git grep -Otouch foo",
  "git grep -nO'touch /tmp/pwn' foo",
  "echo hi >&1x",
  "echo hi >&-x",
  "cat <>f.txt",
  "printf -v PATH %s /tmp/x; ls",
  "echo hi | uniq - /tmp/x",
  "echo hi | uniq -- - /tmp/x",
  "uniq -c -- f.txt /tmp/x",
  "cat 'unbalanced",
];

test("isReadOnlyCommand allows only what it names", () => {
  for (const command of READ_ONLY) assert.equal(isReadOnlyCommand(command), true, `should be read-only: ${command}`);
  for (const command of MUTATING) assert.equal(isReadOnlyCommand(command), false, `should be refused: ${command}`);
});
