import { createFakeHostServices, runAgentContract } from "@pivot/extension-api/testing";
import { CODING_TOOLS, pivotExtension } from "../src/index.ts";

// One entry per tool, the same package: the contract runs for each tool it can contribute.
for (const tool of CODING_TOOLS) {
  runAgentContract(
    () => ({ extension: pivotExtension.create({ tool }, createFakeHostServices({ entryId: `tool-${tool}` })).agent!, packageName: "@pivot/coding-tools" }),
    `coding-tools ${tool} contract`,
  );
}
