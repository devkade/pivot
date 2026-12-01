import assert from "node:assert/strict";
import { test } from "node:test";
import { ConfigError } from "../src/config-error.ts";

test("ConfigError carries its code and message, and is an Error named ConfigError", () => {
  const error = new ConfigError("invalid", "Settings file /tmp/x is invalid:\nhome.channel: names no channel entry");
  assert.ok(error instanceof Error);
  assert.equal(error.name, "ConfigError");
  assert.equal(error.code, "invalid");
  assert.equal(error.message, "Settings file /tmp/x is invalid:\nhome.channel: names no channel entry");
});

test("ConfigError keeps a distinct code per constructor argument", () => {
  const codes = ["missing", "unreadable", "malformed", "invalid", "package", "definition", "secret_property", "extension", "prompts", "layout"] as const;
  for (const code of codes) {
    assert.equal(new ConfigError(code, "m").code, code);
  }
});
