import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { matches, pathsIn, sharedFiles } from "../src/file-overlap.ts";
import type { Workspaces } from "../src/options.ts";
import { call, consoleTrigger, parseTrigger, quiesce, say, scripted, startPivot, type Scripted } from "./kit.ts";

const OPTIONS = { timeout: 60_000 };

// #694: the files a brief names and the files a branch changes are compared by path, directory and glob. A shared path
// is a warning, never a conflict.
test("pathsIn reads the paths a brief names and leaves prose and versions alone", () => {
  const brief = [
    "Implement `packages/core/src/file-overlap.ts` and change packages/core/src/tools.ts, docs/environments.md.",
    "Also the schedule glob extensions/schedule/** and the bare tools.ts; not e.g. v1.2 or https://example.com/a.ts or 2/3.",
    "See `packages/core/src/tools.ts` again: one entry per path, in the order they appear.",
  ].join("\n");
  assert.deepEqual(pathsIn(brief), [
    "packages/core/src/file-overlap.ts",
    "packages/core/src/tools.ts",
    "docs/environments.md",
    "extensions/schedule/**",
    "tools.ts",
  ]);
});

test("matches holds a path, a directory, a glob and a bare file name, and nothing else", () => {
  assert.ok(matches("packages/core/src/tools.ts", "packages/core/src/tools.ts"));
  assert.ok(matches("packages/core/src", "packages/core/src/tools.ts"), "a directory holds the files under it");
  assert.ok(matches("packages/core/src/", "packages/core/src/tools.ts"), "a trailing slash names the same directory");
  assert.ok(matches("extensions/schedule/**", "extensions/schedule/src/index.ts"));
  assert.ok(matches("extensions/schedule/**", "extensions/schedule/SKILL.md"));
  assert.ok(matches("packages/*/src/tools.ts", "packages/core/src/tools.ts"), "one star stays inside a segment");
  assert.ok(matches("tools.ts", "packages/core/src/tools.ts"), "a bare name is matched by its last segment");
  assert.ok(matches("./docs/environments.md", "docs/environments.md"));
  assert.ok(!matches("packages/core/src/tools.ts", "packages/core/src/tools.tsx"));
  assert.ok(!matches("tools.ts", "packages/core/src/mytools.ts"));
  assert.ok(!matches("packages/*/src/tools.ts", "packages/core/src/deep/tools.ts"));
  assert.ok(!matches("", "packages/core/src/tools.ts"));
});

test("sharedFiles lists each shared file once with every other Ticket and pull request that changes it", () => {
  const others = [
    { name: "T-375", files: ["packages/console/src/view.ts", "docs/environments.md"] },
    { name: "T-376", files: ["docs/environments.md"] },
    { name: "PR #728", files: ["extensions/emphasis/src/index.ts"] },
    { name: "T-377", files: ["packages/core/src/tools.ts"] },
  ];
  assert.deepEqual(sharedFiles(["docs/environments.md", "extensions/emphasis/**", "packages/core/src/tools.ts"], others), [
    { file: "docs/environments.md", work: ["T-375", "T-376"] },
    { file: "extensions/emphasis/src/index.ts", work: ["PR #728"] },
    { file: "packages/core/src/tools.ts", work: ["T-377"] },
  ]);
  assert.deepEqual(sharedFiles(["CHANGELOG.md"], others), [], "disjoint files share nothing");
});

// A stand-in for the host's git: each Ticket created in the test takes the next entry of `files`, by the order its
// workspace was resolved in.
function workspaceHost(files: readonly (readonly string[])[], pulls: readonly { readonly number: number; readonly branch: string; readonly files: readonly string[] }[] = []) {
  const branches: string[] = [];
  const asked: string[] = [];
  const workspaces: Workspaces = {
    async resolve(input) {
      const branch = input.branch ?? input.defaultBranch;
      branches.push(branch);
      return { root: input.path, branch, base: input.base ?? null };
    },
    async prepare(input) {
      const cwd = join(input.workDir, "repo");
      mkdirSync(cwd, { recursive: true });
      return { cwd, base: "origin/dev", context: "## Project rules\n(/src/repo/AGENTS.md)\n\n> repo rules" };
    },
    async changedFiles(input) {
      asked.push(input.branch);
      const index = branches.indexOf(input.branch);
      if (index < 0) return null;
      return { head: `head-${index}`, committed: files[index] ?? [], uncommitted: [] };
    },
    async openPulls() {
      return pulls.map((pull) => ({ number: pull.number, branch: pull.branch, files: pull.files }));
    },
  };
  return { workspaces, branches, asked };
}

// Every toolResult of Main's conversation, in order: the full history is the last conversation the scripted model saw.
function toolResults(main: Scripted): string[] {
  return (main.conversations.at(-1) ?? []).filter((message) => message.role === "toolResult").map((message) => message.text);
}

