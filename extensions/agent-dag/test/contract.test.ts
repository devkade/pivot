import { createFakeHostServices, runAgentContract } from "@pivot/extension-api/testing";
import { pivotExtension } from "../src/entry.ts";

const apis = () => pivotExtension.create({}, createFakeHostServices({ entryId: "dag" }));

// One entry, executor scope: a graph is how an Executor plans its own work, so it lives where the work is.
runAgentContract(() => ({ extension: apis().agent!, packageName: "@pivot/agent-dag" }), "agent-dag contract");
