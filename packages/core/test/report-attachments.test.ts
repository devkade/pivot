// Report admission for file pictures: a new Report's attachment must resolve inside the Ticket's folder before the
// Report is accepted, while a stored Report keeps its text and pictures even when the file later disappears.
import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import type { ExecutorExtension } from "@pivot/extension-api";
import { createFakeExecutor } from "@pivot/extension-api/testing";
import { CoreError } from "../src/errors.ts";
import { observedTelemetry, say, scripted, SOURCE, whenAssigned, withPivot } from "./kit.ts";

const OPTIONS = { timeout: 30_000 };
const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=", "base64");
const invalid = (pattern: RegExp) => (error: unknown): boolean => {
  assert.ok(error instanceof CoreError);
  assert.equal(error.code, "invalid_input");
  assert.match(error.message, pattern);
  return true;
};
const fileBody = (path: string) => [{ title: "화면", summary: "이 화면은 첨부한 그림이 무엇을 보여 주는지 적었습니다.", visuals: [{ kind: "picture" as const, picture: { type: "file" as const, path, kind: "image" as const } }] }];

test("a new Report accepts an existing attachment inside the Ticket folder and refuses a missing or escaping path", OPTIONS, async () => {
  const dir = await mkdtemp(join(tmpdir(), "pivot-report-files-"));
  try {
    const builtin = { workRoot: join(dir, "work"), agentHome: join(dir, "home") };
    const main = scripted(() => say("ok"));
    const telemetry = observedTelemetry();
    await withPivot({ main, executor: createFakeExecutor(), builtin, telemetry }, async (pivot) => {
      const trigger = await pivot.messenger.emit({ text: "attach", addressed: false });
      const { ticketId } = await pivot.core.createTicket({ source: SOURCE, triggerId: trigger.triggerId, brief: "attach" });
      await whenAssigned(pivot, telemetry, ticketId);
      const ticketDir = join(builtin.workRoot, ticketId);
      await mkdir(join(ticketDir, "shots"), { recursive: true });
      await writeFile(join(ticketDir, "shots", "shot.png"), PNG);
      await writeFile(join(dir, "outside.png"), PNG);
      await writeFile(join(builtin.workRoot, "other-ticket.png"), PNG);
      await symlink(join(dir, "outside.png"), join(ticketDir, "escape.png"));
      await symlink(join(builtin.workRoot, "other-ticket.png"), join(ticketDir, "sibling.png"));

      assert.partialDeepStrictEqual(
        await pivot.core.report({ ticketId, state: "progress", text: "with the screen", body: fileBody("shots/shot.png") }),
        { result: "accepted", stage: "open" },
      );
      await assert.rejects(pivot.core.report({ ticketId, state: "progress", text: "missing", body: fileBody("shots/missing.png") }), invalid(/no file shots\/missing\.png in this Ticket's folder/));
      await assert.rejects(pivot.core.report({ ticketId, state: "progress", text: "climb", body: fileBody("../outside.png") }), invalid(/inside/));
      await assert.rejects(pivot.core.report({ ticketId, state: "progress", text: "absolute", body: fileBody(join(dir, "outside.png")) }), invalid(/relative/));
      await assert.rejects(pivot.core.report({ ticketId, state: "progress", text: "escape", body: fileBody("escape.png") }), invalid(/leave the Ticket's folder/));
      await assert.rejects(pivot.core.report({ ticketId, state: "progress", text: "sibling", body: fileBody("sibling.png") }), invalid(/leave the Ticket's folder/));
      await assert.rejects(pivot.core.report({ ticketId, state: "progress", text: "old-style slot", parts: { picture: { type: "file", path: "shots/missing.png", kind: "image" } } }), invalid(/no file/));
      await assert.rejects(pivot.core.report({ ticketId, state: "progress", text: "bad interview", interview: { questions: [{ text: "Which?", options: [{ key: "a", label: "A", result: "a", preview: { type: "file", path: "shots/missing.png", kind: "image" } }, { key: "b", label: "B", result: "b" }] }] } }), invalid(/no file/));

      const view = await pivot.core.read({ kind: "ticket", ticketId });
      assert.equal(view?.latestReport?.seq, 1, "every refused attachment left the one accepted Report as latest");
      assert.equal(view?.ticketDir, ticketDir, "the Ticket view names the owner directory for the file route");
      assert.equal(view?.worktreeDir, undefined, "a Ticket without a workspace has no worktree root");
    });
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("a git Ticket's attachment resolves in the Ticket directory while the Executor works in its worktree", OPTIONS, async () => {
  const dir = await mkdtemp(join(tmpdir(), "pivot-report-git-files-"));
  try {
    const workRoot = join(dir, "work");
    const agentHome = join(dir, "home");
    const builtin = { workRoot, agentHome };
    const workspaces = {
      resolve: async () => ({ root: "/src/pivot", branch: "pivot/attach", base: null }),
      prepare: async (input: { workDir: string }) => {
        const cwd = join(input.workDir, "pivot");
        await mkdir(cwd, { recursive: true });
        return { cwd, base: "origin/dev", context: "" };
      },
    };
    const main = scripted(() => say("ok"));
    const executor: ExecutorExtension = {
      kind: "executor", name: "attachment-executor", description: "Holds the assignment while its Report is checked.",
      agentProfile: (assignment) => ({ extensions: [], prompt: "Wait for the Report.", workDir: join(workRoot, assignment.ticketId) }),
      async start() {},
      async deliver() {},
      async stop() {},
    };
    const telemetry = observedTelemetry();
    let now = Date.now();
    await withPivot({ main, exec: scripted(() => say("unused")), executor, builtin, workspaces, telemetry, now: () => (now += 180_000) }, async (pivot) => {
      const trigger = await pivot.messenger.emit({ text: "attach in git", addressed: false });
      const { ticketId } = await pivot.core.createTicket({ source: SOURCE, triggerId: trigger.triggerId, brief: "attach in git", workspace: { path: "/src/pivot" } });
      await whenAssigned(pivot, telemetry, ticketId);
      const ticketDir = join(workRoot, ticketId);
      const worktree = join(ticketDir, "pivot");
      await mkdir(join(ticketDir, "shots"), { recursive: true });
      await writeFile(join(ticketDir, "shots", "root.png"), PNG);
      await mkdir(join(worktree, ".scratch"), { recursive: true });
      await writeFile(join(worktree, ".scratch", "worktree.png"), PNG);

      const view = await pivot.core.read({ kind: "ticket", ticketId });
      assert.equal(view?.workingDir, worktree);
      assert.equal(view?.ticketDir, ticketDir);
      assert.equal(view?.worktreeDir, worktree);

      assert.partialDeepStrictEqual(
        await pivot.core.report({ ticketId, state: "progress", text: "from ticket dir", body: fileBody("shots/root.png") }),
        { result: "accepted", stage: "open" },
      );
      assert.partialDeepStrictEqual(
        await pivot.core.report({ ticketId, state: "progress", text: "from worktree legacy path", body: fileBody(".scratch/worktree.png") }),
        { result: "accepted", stage: "open" },
      );
      await assert.rejects(pivot.core.report({ ticketId, state: "progress", text: "missing", body: fileBody("shots/none.png") }), invalid(/no file/));
      // A stored Report still serves its text when the file was removed after acceptance.
      const viewAfter = await pivot.core.read({ kind: "ticket", ticketId });
      assert.equal(viewAfter?.latestReport?.text, "from worktree legacy path");
      await rm(join(worktree, ".scratch", "worktree.png"));
      const stored = await pivot.core.read({ kind: "ticket", ticketId });
      assert.equal(stored?.latestReport?.text, "from worktree legacy path");
    });
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
