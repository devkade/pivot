import { runExecutorContract } from "@pivot/extension-api/testing";
import { makeBuiltinAdapter } from "./builtin-adapter.ts";

runExecutorContract(makeBuiltinAdapter, "built-in executor contract");
