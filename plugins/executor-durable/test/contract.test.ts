import { runExecutorContract } from "@pivot/plugin-sdk/testing";
import { makeDurableAdapter } from "./adapter.ts";

runExecutorContract(makeDurableAdapter, "durable executor contract");
