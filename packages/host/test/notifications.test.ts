import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { definePivotExtensionFacet } from "@pivot/extension-api/chord";
import { createFakeExecutor, createFakeHostServices, createFakeMessenger, waitUntil } from "@pivot/extension-api/testing";
import { notifications } from "@pivot/extension-notify";
import { startPivotHost } from "../src/assemble.ts";
import { openSqliteStorage } from "../src/storage.ts";
import { call, fauxModels, parseTrigger, say, scripted } from "./kit.ts";

test("committed reports reach one device adapter across reload and SQLite reopen", { timeout: 15000 }, async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "notify-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  let messenger = createFakeMessenger();
  let executor = createFakeExecutor();
  const paths: string[] = [];
  const titles: string[] = [];
  for (const generation of ["on", "off", "again"]) {
    const main = scripted((last) => {
      const trigger = parseTrigger(last.text);
      return trigger ? call("create_ticket", { triggerRef: trigger.ref, brief: "check notifications" }) : say("");
    });
    const extensionSet = () => {
      const triggerApi = notifications({}, createFakeHostServices(), {
        async desktop() { assert.fail(); },
        async broadcast(_store, message) {
          const banner = JSON.parse(message);
          paths.push(banner.path);
          titles.push(banner.title);
        },
      }).trigger!;
      const off = generation === "off";
      return {
        extensions: [
          { name: "@pivot/test-messenger", facet: definePivotExtensionFacet(messenger, { entryId: messenger.name }) },
          { name: "@pivot/test-executor", facet: definePivotExtensionFacet(executor, { entryId: executor.name }) },
          ...(off ? [] : [{ name: "@pivot/test-observer", facet: definePivotExtensionFacet({ kind: "surface", name: "notifications", triggerApi }, { entryId: "notifications" }) }]),
        ],
        messengers: off ? [messenger.name] : [messenger.name, "notifications"],
        executors: { test: { extension: executor.name } },
      };
    };
    let started = Promise.withResolvers<string>();
    const host = await startPivotHost({
      ...fauxModels(main), ...extensionSet(), defaultExecutor: "test",
      openStorage: () => openSqliteStorage(join(dir, "state.sqlite")),
      onEvent(event) { if (event.kind === "ticket-opened") started.resolve(event.ticketId); },
    });
    try {
      await host.reloadExtensions(extensionSet());
      const core = host.current()!.core;
      for (const state of generation === "on" ? ["progress", "blocked", "ready", "failed"] as const : ["ready"] as const) {
        started = Promise.withResolvers<string>();
        await messenger.emit({ text: `new ${generation} ${state}` });
        const ticketId = await started.promise;
        await waitUntil(() => executor.started.some((assignment) => assignment.ticketId === ticketId), "executor start");
        const input = { ticketId, state, text: "result", evidence: "checked", ...(["progress", "blocked"].includes(state) ? { question: "confirm?" } : {}) };
        assert.equal((await core.report(input)).result, "accepted");
        assert.equal((await core.report(input)).result, "ignored");
        await host.reloadExtensions(extensionSet());
        if (generation !== "off") assert.equal(paths.at(-1), input.question ? `#/ticket/${ticketId}` : `#/report/${ticketId}/1`);
      }
      assert.equal(paths.length, generation === "again" ? 5 : 4);
      assert.deepEqual(titles.slice(0, 4), ["Pivot · 새 질문 · T-1", "Pivot · 답변 대기 · T-2", "Pivot · 작업 완료 · T-3", "Pivot · 작업 실패 · T-4"]);
    } finally {
      await host.close();
    }
    messenger = messenger.restart();
    executor = executor.restart();
  }
});
