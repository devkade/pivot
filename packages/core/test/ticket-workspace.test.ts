import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { MemoryStorage } from "@earendil-works/pi-durable/storage/memory";
import type { PivotCoreOptions } from "../src/index.ts";
import { ticketIdOf } from "../src/ids.ts";
import { appendPrompt, replaceWorkspaceFailed, workDirText, workspaceFailedText } from "../src/messages.ts";
import { call, CONSOLE_SOURCE, consoleTrigger, observedTelemetry, parseTrigger, PLAIN_REPORT, quiesce, say, scripted, startPivot, SOURCE, workDirEnv, type Scripted } from "./kit.ts";
import { crashAt, fell, shield } from "./recovery-kit.ts";
import { deliverInput, FOLLOW_MARKER, periodsSettled, post } from "./follow-kit.ts";

const OPTIONS = { timeout: 60_000 };
type Workspaces = NonNullable<PivotCoreOptions["workspaces"]>;

// Main names the repository the person's message points at.
function mainWithWorkspace(workspace: Record<string, string> | undefined): Scripted {
  return scripted((last) => {
    if (last.role === "toolResult") return say("started");
    const trigger = parseTrigger(last.text);
    if (trigger) return call("create_ticket", { triggerRef: trigger.ref, brief: "fix the bug in the repo", slug: "repo fix", ...(workspace === undefined ? {} : { workspace }) });
    const report = PLAIN_REPORT.exec(last.text);
    if (report) return say(`The result: ${report[2]}`);
    return say("ok");
  });
}

// The Executor says where its shell starts.
const execThatReportsPwd = () =>
  scripted((last, index) => {
    if (index === 0) return call("bash", { command: "pwd" });
    if (index === 1) return call("report", { state: "ready", text: "checked", evidence: last.text.trim() });
    return say("finished");
  });

// A host stand-in: resolve names the repository root and fills the defaults; prepare makes `<workDir>/repo` and gives the
// repository's rules. It counts its calls so a test can see a rerun.
function fakeWorkspaces(options: { readonly fail?: string | (() => string); readonly failures?: number; readonly rules?: () => string } = {}) {
  let failures = options.failures ?? (options.fail === undefined ? 0 : Number.POSITIVE_INFINITY);
  const calls = { resolve: [] as unknown[], prepare: [] as unknown[] };
  const workspaces: Workspaces = {
    async resolve(input) {
      calls.resolve.push(input);
      if (input.path === "/not/a/repo") throw new Error("/not/a/repo is not inside a git repository");
      return { root: input.path, branch: input.branch ?? input.defaultBranch, base: input.base ?? null };
    },
    async prepare(input) {
      calls.prepare.push(input);
      if (failures > 0) {
        failures--;
        throw new Error(typeof options.fail === "function" ? options.fail() : (options.fail ?? "fetching origin failed"));
      }
      const cwd = join(input.workDir, "repo");
      mkdirSync(cwd, { recursive: true });
      return { cwd, base: input.base ?? "origin/main", context: `## Project rules\n(${input.root}/AGENTS.md)\n\n> ${options.rules?.() ?? "repo rules"}` };
    },
  };
  return { workspaces, calls };
}

function inTemp() {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "pivot-workspace-")));
  return { dir, builtin: { workRoot: join(dir, "work"), agentHome: join(dir, "home") }, done: () => rmSync(dir, { recursive: true, force: true }) };
}

