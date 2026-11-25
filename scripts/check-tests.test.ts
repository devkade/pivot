import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { findTheater, type TheaterRule } from "./check-tests.ts";

const rulesOf = (src: string): TheaterRule[] => findTheater(src).map((hit) => hit.rule);

describe("constant-assert: an assertion that compares only constants", () => {
  it("flags literals on both sides, a bare truthy literal, and literal objects and arrays", () => {
    assert.deepEqual(rulesOf('assert.equal(1, 1);\nassert.ok(true, "reached");\nassert(1);\nassert.deepEqual({ a: [1, "x"] }, { a: [1, "x"] });\nassert.strict.equal("a", "a");\n'), [
      "constant-assert",
      "constant-assert",
      "constant-assert",
      "constant-assert",
      "constant-assert",
    ]);
  });

  it("flags a const holding a literal that only assertions read", () => {
    assert.deepEqual(rulesOf("const expected = 3;\nassert.equal(expected, 3);\n"), ["constant-assert"]);
  });

  it("passes a value the test computed, a const the code under test reads, a template with a substitution, and a throws check", () => {
    const src = [
      "assert.equal(value, 1);",
      "assert.ok(result.done);",
      "const n = 3;",
      "run(n);",
      "assert.equal(n, 3);",
      "assert.equal(`${id}`, 'x');",
      "assert.throws(() => parse('x'), /bad/);",
      "assert.equal(-1, offset);",
    ].join("\n");
    assert.deepEqual(rulesOf(src), []);
  });

  it("reports the line of the assertion", () => {
    assert.deepEqual(findTheater("const a = run();\n\nassert.equal(2, 2);\n").map((hit) => hit.line), [3]);
  });
});

describe("unwired-fake: a fake the code under test never receives", () => {
  it("flags a fake that is only inspected by assertions", () => {
    assert.deepEqual(rulesOf("const fake = createFakeMessenger();\nawait run(other);\nassert.deepEqual(fake.sent, []);\n"), ["unwired-fake"]);
  });

  it("flags a mock.fn that is only driven with constants and inspected", () => {
    assert.deepEqual(rulesOf('const spy = t.mock.fn();\nspy("x");\nassert.equal(spy.mock.callCount(), 1);\n'), ["unwired-fake"]);
  });

  it("passes a fake handed over as an argument, a property, an array element, a shorthand, a part, or inside a callback", () => {
    for (const use of ["run(fake);", "compose({ messenger: fake });", "start([fake]);", "compose({ fake });", "run(fake.adapter);", "host.on(() => fake.record());", "const alias = fake;"]) {
      assert.deepEqual(rulesOf(`const fake = createFakeExecutor();\n${use}\nassert.equal(fake.calls.length, 1);\n`), [], use);
    }
  });

  it("passes a fake driven with something the test computed, since that may be the wiring", () => {
    assert.deepEqual(rulesOf("const fake = createFakeTransport();\nfake.attach(server);\nassert.equal(fake.open, true);\n"), []);
  });

  it("passes mock.method, which replaces a method on an object the code under test already holds", () => {
    assert.deepEqual(rulesOf('const log = t.mock.method(console, "log");\nrun();\nassert.equal(log.mock.callCount(), 1);\n'), []);
  });

  it("judges each block's fake of the same name on its own", () => {
    const src = [
      'it("a", () => {',
      "  const fake = createFakeMessenger();",
      "  run(fake);",
      "});",
      'it("b", () => {',
      "  const fake = createFakeMessenger();",
      "  assert.deepEqual(fake.sent, []);",
      "});",
    ].join("\n");
    assert.deepEqual(findTheater(src).map((hit) => [hit.rule, hit.line]), [["unwired-fake", 6]]);
  });

  it("ignores a value that is not built by a fake factory", () => {
    assert.deepEqual(rulesOf("const fakeness = compute();\nconst recorder = createRecorder();\nassert.equal(recorder.size, 0);\n"), []);
  });
});
