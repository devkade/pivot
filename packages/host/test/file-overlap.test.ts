// #694: warn when parallel Tickets change the same file, on an isolated host (temp SQLite, fake messenger, built-in
// Executor, real git workspaces) with scripted Tickets. Main's brief names the files a Ticket expects to change: the
// second create_ticket result warns about the first Ticket's branch, and an Executor about to merge gets the same
// warning from check_overlap. A Ticket changing another file gets neither.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { createModels } from "@earendil-works/pi-ai/models";
import { fauxAssistantMessage, fauxProvider, fauxText, fauxToolCall, type FauxResponseFactory } from "@earendil-works/pi-ai/providers/faux";
import { openNodeSqliteStorage } from "@earendil-works/pi-durable/storage/sqlite/node";
import type { PivotEvent } from "@pivot/core";
import { definePivotExtensionFacet } from "@pivot/extension-api/chord";
import { createFakeMessenger, within } from "@pivot/extension-api/testing";
import { startPivotHost } from "../src/assemble.ts";
import { gitWorkspaces } from "../src/workspace.ts";

const PROVIDER = "mock-provider";
const dir = realpathSync(mkdtempSync(join(tmpdir(), "pivot-overlap-host-")));
after(() => rmSync(dir, { recursive: true, force: true }));

for (const key of Object.keys(process.env)) if (key.startsWith("GIT_")) delete process.env[key];

