import assert from "node:assert/strict";
import { test } from "node:test";
import type { ExecutorExtension } from "../src/index.ts";
import { inputText } from "../src/index.ts";

// This old handler must fail the next extension build instead of accepting parts and throwing at runtime. The assertion
// below is the whole build guard: it stops compiling the day a string-only handler satisfies the parts-capable contract.
type AStringOnlyHandler = (ticketId: string, input: string) => Promise<void>;
type Refused<T extends false> = T;
const stringOnlyHandlerIsRefused: Refused<AStringOnlyHandler extends ExecutorExtension["deliver"] ? true : false> = false;
void stringOnlyHandlerIsRefused;

test("inputText leaves strings byte-identical and joins only text parts without adding spacing", () => {
  assert.equal(inputText("  original\n\nwords  "), "  original\n\nwords  ");
  assert.equal(inputText([{ type: "text", text: "first\n" }, { type: "image", data: "AA==", mimeType: "image/png" }, { type: "text", text: "second" }]), "first\nsecond");
  assert.equal(inputText([{ type: "image", data: "AA==", mimeType: "image/png" }]), "");
});
