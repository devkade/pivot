import assert from "node:assert/strict";
import { test } from "node:test";
import { agentHomeOf, executorInstructionsPathOf, executorSkillsDirOf, mainInstructionsPathOf, pivotPaths, stateDirOf, ticketWorkRoot } from "../src/paths.ts";

const THE_HOME = { homeDir: "/h/.pivot", botDir: "/h/.pivot/bot", agentDir: "/h/.pivot/agent" };

test("without PIVOT_HOME the instance is ~/.pivot/bot and ~/.pivot/agent", () => {
  assert.deepEqual(pivotPaths({}, "/h"), THE_HOME);
  assert.deepEqual(pivotPaths({ PIVOT_HOME: "" }, "/h"), THE_HOME);
});

test("PIVOT_HOME moves bot and agent under it and leaves HOME alone", () => {
  assert.deepEqual(pivotPaths({ PIVOT_HOME: "/x/dev" }, "/h"), { homeDir: "/x/dev", botDir: "/x/dev/bot", agentDir: "/x/dev/agent" });
});

test("a relative PIVOT_HOME is rejected", () => {
  assert.throws(() => pivotPaths({ PIVOT_HOME: "dev" }, "/h"), /absolute/);
});

// ADR 0014: the operator's hand-written files stay in bot/, everything the machine writes goes one level down.
test("machine-written state sits under bot/state, so a listing of bot/ is the operator's own files", () => {
  assert.equal(stateDirOf("/h/.pivot/bot"), "/h/.pivot/bot/state");
  assert.equal(mainInstructionsPathOf("/h/.pivot/bot"), "/h/.pivot/bot/AGENTS.md");
});

// The one definition of a Ticket's work root: compose.ts builds its path, instructions.ts states it, and they agree.
test("a Ticket works under agent/tickets and the Executor's home is beside it", () => {
  assert.equal(ticketWorkRoot("/h/.pivot/agent"), "/h/.pivot/agent/tickets");
  assert.equal(agentHomeOf("/h/.pivot/agent"), "/h/.pivot/agent/home");
});

test("the Executors' instructions and skills are reachable by searching upward from a Ticket, never from bot/", () => {
  const agentDir = "/h/.pivot/agent";
  assert.equal(executorInstructionsPathOf(agentDir), "/h/.pivot/agent/AGENTS.md");
  assert.equal(executorSkillsDirOf(agentDir), "/h/.pivot/agent/.agents/skills");
  for (const path of [executorInstructionsPathOf(agentDir), executorSkillsDirOf(agentDir), ticketWorkRoot(agentDir)]) {
    assert.ok(path.startsWith(`${agentDir}/`), `${path} is under agent/`);
    assert.ok(!path.startsWith("/h/.pivot/bot/"), `${path} is not under bot/`);
  }
});
