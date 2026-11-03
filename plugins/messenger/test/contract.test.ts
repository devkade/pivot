import { runMessengerContract } from "@pivot/plugin-sdk/testing";
import { adapterOnFakeTransport } from "./fake-transport.ts";

runMessengerContract(() => adapterOnFakeTransport(), "discord messenger contract (fake transport)");
