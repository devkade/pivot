// Example 01: the smallest extension written against @pivot/extension-api, and the contract every one of its kind runs.
// It fills the agent attach point with one tool: a settings schema, `create(settings, services)`, and the agent
// contract an extension package runs in its own `test/contract.test.ts`.
// Run it alone from the repository root:
//   node --test packages/extension-api/test/examples/01-minimal-extension.test.ts
// The unit suite (`pnpm run test:unit`, and CI) runs it with every other extension-api test.
import assert from "node:assert/strict";
import { test } from "node:test";
import { defineExtension, defineTool } from "@earendil-works/pi-durable";
import { compile, obj, opt, str, type Static } from "@earendil-works/pi-schema";
import { definePivotExtensionDefinition } from "@pivot/extension-api";
import { createFakeHostServices, runAgentContract } from "@pivot/extension-api/testing";

// 1. The settings a person writes under this entry in config.json. The host validates them against this schema before
//    `create` runs, so `create` gets a typed value and never checks it again.
const shoutSettings = obj({
  suffix: opt(str({ minLength: 1, description: "Appended to every answer. Default: \"!\"." })),
});
type ShoutSettings = Static<typeof shoutSettings>;

// 2. The definition the host finds as the package's `pivotExtension` export. `create` returns one API per attach point
//    it fills; this one fills `agent`, so its tool joins the Executor's bundle. A tool package is named after its tool:
//    `@pivot/tool-shout` provides `shout`.
const pivotExtension = definePivotExtensionDefinition<ShoutSettings>({
  settingsSchema: shoutSettings,
  create(settings) {
    const suffix = settings.suffix ?? "!";
    const shout = defineTool({
      name: "shout",
      description: "Says the text back in capitals.",
      parameters: obj({ text: str({ description: "What to shout" }) }),
      async execute(args) {
        return { output: [{ type: "text", text: `${args.text.toUpperCase()}${suffix}` }] };
      },
    });
    return { agent: { kind: "agent", scope: "executor", durable: defineExtension({ name: "pivot.tool.shout", tools: [shout] }) } };
  },
});

// 3. What the host does with an entry: validate its settings, then create it with the host's services. The tool runs
//    inside a Durable conversation once the host installs the bundle; here the example reads what it would install.
test("example 01: settings are validated and the entry is created with one tool for the Executor", () => {
  const validate = compile(pivotExtension.settingsSchema);
  console.log("valid settings:", validate.check({ suffix: "?!" }), "invalid settings:", validate.check({ suffix: "" }));
  assert.equal(validate.check({ suffix: "?!" }), true);
  assert.equal(validate.check({ suffix: "" }), false);

  const { agent } = pivotExtension.create({ suffix: "?!" }, createFakeHostServices({ entryId: "shout" }));
  const tools = (agent?.durable.tools ?? []).map((tool) => tool.name);
  console.log("bundle:", agent?.durable.name, "scope:", agent?.scope, "tools:", tools);
  assert.equal(agent?.scope, "executor");
  assert.deepEqual(tools, ["shout"]);
});

// 4. The agent contract: what the host may assume of any entry that fills `agent` (one scope, names contributed once,
//    a tool package named after its tool). An extension package runs it in its own test/contract.test.ts;
//    `scripts/contract-coverage.test.ts` fails when a package fills an attach point and does not.
const services = createFakeHostServices({ entryId: "shout" });
runAgentContract(
  () => ({
    extension: pivotExtension.create({}, services).agent!,
    packageName: "@pivot/tool-shout",
    // A second settings entry of the same package: the host refuses it because its names collide with the first.
    second: () => pivotExtension.create({}, services).agent!,
  }),
  "example 01: the shout entry's agent contract",
);
