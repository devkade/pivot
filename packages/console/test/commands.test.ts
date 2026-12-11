// The composer's slash commands (src/state/commands.ts): what a draft parses to, which commands the menu lists for what is
// typed, and what each key does to the menu. Pure; the run and the page are the e2e's (packages/e2e/test/console/slash.e2e.test.ts).

import assert from "node:assert/strict";
import { test } from "node:test";
import { COMMANDS, choiceText, closedMenu, matchCommands, menuKey, menuOptions, parseCommand, typedMenu } from "../src/state/commands.ts";

const names = (commands: readonly { readonly name: string }[] | undefined) => commands?.map((command) => command.name);

test("every command has a lower-case name of its own, a one-line summary, and a run", () => {
  const seen = new Set<string>();
  for (const command of COMMANDS) {
    assert.match(command.name, /^[a-z][a-z0-9-]*$/, command.name);
    assert.ok(!seen.has(command.name), `${command.name} is listed once`);
    seen.add(command.name);
    assert.ok(command.summary.length > 0 && !command.summary.includes("\n"), `${command.name}: one line`);
    assert.equal(typeof command.run, "function");
  }
  assert.deepEqual([...seen].sort(), ["clear", "compact", "copy", "help", "model", "session", "thinking"]);
});

test("a draft that starts with a known command's name parses to it, with what follows as its words", () => {
  const parsed = parseCommand("/compact keep the invoice range\nand the dates  ");
  assert.equal(parsed.kind, "command");
  assert.equal(parsed.kind === "command" && parsed.command.name, "compact");
  assert.equal(parsed.kind === "command" && parsed.args, "keep the invoice range\nand the dates");
  const bare = parseCommand("/compact");
  assert.equal(bare.kind === "command" && bare.args, "");
  assert.equal(parseCommand("/HELP").kind, "command", "names read without case");
});

test("an unknown name is refused by name, and anything else stays a message", () => {
  assert.deepEqual(parseCommand("/compat"), { kind: "unknown", name: "compat" });
  for (const text of ["hello /compact", " /compact", "/tmp/notes.md 읽어줘", "/", "// comment", "/1password"]) {
    assert.deepEqual(parseCommand(text), { kind: "message" }, JSON.stringify(text));
  }
});

test("the menu lists name matches before description matches, in registry order within each", () => {
  assert.deepEqual(names(matchCommands("")), ["compact", "clear", "model", "thinking", "copy", "session", "help"]);
  assert.deepEqual(names(matchCommands("comp")), ["compact"]);
  assert.deepEqual(names(matchCommands("co")), ["compact", "copy"]);
  assert.deepEqual(names(matchCommands("HE")), ["help"]);
  assert.deepEqual(names(matchCommands("hink")), ["thinking"], "a name that holds it");
  assert.deepEqual(names(matchCommands("클립보드")), ["copy"], "a word of the summary finds it");
  assert.deepEqual(names(matchCommands("zzz")), []);
});

test("the menu opens only while the draft is a slash and a name, and closes once a space or a line follows", () => {
  const at = (text: string) => names(menuOptions(typedMenu(closedMenu, text)));
  assert.deepEqual(at("/"), ["compact", "clear", "model", "thinking", "copy", "session", "help"]);
  assert.deepEqual(at("/comp"), ["compact"]);
  assert.deepEqual(at("/zzz"), [], "open, saying nothing matches");
  assert.equal(at(""), undefined);
  assert.equal(at("hello"), undefined);
  assert.equal(at("/compact "), undefined);
  assert.equal(at("/compact\n"), undefined);
  assert.equal(at(" /comp"), undefined);
});

test("arrows move the highlight round the list; typing starts it over at the top", () => {
  let menu = typedMenu(closedMenu, "/co");
  menu = menuKey(menu, "ArrowDown")!.menu;
  assert.equal(menu.active, 1);
  menu = menuKey(menu, "ArrowDown")!.menu;
  assert.equal(menu.active, 0, "past the last, back to the first");
  menu = menuKey(menu, "ArrowUp")!.menu;
  assert.equal(menu.active, 1, "above the first, the last");
  assert.equal(typedMenu(menu, "/co").active, 1, "the same text keeps the highlight");
  assert.equal(typedMenu(menu, "/c").active, 0);
});

test("Tab and Enter choose the highlighted command: one that takes words is inserted, one that takes none runs on Enter", () => {
  const compact = menuKey(typedMenu(closedMenu, "/comp"), "Enter");
  assert.equal(compact?.choose?.command.name, "compact");
  assert.equal(compact?.choose?.run, false);
  assert.equal(choiceText(compact!.choose!.command), "/compact ", "a space after it, so the words can follow");
  assert.equal(menuOptions(typedMenu(closedMenu, choiceText(compact!.choose!.command))), undefined, "the menu then closes");

  const help = menuKey(typedMenu(closedMenu, "/he"), "Enter");
  assert.deepEqual({ name: help?.choose?.command.name, run: help?.choose?.run }, { name: "help", run: true });
  const tabbed = menuKey(typedMenu(closedMenu, "/he"), "Tab");
  assert.deepEqual({ name: tabbed?.choose?.command.name, run: tabbed?.choose?.run }, { name: "help", run: false });
  assert.equal(choiceText(tabbed!.choose!.command), "/help");
});

test("Escape closes the menu until the draft changes; with nothing matching, Enter is left to send", () => {
  const open = typedMenu(closedMenu, "/comp");
  const closed = menuKey(open, "Escape")!.menu;
  assert.equal(menuOptions(closed), undefined);
  assert.equal(menuKey(closed, "Enter"), undefined, "a closed menu takes no key");
  assert.equal(menuOptions(typedMenu(closed, "/comp")), undefined, "the same text stays closed");
  assert.deepEqual(names(menuOptions(typedMenu(closed, "/compa"))), ["compact"], "a new key opens it again");

  const none = typedMenu(closedMenu, "/zzz");
  assert.equal(menuKey(none, "Enter"), undefined);
  assert.equal(menuKey(none, "ArrowDown"), undefined);
  assert.equal(menuOptions(menuKey(none, "Escape")!.menu), undefined);
  assert.equal(menuKey(typedMenu(closedMenu, "/"), "a"), undefined, "other keys type as usual");
});

test("a model name finds one model by provider/model or by its model alone, and says which when several match", async () => {
  const { findModel } = await import("../src/state/actions/agent.ts");
  const items = [
    { provider: "anthropic", model: "claude-opus-5-5", contextWindow: 1, cost: { input: 1, output: 1 } },
    { provider: "anthropic", model: "claude-sonnet-5", contextWindow: 1, cost: { input: 1, output: 1 } },
    { provider: "openai", model: "gpt-6", contextWindow: 1, cost: { input: 1, output: 1 } },
  ];
  assert.equal(findModel(items, "anthropic/claude-opus-5-5").found?.model, "claude-opus-5-5");
  assert.equal(findModel(items, "GPT-6").found?.provider, "openai", "the model alone, any case");
  assert.equal(findModel(items, "sonnet").found?.model, "claude-sonnet-5", "a part that only one holds");
  assert.deepEqual(findModel(items, "claude").matches.map((item) => item.model), ["claude-opus-5-5", "claude-sonnet-5"]);
  assert.equal(findModel(items, "claude").found, undefined);
  assert.deepEqual(findModel(items, "gemini").matches, []);
});
