import { discordTransportContract } from "../src/testing.ts";
import { CHANNEL_ID, createFakeTransport } from "./fake-transport.ts";

discordTransportContract("messenger fake transport", () => ({ transport: createFakeTransport(), channelId: CHANNEL_ID }));