test("a Ticket with a workspace starts its Executor in the prepared worktree, with the repository's rules in its prompt", OPTIONS, async () => {
  const { builtin, done } = inTemp();
  try {
    const ticketId = ticketIdOf(CONSOLE_SOURCE, "m1", 0);
    const { workspaces, calls } = fakeWorkspaces();
    const exec = execThatReportsPwd();
    const telemetry = observedTelemetry();
    const pivot = await startPivot({ main: mainWithWorkspace({ path: "/src/repo", base: "origin/dev" }), exec, builtin, env: workDirEnv, telemetry, messengerless: true, executorPromptSuffix: "# Instance context", workspaces });
    try {
      await pivot.core.receive(consoleTrigger("m1", "fix the bug in /src/repo"));
      await telemetry.waitFor(async () => (await pivot.core.read({ kind: "ticket", ticketId }))?.outcome !== undefined, "the Ticket's result");
      const cwd = join(builtin.workRoot, ticketId, "repo");
      assert.equal((await pivot.core.read({ kind: "ticket", ticketId }))?.outcome?.evidence, cwd, "the shell starts in the worktree");
      assert.deepEqual(calls.resolve, [{ path: "/src/repo", base: "origin/dev", defaultBranch: `pivot/repo-fix-${ticketId}` }]);
      assert.deepEqual(calls.prepare, [{ workDir: join(builtin.workRoot, ticketId), root: "/src/repo", branch: `pivot/repo-fix-${ticketId}`, base: "origin/dev" }]);
      const prompt = (await pivot.probe.executorPrompt(ticketId)) ?? "";
      assert.match(prompt, new RegExp(`work directory is ${cwd}\\.`), "the work directory line names the worktree");
      assert.match(prompt, new RegExp(`git worktree of /src/repo on branch pivot/repo-fix-${ticketId}, made from origin/dev`));
      // A worktree Ticket's prompt carries its language once, beside the role text and before the directory and the rules.
      assert.equal(prompt.split("Report language: English (en).").length - 1, 1, "the Ticket's language is named once");
      assert.ok(prompt.endsWith("# Instance context\n\n## Project rules\n(/src/repo/AGENTS.md)\n\n> repo rules"), "the rules follow the instance context");
    } finally {
      await pivot.stop();
    }
  } finally {
    done();
  }
});

// The off path: a Ticket that names no repository starts exactly as it did before workspaces existed, whether or not the
// host offers them.
test("a Ticket without a workspace starts in its own directory with the same prompt, workspaces offered or not", OPTIONS, async () => {
  const { builtin, done } = inTemp();
  try {
    const ticketId = ticketIdOf(CONSOLE_SOURCE, "m1", 0);
    const seen: { prompt: string; evidence: unknown }[] = [];
    const fake = fakeWorkspaces();
    for (const workspaces of [undefined, fake.workspaces]) {
      const telemetry = observedTelemetry();
      const options = { main: mainWithWorkspace(undefined), exec: execThatReportsPwd(), builtin, env: workDirEnv, telemetry, messengerless: true, executorPromptSuffix: "# Instance context" };
      const pivot = await startPivot(workspaces === undefined ? options : { ...options, workspaces });
      try {
        await pivot.core.receive(consoleTrigger("m1", "fix the bug"));
        await telemetry.waitFor(async () => (await pivot.core.read({ kind: "ticket", ticketId }))?.outcome !== undefined, "the Ticket's result");
        seen.push({ prompt: (await pivot.probe.executorPrompt(ticketId)) ?? "", evidence: (await pivot.core.read({ kind: "ticket", ticketId }))?.outcome?.evidence });
      } finally {
        await pivot.stop();
      }
    }
    assert.equal(seen[0]!.evidence, join(builtin.workRoot, ticketId), "the shell starts in the Ticket's directory");
    assert.deepEqual(seen[1], seen[0], "the same directory and the same prompt, byte for byte");
    assert.doesNotMatch(seen[0]!.prompt, /worktree of/);
    assert.deepEqual(fake.calls, { resolve: [], prepare: [] }, "the host's git is never asked");
  } finally {
    done();
  }
});

