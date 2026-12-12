// Markdown attachments are documents with their own console route, never Report body blocks.
import assert from "node:assert/strict";
import { test } from "node:test";
import { savedChoices } from "../src/state/actions/index.ts";
import { conversationsOf, entriesOfView, partialsOfView, titleOf } from "../src/state/actions/selectors.ts";
import { formatRoute, parseRoute } from "../src/state/route.ts";
import { initialState, viewKey, viewOfKey } from "../src/state/store.ts";
import type { View } from "../src/state/types.ts";

test("a document route keeps the Ticket and encoded path separate", () => {
  assert.deepEqual(parseRoute("#/document/T1/docs%2Frig%20%231.md"), { kind: "document", ticketId: "T1", path: "docs/rig #1.md" });
  for (const hash of ["#/document/T1/", "#/document//file.md", "#/document/T1/%E0%A4%A"]) assert.equal(parseRoute(hash), undefined);
});

test("document identities and saved tabs preserve unusual Ticket and path characters", () => {
  const view: View = { kind: "document", ticketId: "T:1 /", path: "docs/rig #1:%.md" };
  assert.deepEqual(parseRoute(formatRoute(view)), view);
  assert.deepEqual(viewOfKey(viewKey(view)), view);
  // A document that was open comes back as its own tab, read through the legacy migration of the keys that named it.
  const stored = JSON.stringify([formatRoute(view)]);
  const layout = savedChoices({ getItem: (key) => key === "pivot.tabs" ? stored : null }).layout;
  assert.deepEqual(layout?.areas.center.tabs, [view, { kind: "main" }], "the saved tab, and Main's tab after it");
  assert.equal(titleOf(initialState(), view), "rig #1:%.md");
});

test("documents have no conversation, streaming answer or agent subscription", () => {
  const view: View = { kind: "document", ticketId: "T1", path: "docs/rig.md" };
  const state = initialState();
  assert.deepEqual(conversationsOf(state, view), []);
  assert.deepEqual(entriesOfView(state, view), []);
  assert.deepEqual(partialsOfView(state, view), []);
  assert.equal(state.conversations.size, 0);
});
