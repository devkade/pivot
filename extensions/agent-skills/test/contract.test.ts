import { createFakeHostServices, runAgentContract } from "@pivot/extension-api/testing";
import { pivotExtension } from "../src/index.ts";

const apis = () => pivotExtension.create({}, createFakeHostServices({ entryId: "skills" }));

// One entry, both roles: the contract's "one bundle, or both" case is what makes that legitimate.
runAgentContract(() => ({ extension: apis().agent!, packageName: "@pivot/agent-skills" }), "skills agent contract");
