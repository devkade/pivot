// The open view in the URL fragment (#146): what `formatViewHash` writes, `parseViewHash` reads back, and a fragment
// that names no view opens Main.

import assert from "node:assert/strict";
import { test } from "node:test";
import * as viewUrl from "../src/server/static/view-url.js";

type View = { readonly kind: "main" } | { readonly kind: "all" } | { readonly kind: "ticket"; readonly id: string };
const formatViewHash = viewUrl.formatViewHash as unknown as (view: View) => string;
const parseViewHash = viewUrl.parseViewHash as unknown as (hash: string) => View;
const documentTitle = viewUrl.documentTitle as unknown as (label: string, instance: string | undefined) => string;

test("each kind of view comes back from its own fragment", () => {
  const views: View[] = [{ kind: "main" }, { kind: "all" }, { kind: "ticket", id: "01JD6Z2K4W" }];
  assert.deepEqual(views.map(formatViewHash), ["#/main", "#/all", "#/ticket/01JD6Z2K4W"]);
  for (const view of views) assert.deepEqual(parseViewHash(formatViewHash(view)), view);
  assert.deepEqual(parseViewHash("/ticket/01JD6Z2K4W"), { kind: "ticket", id: "01JD6Z2K4W" }, "without the leading #");
});

test("a Ticket id with characters a fragment cannot hold as they are survives the round trip", () => {
  const id = "a b/c?d#e%f&g\u00e9\ud55c";
  const hash = formatViewHash({ kind: "ticket", id });
  assert.equal(hash.split("/").length, 3, `the id adds no path segment: ${hash}`);
  assert.ok(!hash.slice(1).includes("#"), `the id adds no second fragment: ${hash}`);
  assert.deepEqual(parseViewHash(hash), { kind: "ticket", id });
});

test("an empty or malformed fragment opens Main", () => {
  for (const hash of ["", "#", "#/", "#main", "#/nope", "#/main/extra", "#/ticket", "#/ticket/", "#/ticket/a/b", "#/ticket/%E0%A4%A"]) {
    assert.deepEqual(parseViewHash(hash), { kind: "main" }, JSON.stringify(hash));
  }
});

test("the document title names the view, then the instance, and cuts a long Ticket title", () => {
  assert.equal(documentTitle("Main", "dev"), "Main \u00b7 dev");
  const long = documentTitle("Write the critique of the CLI proposal asked for in the review request", "prod");
  assert.equal(long, `Write the critique of the CLI proposal\u2026 \u00b7 prod`);
  assert.ok([...long.split(" \u00b7 ")[0]!].length <= 40);
});
