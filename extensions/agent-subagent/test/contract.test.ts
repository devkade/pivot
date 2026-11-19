import { createFakeHostServices, runAgentContract } from "@pivot/extension-api/testing";
import { pivotExtension } from "../src/index.ts";

const apis = () => pivotExtension.create({}, createFakeHostServices({ entryId: "subagent" }));

// One entry, executor scope: a subagent lives inside an Executor conversation and nowhere else (P8), which is the contract
// case that checks `scope` against `subagents` and the tool names a role may call.
runAgentContract(() => ({ extension: apis().agent!, packageName: "@pivot/agent-subagent" }), "subagent agent contract");
