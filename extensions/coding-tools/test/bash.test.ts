import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import { createRegistry, Harness } from "@earendil-works/pi-durable";
import { NodeExecutionEnv } from "@earendil-works/pi-durable/env/node";
import { MemoryStorage } from "@earendil-works/pi-durable/storage/memory";
import { createModels } from "@earendil-works/pi-ai/models";
import { fauxAssistantMessage, fauxProvider, fauxText, fauxToolCall } from "@earendil-works/pi-ai/providers/faux";
import { createFakeHostServices } from "@pivot/extension-api/testing";
import { pivotExtension, shellEnv, type ShellEnvConfig } from "../src/index.ts";

function bashExtension(options: { readonly agentHome: string; readonly pnpmStoreDir?: string; readonly extraEnv?: readonly string[] }) {
  const apis = pivotExtension.create(
    { tool: "bash", scope: "executor", ...(options.extraEnv === undefined ? {} : { extraEnv: [...options.extraEnv] }) },
    createFakeHostServices({ agentHome: options.agentHome, ...(options.pnpmStoreDir === undefined ? {} : { pnpmStoreDir: options.pnpmStoreDir }) }),
  );
  return apis.agent!.durable;
}

const SECRET = "planted-secret-value-7f3a";

test("shellEnv keeps only the allowlist plus extraEnv and forces HOME", () => {
  const env = shellEnv(
    {
      PATH: "/bin",
      HOME: "/Users/me",
      LANG: "C",
      TMPDIR: "/t",
      PIVOT_TEST_SECRET: SECRET,
      EXTRA: "x",
      OTHER: "y",
      PIVOT_CHECK_LOCK_PORT: "4999",
      PIVOT_TEST_CONCURRENCY: "2",
      PIVOT_CHECK_LOCK: "off",
    },
    { agentHome: "/agent", extraEnv: ["EXTRA", "MISSING"] },
  );
  // The host's own test settings pass so a Ticket's check queues on the same slot; the mode that would skip it does not.
  assert.deepEqual(env, {
    PATH: "/bin",
    HOME: "/agent",
    LANG: "C",
    TMPDIR: "/t",
    EXTRA: "x",
    PIVOT_CHECK_LOCK_PORT: "4999",
    PIVOT_TEST_CONCURRENCY: "2",
    PIVOT_AGENT_SESSION: "1",
  });
});

// pnpm resolves its store from HOME unless it is told otherwise, and an Executor's HOME is the agent home while the
// worktree's packages come from the person's store: the tree then belongs to another store, which pnpm rebuilds (with no
// terminal, ERR_PNPM_ABORTED_REMOVE_MODULES_DIR_NO_TTY). The host names the store instead of letting HOME decide it.
test("shellEnv names the pnpm store the host read, so the shell's HOME does not decide it", () => {
  const named: ShellEnvConfig = { agentHome: "/agent", pnpmStoreDir: "/store/v11" };
  assert.equal(shellEnv({ PATH: "/bin" }, named).pnpm_config_store_dir, "/store/v11");
});

// R-02: with no store to name, the environment is exactly the one it was before this setting existed.
test("with no store to name the environment is byte for byte the one it was", () => {
  const host = { PATH: "/bin", LANG: "C", npm_config_store_dir: "/x" };
  assert.deepEqual(shellEnv(host, { agentHome: "/agent" }), shellEnv(host, { agentHome: "/agent", pnpmStoreDir: undefined }));
  assert.equal("pnpm_config_store_dir" in shellEnv(host, { agentHome: "/agent" }), false);
});

