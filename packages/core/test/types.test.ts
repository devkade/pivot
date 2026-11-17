import assert from "node:assert/strict";
import { test } from "node:test";
import { createFakeExecutor } from "@pivot/extension-api/testing";
import type { PivotCore, S1aCore } from "../src/index.ts";
import { say, scripted, withPivot } from "./kit.ts";

type OpenedCore = Awaited<ReturnType<PivotCore["open"]>>["core"];
const openedCoreIsS1aCore: OpenedCore extends S1aCore ? true : never = true;

test("createPivotCore(...).open(...).core is an S1aCore", { timeout: 30_000 }, async () => {
  assert.equal(openedCoreIsS1aCore, true);
  await withPivot({ main: scripted(() => say("ok")), executor: createFakeExecutor() }, async ({ core }) => {
    const entryPoints: (keyof S1aCore)[] = ["receive", "createTicket", "reply", "report", "read"];
    for (const name of entryPoints) assert.equal(typeof core[name], "function", name);
  });
});