// Durable applies cwd and instructions only when it creates a conversation. A restart with a changed instance context and
// changed repository rules resumes the Ticket in its worktree with the prompt it started with; only a new Ticket reads
// the new text.
test("a reopen with changed rules resumes a workspace Ticket in its worktree with the prompt it started with", OPTIONS, async () => {
  const { builtin, done } = inTemp();
  try {
    let rules = "repo rules v1";
    const { workspaces, calls } = fakeWorkspaces({ rules: () => rules });
    const exec = () =>
      scripted((last, index) => {
        if (index % 3 === 0) return call("bash", { command: "pwd" });
        if (index % 3 === 1) return call("report", { state: "ready", text: "checked", evidence: last.text.trim() });
        return say("finished");
      });
    const storage = shield(new MemoryStorage());
    const telemetry = observedTelemetry();
    const first = await startPivot({ main: scripted(() => say("ok")), exec: exec(), builtin, env: workDirEnv, storage, telemetry, executorPromptSuffix: "# Context v1", workspaces });
    let ticketId: string;
    let startThread: string;
    let started: string;
    try {
      const trigger = await first.messenger.emit({ text: "start work", addressed: false });
      ({ ticketId, startThread } = await first.core.createTicket({ source: SOURCE, triggerId: trigger.triggerId, brief: "work", workspace: { path: "/src/repo" } }));
      await telemetry.waitFor(periodsSettled(first, ticketId, 1), "the first period");
      started = (await first.probe.executorPrompt(ticketId)) ?? "";
    } finally {
      await first.stop();
    }
    assert.match(started, /# Context v1[\s\S]*repo rules v1$/);

    rules = "repo rules v2";
    const reopened = await startPivot({ main: scripted(() => say("ok")), exec: exec(), builtin, env: workDirEnv, storage, telemetry, executorPromptSuffix: "# Context v2", workspaces });
    try {
      const follow = await post(reopened, startThread, "go on");
      await reopened.core.deliver(deliverInput(ticketId, follow));
      await telemetry.waitFor(periodsSettled(reopened, ticketId, 2), "the resumed period");
      assert.equal((await reopened.core.read({ kind: "ticket", ticketId }))?.outcome?.evidence, join(builtin.workRoot, ticketId, "repo"), "still in the worktree");
      assert.equal(await reopened.probe.executorPrompt(ticketId), started, "the prompt the conversation was created with");
      assert.equal(calls.prepare.length, 2, "the resumed period found the worktree again");
    } finally {
      await reopened.stop();
    }
  } finally {
    done();
  }
});

test("create_ticket refuses a workspace that is not a repository, and one this Pivot cannot open", OPTIONS, async () => {
  const { builtin, done } = inTemp();
  try {
    for (const workspaces of [fakeWorkspaces().workspaces, undefined]) {
      const main = mainWithWorkspace({ path: "/not/a/repo" });
      const pivot = await startPivot({ main, exec: execThatReportsPwd(), builtin, env: workDirEnv, messengerless: true, ...(workspaces === undefined ? {} : { workspaces }) });
      try {
        await pivot.core.receive(consoleTrigger("m1", "fix it"));
        await main.whenCalls(2);
        const answer = main.calls[1]!.text;
        assert.match(answer, workspaces === undefined ? /no workspaces/ : /not inside a git repository/, answer);
        assert.equal(await pivot.core.read({ kind: "ticket", ticketId: ticketIdOf(CONSOLE_SOURCE, "m1", 0) }), undefined, "no Ticket was made");
      } finally {
        await pivot.stop();
      }
    }
  } finally {
    done();
  }
});

test("a workspace that cannot be prepared leaves the Executor in its Ticket's directory, told why", OPTIONS, async () => {
  const { builtin, done } = inTemp();
  try {
    const ticketId = ticketIdOf(CONSOLE_SOURCE, "m1", 0);
    const { workspaces } = fakeWorkspaces({ fail: "branch pivot/x is already checked out elsewhere" });
    const telemetry = observedTelemetry();
    const pivot = await startPivot({ main: mainWithWorkspace({ path: "/src/repo" }), exec: execThatReportsPwd(), builtin, env: workDirEnv, telemetry, messengerless: true, workspaces });
    try {
      await pivot.core.receive(consoleTrigger("m1", "fix it"));
      await telemetry.waitFor(async () => (await pivot.core.read({ kind: "ticket", ticketId }))?.outcome !== undefined, "the Ticket's result");
      assert.equal((await pivot.core.read({ kind: "ticket", ticketId }))?.outcome?.evidence, join(builtin.workRoot, ticketId));
      assert.match((await pivot.probe.executorPrompt(ticketId)) ?? "", /could not be made: branch pivot\/x is already checked out elsewhere/);
    } finally {
      await pivot.stop();
    }
  } finally {
    done();
  }
});

// The worktree is made before the start commit: a crash between the two makes it again on reopen (the host reuses what is
// there), and the conversation the reopen creates starts in it.
test("a crash between preparing the workspace and the start commit prepares it again and starts there", OPTIONS, async () => {
  const { builtin, done } = inTemp();
  try {
    const { workspaces, calls } = fakeWorkspaces();
    const storage = new MemoryStorage();
    const crash = crashAt("ticket.before-start-commit");
    const main = () => mainWithWorkspace({ path: "/src/repo" });
    const first = await startPivot({ main: main(), exec: execThatReportsPwd(), builtin, env: workDirEnv, storage: crash.wrap(storage), testHooks: crash.hooks, workspaces });
    const trigger = await first.messenger.emit({ text: "fix it", addressed: true });
    const ticketId = ticketIdOf(SOURCE, trigger.triggerId, 0);
    await fell(first, crash);
    assert.equal(calls.prepare.length, 1);

    const telemetry = observedTelemetry();
    const second = await startPivot({ main: main(), exec: execThatReportsPwd(), builtin, env: workDirEnv, storage: shield(storage), telemetry, workspaces });
    try {
      await telemetry.waitFor(async () => (await second.core.read({ kind: "ticket", ticketId }))?.outcome !== undefined, "the Ticket's result");
      assert.equal(calls.prepare.length, 2, "Recovery ran the start phase again");
      assert.equal((await second.core.read({ kind: "ticket", ticketId }))?.outcome?.evidence, join(builtin.workRoot, ticketId, "repo"));
    } finally {
      await second.stop();
    }
  } finally {
    done();
  }
});

// A worktree that fails again for another reason: the Executor is told the new reason, not the one already fixed.
test("a worktree that fails again for another reason tells the resumed Executor the new reason", OPTIONS, async () => {
  const { builtin, done } = inTemp();
  try {
    let reason = "fetching origin failed: no credentials";
    const { workspaces } = fakeWorkspaces({ fail: () => reason });
    const exec = scripted((last, index) => {
      if (index % 3 === 0) return call("bash", { command: "pwd" });
      if (index % 3 === 1) return call("report", { state: "ready", text: "checked", evidence: last.text.trim() });
      return say("finished");
    });
    const telemetry = observedTelemetry();
    const storage = shield(new MemoryStorage());
    const first = await startPivot({ main: scripted(() => say("ok")), exec, builtin, env: workDirEnv, telemetry, storage, executorPromptSuffix: "# Context v1", workspaces });
    let ticketId: string;
    let startThread: string;
    let before: string;
    try {
      const trigger = await first.messenger.emit({ text: "start work", addressed: false });
      ({ ticketId, startThread } = await first.core.createTicket({ source: SOURCE, triggerId: trigger.triggerId, brief: "work", workspace: { path: "/src/repo" } }));
      await telemetry.waitFor(periodsSettled(first, ticketId, 1), "the first period");
      before = (await first.probe.executorPrompt(ticketId)) ?? "";
      assert.match(before, /no credentials/);
    } finally {
      await first.stop();
    }

    // Reopened with another instance context: only the reason changes, the rest stays as the conversation was created.
    reason = "branch pivot/x is already checked out elsewhere";
    const reopened = await startPivot({ main: scripted(() => say("ok")), exec, builtin, env: workDirEnv, telemetry, storage, executorPromptSuffix: "# Context v2", workspaces });
    try {
      const follow = await post(reopened, startThread, "the credentials are fixed, go on");
      await reopened.core.deliver(deliverInput(ticketId, follow));
      await telemetry.waitFor(periodsSettled(reopened, ticketId, 2), "the resumed period");
      const prompt = (await reopened.probe.executorPrompt(ticketId)) ?? "";
      assert.equal(prompt, before.replace("fetching origin failed: no credentials", reason), "only the reason was swapped");
    } finally {
      await reopened.stop();
    }
  } finally {
    done();
  }
});

// The same words quoted above (in the profile) or below (in the instance context) are never taken for the failure line.
test("only the failure line the core placed after the work-directory line is swapped", () => {
  const failed = workspaceFailedText("/src/repo", "old reason");
  const quoted = `A note quoting: ${workspaceFailedText("/src/repo", "quoted")}`;
  const prompt = [quoted, workDirText("/t/1"), failed, quoted].reduce(appendPrompt);
  const next = workspaceFailedText("/src/repo", "new reason");
  assert.equal(replaceWorkspaceFailed(prompt, "/t/1", "/src/repo", next), [quoted, workDirText("/t/1"), next, quoted].reduce(appendPrompt));
  assert.equal(replaceWorkspaceFailed([quoted, workDirText("/t/1"), "# Context", quoted].reduce(appendPrompt), "/t/1", "/src/repo", next), undefined, "no line of its own: nothing is swapped");
});

// The cause of a failed worktree (a fetch without credentials, say) gets fixed while the Ticket waits; the next period
// makes the worktree and moves the same conversation into it, instead of leaving it in the Ticket's directory for good.
test("a worktree that could not be made is made with the next period, and the conversation moves into it", OPTIONS, async () => {
  const { builtin, done } = inTemp();
  try {
    const { workspaces, calls } = fakeWorkspaces({ failures: 1 });
    const exec = scripted((last, index) => {
      if (index % 3 === 0) return call("bash", { command: "pwd" });
      if (index % 3 === 1) return call("report", { state: "ready", text: "checked", evidence: last.text.trim() });
      return say("finished");
    });
    const telemetry = observedTelemetry();
    const pivot = await startPivot({ main: scripted(() => say("ok")), exec, builtin, env: workDirEnv, telemetry, workspaces });
    try {
      const trigger = await pivot.messenger.emit({ text: "start work", addressed: false });
      const { ticketId, startThread } = await pivot.core.createTicket({ source: SOURCE, triggerId: trigger.triggerId, brief: "work", workspace: { path: "/src/repo" } });
      await telemetry.waitFor(periodsSettled(pivot, ticketId, 1), "the first period");
      assert.equal((await pivot.core.read({ kind: "ticket", ticketId }))?.outcome?.evidence, join(builtin.workRoot, ticketId));

      const follow = await post(pivot, startThread, "the credentials are fixed, go on");
      await pivot.core.deliver(deliverInput(ticketId, follow));
      await telemetry.waitFor(periodsSettled(pivot, ticketId, 2), "the resumed period");
      assert.equal(calls.prepare.length, 2);
      assert.equal((await pivot.core.read({ kind: "ticket", ticketId }))?.outcome?.evidence, join(builtin.workRoot, ticketId, "repo"), "the shell now starts in the worktree");
      assert.match((await pivot.probe.executorPrompt(ticketId)) ?? "", /This directory is a git worktree of \/src\/repo/);
    } finally {
      await pivot.stop();
    }
  } finally {
    done();
  }
});

// The failure line sends the Executor to a `blocked` Report, and a blocked Report leaves the period open: the person's next
// message is a live delivery into that period, so no start phase runs again to make the worktree. The delivery is where
// the card's promise is kept, and it moves the same conversation into the worktree.
test("a blocked Ticket whose worktree could not be made gets it with the person's next message", OPTIONS, async () => {
  const { builtin, done } = inTemp();
  try {
    const { workspaces, calls } = fakeWorkspaces({ failures: 1 });
    const exec = scripted((last, index) => {
      if (index === 0) return call("report", { state: "blocked", text: "the worktree could not be made: fetching origin failed: no credentials" });
      if (index === 1) return say("blocked: waiting for the person to fix the fetch");
      if (index === 2) return call("bash", { command: "pwd" });
      if (index === 3) return call("report", { state: "ready", text: "checked", evidence: last.text.trim() });
      return say("finished");
    });
    const telemetry = observedTelemetry();
    const pivot = await startPivot({ main: scripted(() => say("ok")), exec, builtin, env: workDirEnv, telemetry, workspaces });
    try {
      const trigger = await pivot.messenger.emit({ text: "start work", addressed: false });
      const { ticketId, startThread } = await pivot.core.createTicket({ source: SOURCE, triggerId: trigger.triggerId, brief: "work", workspace: { path: "/src/repo" } });
      await quiesce(pivot);
      assert.equal((await pivot.core.read({ kind: "ticket", ticketId }))?.status, "blocked", "the Executor blocked on the failed worktree");
      assert.equal((await pivot.core.read({ kind: "ticket", ticketId }))?.workingDir, join(builtin.workRoot, ticketId), "the record names the folder the blocked Executor is in");
      assert.equal(calls.prepare.length, 1);
      assert.equal((await pivot.probe.periods(ticketId)).length, 1, "a blocked Report leaves the period open");

      const follow = await post(pivot, startThread, "the credentials are fixed, go on");
      await pivot.core.deliver(deliverInput(ticketId, follow));
      await telemetry.waitFor(async () => (await pivot.core.read({ kind: "ticket", ticketId }))?.outcome !== undefined, "the Ticket's result");
      assert.equal(calls.prepare.length, 2, "the person's message made the worktree");
      assert.equal((await pivot.core.read({ kind: "ticket", ticketId }))?.outcome?.evidence, join(builtin.workRoot, ticketId, "repo"), "the shell starts in the worktree");
      assert.equal((await pivot.core.read({ kind: "ticket", ticketId }))?.workingDir, join(builtin.workRoot, ticketId, "repo"), "the record follows the repaired worktree, so a file card reads the right folder");
      assert.match((await pivot.probe.executorPrompt(ticketId)) ?? "", /This directory is a git worktree of \/src\/repo/);
      assert.equal((await pivot.probe.periods(ticketId)).length, 1, "the same period: no Resume was needed");
    } finally {
      await pivot.stop();
    }
  } finally {
    done();
  }
});

// The delivery is committed before the place is retried, and Recovery replays a committed delivery after a restart. A
// restart between the two must still move the Executor before the message reaches it, or the message lands in the
// Ticket's directory with the failure line still in the prompt.
test("a restart between recording the follow-up and moving into the worktree still moves the Executor into it", OPTIONS, async () => {
  const { builtin, done } = inTemp();
  try {
    const { workspaces, calls } = fakeWorkspaces({ failures: 1 });
    let asked = false;
    const exec = () =>
      scripted((last) => {
        if (last.role === "user" && last.text.includes(FOLLOW_MARKER)) {
          asked = true;
          return call("bash", { command: "pwd" });
        }
        if (asked && last.role === "toolResult") return call("report", { state: "ready", text: "checked", evidence: last.text.trim() });
        if (last.role === "user") return call("report", { state: "blocked", text: "the worktree could not be made: fetching origin failed: no credentials" });
        return say("waiting for the person");
      });
    const storage = new MemoryStorage();
    const crash = crashAt("deliver.after-commit");
    const first = await startPivot({ main: scripted(() => say("ok")), exec: exec(), builtin, env: workDirEnv, storage: crash.wrap(storage), testHooks: crash.hooks, workspaces });
    const trigger = await first.messenger.emit({ text: "start work", addressed: false });
    const { ticketId, startThread } = await first.core.createTicket({ source: SOURCE, triggerId: trigger.triggerId, brief: "work", workspace: { path: "/src/repo" } });
    await quiesce(first);
    assert.equal((await first.core.read({ kind: "ticket", ticketId }))?.status, "blocked");
    assert.equal(calls.prepare.length, 1, "the worktree could not be made before the crash");

    // The follow-up is delivered and recorded, then the process dies before the place is tried.
    const follow = await post(first, startThread, "the credentials are fixed, go on");
    void first.core.deliver(deliverInput(ticketId, follow)).catch(() => undefined);
    await fell(first, crash);
    assert.equal(calls.prepare.length, 1, "the crash came before the worktree was tried again");

    const telemetry = observedTelemetry();
    const reopened = await startPivot({ main: scripted(() => say("ok")), exec: exec(), builtin, env: workDirEnv, storage: shield(storage), telemetry, workspaces });
    try {
      await telemetry.waitFor(async () => (await reopened.core.read({ kind: "ticket", ticketId }))?.outcome !== undefined, "the Ticket's result");
      assert.equal(calls.prepare.length, 2, "Recovery's replay made the worktree before the message reached the Executor");
      assert.equal((await reopened.core.read({ kind: "ticket", ticketId }))?.outcome?.evidence, join(builtin.workRoot, ticketId, "repo"), "the message was answered in the worktree");
      assert.equal((await reopened.core.read({ kind: "ticket", ticketId }))?.workingDir, join(builtin.workRoot, ticketId, "repo"), "the record moved with the replayed delivery");
      assert.match((await reopened.probe.executorPrompt(ticketId)) ?? "", /This directory is a git worktree of \/src\/repo/);
      assert.equal((await reopened.probe.periods(ticketId)).length, 1, "the same period throughout");
    } finally {
      await reopened.stop();
    }
  } finally {
    done();
  }
});
