import { runChannelContract, runTriggerContract } from "@pivot/extension-api/testing";
import { adapterOnFakeTransport } from "./fake-transport.ts";

runTriggerContract(() => adapterOnFakeTransport(), "discord trigger contract (fake transport)");
runChannelContract(() => adapterOnFakeTransport(), "discord channel contract (fake transport)");
