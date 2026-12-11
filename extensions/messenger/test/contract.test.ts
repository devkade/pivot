import { runAgentContract, runChannelContract, runTriggerContract } from "@pivot/extension-api/testing";
import { createDiscordMessenger } from "../src/index.ts";
import { adapterOnFakeTransport, createFakeTransport, testConfig } from "./fake-transport.ts";

runTriggerContract(() => adapterOnFakeTransport(), "discord trigger contract (fake transport)");
runChannelContract(() => adapterOnFakeTransport(), "discord channel contract (fake transport)");
runAgentContract(
  () => ({
    extension: createDiscordMessenger(testConfig(), createFakeTransport()).agent,
    second: () => createDiscordMessenger(testConfig(), createFakeTransport()).agent,
    packageName: "@pivot/extension-messenger",
  }),
  "discord agent contract (fake transport)",
);
