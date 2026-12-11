// Attachment paths must remain distinct when their tabs name the shared body panel for assistive technology.
import assert from "node:assert/strict";
import { after, test } from "node:test";
import type * as TabsModule from "../src/shells/desktop-tabs.tsx";
import { closeLoader, load } from "./tree.ts";

const tabs = await load<typeof TabsModule>("shells/desktop-tabs.tsx");
after(closeLoader);

test("document tab DOM ids preserve punctuation and encoded-path distinctions", () => {
  const paths = ["a.b.md", "a_b.md", "a%b.md", "a_25b.md", "a/b.md", "a%2Fb.md", "한글.md"];
  const ids = paths.map((path) => tabs.tabId({ kind: "document", ticketId: "T1", path }));
  assert.equal(new Set(ids).size, paths.length);
  assert.ok(ids.every((id) => !/\s/.test(id)), "DOM ids cannot contain whitespace");
  assert.notEqual(tabs.tabId({ kind: "document", ticketId: "T:1", path: "a.md" }), tabs.tabId({ kind: "document", ticketId: "T_1", path: "a.md" }));
  assert.equal(tabs.tabId({ kind: "main" }), "tab-main", "existing non-document ids stay unchanged");
  assert.equal(tabs.tabId({ kind: "ticket", id: "T1" }), "tab-ticket_T1");
});
