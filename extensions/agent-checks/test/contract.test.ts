import { createFakeHostServices, runAgentContract } from "@pivot/extension-api/testing";
import { pivotExtension } from "../src/index.ts";

runAgentContract(() => ({ extension: pivotExtension.create({}, createFakeHostServices({ entryId: "checks" })).agent!, packageName: "@pivot/agent-checks" }), "checks agent contract");