const git = (cwd: string, ...args: string[]): string =>
  execFileSync("git", ["-C", cwd, "-c", "user.email=t@example.com", "-c", "user.name=t", ...args], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();

const textOf = (message: { readonly content: unknown }): string => {
  const content = message.content as string | { readonly type: string; readonly text?: string }[];
  return typeof content === "string" ? content : content.flatMap((part) => (part.type === "text" ? [part.text ?? ""] : [])).join("");
};
const lastOf = (message: { readonly role: string; readonly content: unknown }) => ({ role: message.role, text: textOf(message) });
const say = (text: string) => fauxAssistantMessage([fauxText(text)]);
const call = (name: string, args: Parameters<typeof fauxToolCall>[1]) => fauxAssistantMessage([fauxToolCall(name, args)], { stopReason: "toolUse" });
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

// A repository whose remote's default branch is dev, with a shared checkout Main names as the workspace.
function repoWorld(root: string) {
  const seed = join(root, "seed");
  const remote = join(root, "remote.git");
  const shared = join(root, "shared");
  mkdirSync(join(seed, "docs"), { recursive: true });
  writeFileSync(join(seed, "docs", "environments.md"), "environment guide\n");
  writeFileSync(join(seed, "CHANGELOG.md"), "changes\n");
  git(seed, "init", "-q", "-b", "dev");
  git(seed, "add", "-A");
  git(seed, "commit", "-qm", "one");
  execFileSync("git", ["clone", "-q", "--bare", seed, remote]);
  execFileSync("git", ["clone", "-q", remote, shared]);
  return { shared, remote, seed };
}

const REPORT = /^\[report ticket (\S+)\] state: \w+; reply in thread (\S+)\n(?:reportRef=\S+ threadKey=\S+\n)?([^\n]*)/;
const OPENED = /^(?:ticket \S+ created; its thread is (\S+);|\[ticket \S+ created from \S+; its thread is (\S+)\])/;

test("two scripted Tickets changing one file warn at create_ticket and again before the merge, and a disjoint Ticket warns about neither", { timeout: 60_000 }, async () => {
  const world = repoWorld(join(dir, "world"));
  const workRoot = join(dir, "work");
  const messenger = createFakeMessenger();
  const events: PivotEvent[] = [];
  const createResults = new Set<string>();
  const overlapAnswers: string[] = [];
  // The Executor of the Ticket being driven waits on this until the test has made its change in the worktree.
  let edit = deferred();
  const models = createModels();
  const faux = fauxProvider({ provider: PROVIDER, api: PROVIDER, models: [{ id: "main-1" }, { id: "exec-1" }] });
  models.setProvider(faux.provider);

  // Main opens one Ticket per trigger, its brief naming the file the work touches, and answers in the thread.
  const main: FauxResponseFactory = async (context) => {
    for (const message of context.messages) {
      if (message.role !== "toolResult") continue;
      const text = textOf(message);
      if (text.startsWith("ticket ")) createResults.add(text);
    }
    const last = lastOf(context.messages.at(-1)!);
    const report = REPORT.exec(last.text);
    if (report) return call("reply", { threadKey: report[2]!, text: report[3]! });
    const opened = OPENED.exec(last.text);
    if (opened) return call("reply", { threadKey: (opened[1] ?? opened[2])!, text: "started on it" });
    if (last.text.startsWith("[trigger ")) {
      const thread = / in thread (\S+)/.exec(last.text)?.[1] ?? "fake:channel";
      const body = last.text.trimEnd().split("\n").at(-1) ?? "";
      if (/change (\S+) in the repository/.test(body)) {
        return call("create_ticket", { triggerRef: /^\[trigger (\S+)\]/.exec(last.text)?.[1] ?? "", brief: body, workspace: { path: world.shared } });
      }
      return call("reply", { threadKey: thread, text: `answer to ${body}` });
    }
    return say("");
  };

  // Each Executor waits for its Ticket's change, asks `check_overlap` as it would just before merging, and waits on a
  // person so the Ticket stays open for the next one to compare against.
  const exec: FauxResponseFactory = async (context) => {
    const last = lastOf(context.messages.at(-1)!);
    if (last.role === "toolResult") {
      if (last.text.startsWith("report ")) return say("finished");
      overlapAnswers.push(last.text);
      return call("report", { state: "blocked", text: "waiting on a person", question: "Which file?" });
    }
    await edit.promise;
    return call("check_overlap", {});
  };
  // One provider answers both roles; the model id says which script replies.
  faux.setResponses(
    Array.from({ length: 400 }, () => (async (context, options, state, model) => (model.id === "exec-1" ? exec : main)(context, options, state, model)) as FauxResponseFactory),
  );

  const host = await startPivotHost({
    models,
    mainModel: { provider: PROVIDER, modelId: "main-1" },
    executorModel: { provider: PROVIDER, modelId: "exec-1" },
    openStorage: () => openNodeSqliteStorage(join(dir, "pivot.sqlite")),
    extensions: [{ name: "@pivot/test-messenger", facet: definePivotExtensionFacet(messenger, { entryId: messenger.name }) }],
    messengers: [messenger.name],
    workspaces: gitWorkspaces({ agentDir: join(dir, "agent"), gh: async () => ({ ok: true, output: "[]" }) }),
    builtinExecutor: { workRoot, agentHome: join(dir, "home") },
    onEvent: (event) => events.push(event),
  });
  const opened = (): string[] => events.flatMap((event) => (event.kind === "ticket-opened" ? [event.ticketId] : []));
  const until = (check: () => boolean, what: string) =>
    within(
      (async () => {
        while (!check()) await sleep(20);
      })(),
      what,
    );

  // One Ticket whose Executor changes `file` in its own worktree of the repository.
  const run = async (index: number, file: string) => {
    edit = deferred();
    await messenger.emit({ text: `change ${file} in the repository` });
    await until(() => opened().length >= index, `Ticket ${index} to open`);
    const ticketId = opened()[index - 1]!;
    const worktree = join(workRoot, ticketId, "shared");
    await until(() => existsSync(join(worktree, file)), `Ticket ${index}'s worktree`);
    writeFileSync(join(worktree, file), `${file} changed by this Ticket\n`);
    edit.resolve();
    await within(
      (async () => {
        for (;;) {
          if ((await host.current()!.core.read({ kind: "ticket", ticketId }))?.questions.length) return;
          await sleep(20);
        }
      })(),
      `Ticket ${index} to wait on its question`,
    );
    return ticketId;
  };

  try {
    await run(1, "docs/environments.md");
    await run(2, "docs/environments.md");
    await run(3, "CHANGELOG.md");

    const results = [...createResults];
    assert.equal(results.length, 3, JSON.stringify(results));
    const [first, second, third] = results;
    assert.match(first!, /^ticket \S+ created; its thread is /, first);
    assert.doesNotMatch(first!, /warning:/, "nothing else is open yet");
    assert.ok(
      second!.includes(
        "\nwarning: other open work already changes files this brief names: docs/environments.md (T-1). A shared file is a warning, not a conflict; check with the other Ticket or pull request before editing.",
      ),
      second,
    );
    assert.match(second!, /^ticket \S+ created; its thread is /, "the warning never blocks the Ticket");
    assert.doesNotMatch(third!, /warning:/, "a Ticket changing another file gets no warning");

    assert.ok(
      overlapAnswers.includes(
        "warning: other open work changes files this Ticket also changes: docs/environments.md (T-1). A shared file is a warning, not a conflict; review the other change before merging.",
      ),
      JSON.stringify(overlapAnswers),
    );
    assert.ok(
      overlapAnswers.includes("no shared files: this Ticket changes 1 file(s), none of them changed by another open Ticket or pull request"),
      JSON.stringify(overlapAnswers),
    );
    assert.ok(overlapAnswers.length >= 3, JSON.stringify(overlapAnswers));
  } finally {
    await host.close();
  }
});
