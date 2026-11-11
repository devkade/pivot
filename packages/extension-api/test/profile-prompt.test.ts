import assert from "node:assert/strict";
import { test } from "node:test";
import { profilePrompt, type ExecutorAgentProfile } from "../src/index.ts";

// The profile's prompt text was called `instructions` before the rename. The alias is what keeps an Executor extension built
// against the older SDK working, so the name it uses must not decide whether its Ticket gets any text.
test("profilePrompt reads the prompt, or the deprecated instructions field when that is all a profile has", () => {
  const current: ExecutorAgentProfile = { extensions: [], prompt: "Do the work.", workDir: "/tmp/pivot-test" };
  const legacy: ExecutorAgentProfile = { extensions: [], instructions: "Do the work.", workDir: "/tmp/pivot-test" };
  assert.equal(profilePrompt(current), "Do the work.");
  assert.equal(profilePrompt(legacy), "Do the work.");
  // Both named: the current name wins, so an extension mid-migration reads what it now declares.
  assert.equal(profilePrompt({ ...legacy, prompt: "New text." }), "New text.");
});
