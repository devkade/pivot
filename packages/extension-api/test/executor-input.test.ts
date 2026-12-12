import assert from "node:assert/strict";
import { test } from "node:test";
import type { ExecutorExtension } from "../src/index.ts";
import { inputText } from "../src/index.ts";

// This old handler must fail the next extension build instead of accepting parts and throwing at runtime.
// @ts-expect-error A string-only delivery handler does not implement the parts-capable contract.
const oldDelivery: ExecutorExtension["deliver"] = async (_ticketId: string, input: string) => { input.trim(); };
void oldDelivery;

test("inputText leaves strings byte-identical and joins only text parts without adding spacing", () => {
  assert.equal(inputText("  original\n\nwords  "), "  original\n\nwords  ");
  assert.equal(inputText([{ type: "text", text: "first\n" }, { type: "image", data: "AA==", mimeType: "image/png" }, { type: "text", text: "second" }]), "first\nsecond");
  assert.equal(inputText([{ type: "image", data: "AA==", mimeType: "image/png" }]), "");
});
