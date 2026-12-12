// Attachment paths must remain distinct when their tabs name the shared body panel for assistive technology, and the two
// areas' bars must never share an id: a Document is named by its area as well as by its punctuation.
import assert from "node:assert/strict";
import { after, test } from "node:test";
import type * as TabsModule from "../src/parts/tab-bar.tsx";
import { closeLoader, load } from "./tree.ts";

const tabs = await load<typeof TabsModule>("parts/tab-bar.tsx");
after(closeLoader);

test("document tab DOM ids preserve punctuation and encoded-path distinctions", () => {
  const paths = ["a.b.md", "a_b.md", "a%b.md", "a_25b.md", "a/b.md", "a%2Fb.md", "한글.md"];
  const ids = paths.map((path) => tabs.tabId("center", { kind: "document", ticketId: "T1", path }));
  assert.equal(new Set(ids).size, paths.length);
  assert.ok(ids.every((id) => !/\s/.test(id)), "DOM ids cannot contain whitespace");
  assert.notEqual(tabs.tabId("center", { kind: "document", ticketId: "T:1", path: "a.md" }), tabs.tabId("center", { kind: "document", ticketId: "T_1", path: "a.md" }));
  assert.equal(tabs.tabId("center", { kind: "main" }), "tab-center-main", "the area is part of the id");
  assert.equal(tabs.tabId("center", { kind: "ticket", id: "T1" }), "tab-center-ticket_T1");
});

test("the same view in the two areas is two ids and two panels, so neither bar's tab names the other's body", () => {
  const view = { kind: "ticket", id: "T1" } as const;
  assert.notEqual(tabs.tabId("center", view), tabs.tabId("right", view));
  assert.notEqual(tabs.panelId("center"), tabs.panelId("right"));
  assert.equal(tabs.panelId("center"), tabs.BODY_PANEL_ID, "the centre keeps the panel id the older tests and links use");
});
