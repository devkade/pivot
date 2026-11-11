import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { renameWord } from "./rename-plugin-to-extension.ts";

describe("rename plugin to extension", () => {
  it("keeps the case of what it replaces, in an identifier, a type and a constant", () => {
    assert.equal(renameWord("definePivotPlugin"), "definePivotExtension");
    assert.equal(renameWord("pivotPlugin"), "pivotExtension");
    assert.equal(renameWord("PivotPlugins"), "PivotExtensions");
    assert.equal(renameWord("MessengerPlugin"), "MessengerExtension");
    assert.equal(renameWord("PLUGIN_PACKAGE_RE"), "EXTENSION_PACKAGE_RE");
  });

  it("renames the words in paths, settings keys, messages and log lines", () => {
    assert.equal(renameWord("plugins/messenger/src/index.ts"), "extensions/messenger/src/index.ts");
    assert.equal(renameWord("@pivot/plugin-messenger"), "@pivot/extension-messenger");
    assert.equal(renameWord('"plugins": {}'), '"extensions": {}');
    assert.equal(renameWord("?pivot-plugin-generation=3"), "?pivot-extension-generation=3");
    assert.equal(renameWord("pivot.plugin.reload"), "pivot.extension.reload");
  });

  it("names the shared contract package an api, never an sdk", () => {
    assert.equal(renameWord("@pivot/plugin-sdk/chord"), "@pivot/extension-api/chord");
    assert.equal(renameWord("packages/plugin-sdk/src/plugin.ts"), "packages/extension-api/src/extension.ts");
  });

  it("leaves another project's own word alone", () => {
    assert.equal(renameWord("the esbuild plugin build path"), "the esbuild plugin build path");
    assert.equal(renameWord("@earendil-works/pi-codemode"), "@earendil-works/pi-codemode");
    assert.equal(renameWord("pi-coding-agent extensions cannot run in a Harness"), "pi-coding-agent extensions cannot run in a Harness");
  });

  it("leaves what already says extension untouched, so no Durable name collides", () => {
    const durable = "DurableExtensions, createCoreExtensions, BUILTIN_EXTENSION_NAME, executors.builtin.extensions";
    assert.equal(renameWord(durable), durable);
  });

  it("moves the article with the word, in a sentence and in a message", () => {
    assert.equal(renameWord("a plugin imports only the SDK"), "an extension imports only the SDK");
    assert.equal(renameWord("A plugin sees its own settings"), "An extension sees its own settings");
    assert.equal(renameWord("imports a plugin package by name"), "imports an extension package by name");
  });

  it("is idempotent: renamed text renames to itself", () => {
    const once = renameWord("definePivotPluginFacet(plugin, { durable }) in plugins/watchdog");
    assert.equal(renameWord(once), once);
  });
});