function inTemp() {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "pivot-overlap-")));
  return { builtin: { workRoot: join(dir, "work"), agentHome: join(dir, "home") }, done: () => rmSync(dir, { recursive: true, force: true }) };
}

// Main opens one Ticket per trigger, naming the files in the brief.
function mainNaming(briefs: Readonly<Record<string, string>>): Scripted {
  return scripted((last) => {
    if (last.role === "toolResult") return say("started");
    const trigger = parseTrigger(last.text);
    if (trigger === undefined) return say("ok");
    const id = trigger.ref.split(":").at(-1) ?? "";
    return call("create_ticket", { triggerRef: trigger.ref, brief: briefs[id] ?? "the work", slug: `work ${id}`, workspace: { path: "/src/repo" } });
  });
}

// An Executor that keeps its Ticket open (blocked on a question nobody answers here): it asks `tool` first when one is
// named, records what the tool answered, then reports blocked and ends its run.
function execBlocked(read: string[], tool?: string): Scripted {
  const blocked = () => call("report", { state: "blocked", text: "waiting on a person", question: "Which file?" });
  return scripted((last) => {
    if (last.role === "toolResult") {
      if (last.text.startsWith("report ")) return say("finished");
      read.push(last.text);
      return blocked();
    }
    return tool === undefined ? blocked() : call(tool, {});
  });
}

test("create_ticket warns when the brief names a file an open Ticket or pull request already changes, and never refuses", OPTIONS, async () => {
  const { builtin, done } = inTemp();
  const { workspaces, branches } = workspaceHost([["packages/core/src/tools.ts"]], [{ number: 728, branch: "pivot/emphasis", files: ["docs/environments.md"] }]);
  const main = mainNaming({
    m1: "change packages/core/src/tools.ts",
    m2: "change `packages/core/src/tools.ts` and docs/environments.md",
    m3: "change CHANGELOG.md only",
  });
  const pivot = await startPivot({ main, exec: execBlocked([]), builtin, messengerless: true, workspaces });
  try {
    await pivot.core.receive(consoleTrigger("m1", "do the first work"));
    await quiesce(pivot);
    const first = toolResults(main)[0] ?? "";
    assert.match(first, /^ticket \S+ created; its thread is /, "the first Ticket names no file another open Ticket changes");
    assert.doesNotMatch(first, /warning:/);

    await pivot.core.receive(consoleTrigger("m2", "do the second work"));
    await quiesce(pivot);
    const second = toolResults(main)[1] ?? "";
    assert.ok(
      second.includes(
        "\nwarning: other open work already changes files this brief names: docs/environments.md (PR #728); packages/core/src/tools.ts (T-1). A shared file is a warning, not a conflict; check with the other Ticket or pull request before editing.",
      ),
      second,
    );
    assert.match(second, /^ticket \S+ created; its thread is /, "the warning is beside the created Ticket: the call still made it");

    await pivot.core.receive(consoleTrigger("m3", "do the third work"));
    await quiesce(pivot);
    const third = toolResults(main)[2] ?? "";
    assert.match(third, /^ticket \S+ created; its thread is /, "disjoint files produce no warning");
    assert.doesNotMatch(third, /warning:/);
    assert.equal(branches.length, 3, "all three Tickets were created");
  } finally {
    await pivot.stop();
    done();
  }
});

test("check_overlap warns before a merge when another open Ticket changes a file this Ticket also changes", OPTIONS, async () => {
  const { builtin, done } = inTemp();
  const { workspaces } = workspaceHost([["packages/core/src/tools.ts"], ["packages/core/src/tools.ts"], ["CHANGELOG.md"]]);
  const main = mainNaming({
    m1: "change packages/core/src/tools.ts",
    m2: "change packages/core/src/tools.ts",
    m3: "change CHANGELOG.md",
  });
  const read: string[] = [];
  const pivot = await startPivot({ main, exec: execBlocked(read, "check_overlap"), builtin, messengerless: true, workspaces });
  try {
    for (const [id, text] of [["m1", "first work"], ["m2", "second work"], ["m3", "third work"]] as const) {
      await pivot.core.receive(consoleTrigger(id, text));
      await quiesce(pivot);
    }
    assert.equal(read.length, 3, "each Ticket's Executor asked once");
    assert.ok(
      read.includes(
        "warning: other open work changes files this Ticket also changes: packages/core/src/tools.ts (T-1). A shared file is a warning, not a conflict; review the other change before merging.",
      ),
      JSON.stringify(read),
    );
    assert.ok(read.includes("no shared files: this Ticket changes 1 file(s), none of them changed by another open Ticket or pull request"), JSON.stringify(read));
  } finally {
    await pivot.stop();
    done();
  }
});

