import assert from "node:assert/strict";
import { test } from "node:test";
import fc from "fast-check";
import { parseArgs, prettyArgs, toolSummary } from "../src/state/tools.ts";

test("progress tool summaries read new text and stored step arguments", () => {
  assert.equal(toolSummary("progress", JSON.stringify({ text: "Found an old reader; keep it." })), "Found an old reader; keep it.");
  assert.equal(toolSummary("progress", JSON.stringify({ step: "reading the old file" })), "reading the old file");
});

const scalar = fc.oneof(
  fc.string({ unit: fc.constantFrom("a", "\"", "\n", " ", "한", "🧪"), maxLength: 12 }),
  fc.integer({ min: -10_000, max: 10_000 }),
  fc.boolean(),
);

test("78b21c52: cut tool arguments retain complete flat fields without pretty-printing the fragment", () => {
  const fields = fc.array(scalar, { minLength: 1, maxLength: 8 });
  fc.assert(fc.property(fields, (values) => {
    const pairs = values.map((value, index) => [`field_${index}`, value] as const);
    const members = pairs.map(([key, value]) => `${JSON.stringify(key)}: ${JSON.stringify(value)}`);
    const raw = `{${members.join(", ")}}`;
    assert.deepEqual(parseArgs(raw).values, Object.fromEntries(pairs));
    assert.equal(prettyArgs(raw).pretty, true);

    for (let cut = 0; cut < raw.length; cut += 1) {
      const fragment = `${raw.slice(0, cut)}...`;
      const recovered = parseArgs(fragment).values;
      let end = 1;
      for (const [index, [key, value]] of pairs.entries()) {
        end += members[index]!.length;
        if (cut >= end + (typeof value === "number" ? 1 : 0)) {
          assert.equal(recovered?.[key], value, `${key} in ${fragment}`);
        }
        end += 2;
      }
      assert.deepEqual(prettyArgs(fragment), { text: fragment, truncated: true, pretty: false });
    }
  }), { seed: 78, examples: [[["keep me", 1]]] });
});
