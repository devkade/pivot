// Markdown attachments are documents with their own console route, never Report body blocks.
import assert from "node:assert/strict";
import { test } from "node:test";
import { parseRoute } from "../src/state/route.ts";

test("a document route keeps the Ticket and encoded path separate", () => {
  assert.deepEqual(parseRoute("#/document/T1/docs%2Frig%20%231.md"), { kind: "document", ticketId: "T1", path: "docs/rig #1.md" });
  for (const hash of ["#/document/T1/", "#/document//file.md", "#/document/T1/%E0%A4%A"]) assert.equal(parseRoute(hash), undefined);
});
