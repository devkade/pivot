import { runExecutorContract } from "@pivot/plugin-sdk/testing";
import { makeBuiltinAdapter } from "./builtin-adapter.ts";

runExecutorContract(makeBuiltinAdapter, "built-in executor contract");