test("creation and check_overlap disclose failed PR reads and keep local warnings", OPTIONS, async () => {
  const { builtin, done } = inTemp();
  const { workspaces } = workspaceHost([["src/local.ts"], ["src/local.ts"]]);
  const main = mainNaming({ m1: "change src/local.ts", m2: "change src/local.ts" });
  const read: string[] = [];
  const pivot = await startPivot({
    main, exec: execBlocked(read, "check_overlap"), builtin, messengerless: true,
    workspaces: { ...workspaces, async openPulls() { throw new Error("offline"); } },
  });
  try {
    for (const id of ["m1", "m2"]) {
      await pivot.core.receive(consoleTrigger(id, id));
      await quiesce(pivot);
    }
    const created = toolResults(main);
    assert.equal(created.length, 2);
    assert.equal(read.length, 2);
    for (const answer of [...read, ...created]) {
      assert.match(answer, /open pull requests could not be checked/);
      assert.doesNotMatch(answer, /no shared files/);
    }
    for (const answer of [created[1]!, read[1]!]) assert.match(answer, /src\/local\.ts \(T-1\)/);
  } finally {
    await pivot.stop();
    done();
  }
});

test("creation and check_overlap keep PR-only paths on a Ticket branch without duplicating shared paths", OPTIONS, async () => {
  const { builtin, done } = inTemp();
  const files = ["src/local.ts", "src/both.ts", "src/remote.ts"];
  const { workspaces, branches } = workspaceHost([["src/local.ts", "src/both.ts"], files]);
  const main = mainNaming({ m2: `change ${files.join(" and ")}` });
  const read: string[] = [];
  const pivot = await startPivot({
    main, exec: execBlocked(read, "check_overlap"), builtin, messengerless: true,
    workspaces: {
      ...workspaces,
      async openPulls() {
        return [
          { number: 728, branch: branches[0]!, files: ["src/both.ts", "src/remote.ts"] },
          { number: 729, branch: branches[1] ?? "other", files: ["src/remote.ts"] },
        ];
      },
    },
  });
  try {
    for (const id of ["m1", "m2"]) {
      await pivot.core.receive(consoleTrigger(id, id));
      await quiesce(pivot);
    }
    assert.match(read[0]!, /^no shared files/);
    for (const answer of [toolResults(main)[1]!, read[1]!]) {
      assert.doesNotMatch(answer, /PR #729/, "exclude the current Ticket's own PR");
      assert.ok(answer.includes("src/both.ts (T-1); src/local.ts (T-1); src/remote.ts (PR #728)"), answer);
    }
  } finally {
    await pivot.stop();
    done();
  }
});

test("check_overlap says a Ticket with no workspace changes no repository files", OPTIONS, async () => {
  const { builtin, done } = inTemp();
  const main = scripted((last) => {
    if (last.role === "toolResult") return say("started");
    const trigger = parseTrigger(last.text);
    return trigger === undefined ? say("ok") : call("create_ticket", { triggerRef: trigger.ref, brief: "plain work" });
  });
  const read: string[] = [];
  const pivot = await startPivot({ main, exec: execBlocked(read, "check_overlap"), builtin, messengerless: true });
  try {
    await pivot.core.receive(consoleTrigger("m1", "plain work"));
    await quiesce(pivot);
    assert.deepEqual(read, ["no workspace: this Ticket changes no repository files, so nothing can overlap"]);
  } finally {
    await pivot.stop();
    done();
  }
});

test("check_overlap says no host git when the Pivot reads no changed files", OPTIONS, async () => {
  const { builtin, done } = inTemp();
  const workspaces: Workspaces = {
    async resolve(input) {
      return { root: input.path, branch: input.branch ?? input.defaultBranch, base: null };
    },
    async prepare(input) {
      const cwd = join(input.workDir, "repo");
      mkdirSync(cwd, { recursive: true });
      return { cwd, base: "origin/dev", context: "rules" };
    },
  };
  const main = scripted((last) => {
    if (last.role === "toolResult") return say("started");
    const trigger = parseTrigger(last.text);
    return trigger === undefined ? say("ok") : call("create_ticket", { triggerRef: trigger.ref, brief: "change packages/core/src/tools.ts", workspace: { path: "/src/repo" } });
  });
  const read: string[] = [];
  const pivot = await startPivot({ main, exec: execBlocked(read, "check_overlap"), builtin, messengerless: true, workspaces });
  try {
    await pivot.core.receive(consoleTrigger("m1", "work in the repository"));
    await quiesce(pivot);
    assert.deepEqual(read, ["no host git: this Pivot reads no changed files, so nothing can be compared"]);
  } finally {
    await pivot.stop();
    done();
  }
});