test("a faux session's bash call runs env without the planted secret", async () => {
  const work = await mkdtemp(join(tmpdir(), "pivot-l3-"));
  process.env.PIVOT_TEST_SECRET = SECRET;
  const ctx = BACKGROUND_CONTEXT;
  const toolOutputs: string[] = [];
  const models = createModels();
  const faux = fauxProvider({});
  models.setProvider(faux.provider);
  faux.setResponses([
    () => fauxAssistantMessage([fauxToolCall("bash", { command: "env" })], { stopReason: "toolUse" }),
    (context) => {
      for (const message of context.messages) {
        if (message.role !== "toolResult") continue;
        for (const part of message.content) if (part.type === "text") toolOutputs.push(part.text);
      }
      return fauxAssistantMessage([fauxText("done")]);
    },
  ]);
  const extension = bashExtension({ agentHome: work });
  const registry = createRegistry();
  registry.install(extension);
  const harness = await Harness.open(
    new MemoryStorage(),
    { models, registry, env: (target) => new NodeExecutionEnv({ cwd: target.cwd ?? work }) },
    ctx,
  );
  try {
    const root = await harness.root(ctx, { agent: { model: { provider: "faux", modelId: "faux-1" }, extensions: [extension], cwd: work } });
    harness.resume();
    await (await root.submit({ type: "input", content: "run env" }, ctx)).wait(ctx);
    const output = toolOutputs.join("\n");
    assert.match(output, /PATH=/, "env ran and printed the allowlist");
    assert.match(output, new RegExp(`HOME=${work}`));
    assert.match(output, /^PIVOT_AGENT_SESSION=1$/m);
    assert.ok(!output.includes("PIVOT_TEST_SECRET"), "planted key absent");
    assert.ok(!output.includes(SECRET), "planted value absent");
  } finally {
    delete process.env.PIVOT_TEST_SECRET;
    await harness.close(ctx);
  }
});

test("a command's child process sees the pnpm store the host named", async () => {
  const work = await mkdtemp(join(tmpdir(), "pivot-store-"));
  const store = join(work, "store", "v11");
  const ctx = BACKGROUND_CONTEXT;
  const toolOutputs: string[] = [];
  const models = createModels();
  const faux = fauxProvider({});
  models.setProvider(faux.provider);
  faux.setResponses([
    () => fauxAssistantMessage([fauxToolCall("bash", { command: "node -p \"process.env.pnpm_config_store_dir ?? 'unset'\"" })], { stopReason: "toolUse" }),
    (context) => {
      for (const message of context.messages) {
        if (message.role !== "toolResult") continue;
        for (const part of message.content) if (part.type === "text") toolOutputs.push(part.text);
      }
      return fauxAssistantMessage([fauxText("done")]);
    },
  ]);
  const extension = bashExtension({ agentHome: work, pnpmStoreDir: store });
  const registry = createRegistry();
  registry.install(extension);
  const harness = await Harness.open(
    new MemoryStorage(),
    { models, registry, env: (target) => new NodeExecutionEnv({ cwd: target.cwd ?? work }) },
    ctx,
  );
  try {
    const root = await harness.root(ctx, { agent: { model: { provider: "faux", modelId: "faux-1" }, extensions: [extension], cwd: work } });
    harness.resume();
    await (await root.submit({ type: "input", content: "read the store" }, ctx)).wait(ctx);
    assert.ok(toolOutputs.join("\n").includes(store), "the child read pnpm_config_store_dir");
  } finally {
    await harness.close(ctx);
  }
});

// The variable name is the whole fix, so one test asks pnpm itself rather than trusting a name that looks right:
// `pnpm store path` answers where pnpm would install *for the environment a shell is given*. Skipped where pnpm is not
// installed (an e2e child, a machine without it); CI and every checkout have it.
test("pnpm itself answers the store the shell environment names, not one under the agent home", async (t) => {
  const work = await mkdtemp(join(tmpdir(), "pivot-store-path-"));
  const store = join(work, "store", "v11");
  const env = shellEnv({ PATH: process.env.PATH }, { agentHome: join(work, "agent-home"), pnpmStoreDir: store });
  const answer = await new Promise<{ code: number; stdout: string; stderr: string } | undefined>((done) => {
    execFile("pnpm", ["store", "path"], { env, cwd: work, timeout: 120_000 }, (error, stdout, stderr) => {
      if (error !== null && (error as NodeJS.ErrnoException).code === "ENOENT") return done(undefined);
      done({ code: error === null ? 0 : 1, stdout, stderr });
    });
  });
  if (answer === undefined) return t.skip("pnpm is not installed here");
  assert.equal(answer.code, 0, answer.stderr);
  // pnpm appends the store's version to a directory that carries none, so the answer here is the named store itself.
  assert.equal(answer.stdout.trim(), store);
  assert.ok(!answer.stdout.includes("agent-home"), "not a store under the shell's HOME");
});

test("the package is one tool named after it, on the Executor's bundle", () => {
  const apis = pivotExtension.create({ tool: "bash" }, createFakeHostServices({ agentHome: "/agent/home" }));
  assert.equal(apis.agent?.scope, "both");
  assert.equal(apis.agent?.durable.name, "pivot.tool.bash");
  assert.deepEqual((apis.agent?.durable.tools ?? []).map((tool) => tool.name), ["bash"]);
});
