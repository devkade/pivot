// The one tool entry against the agent contract (structure 13: a tool package is its constructor and its test).
import { createFakeHostServices } from "@pivot/extension-api/testing";
import { runAgentContract } from "@pivot/extension-api/testing";
import { pivotExtension } from "../src/index.ts";

runAgentContract(
  () => ({
    extension: pivotExtension.create({}, createFakeHostServices({ agentHome: "/tmp/pivot-tool-bash-contract" })).agent!,
    packageName: "@pivot/tool-bash",
  }),
  "tool-bash passes the agent contract",
);
