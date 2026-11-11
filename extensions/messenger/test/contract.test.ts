import { runMessengerContract } from "@pivot/extension-api/testing";
import { adapterOnFakeTransport } from "./fake-transport.ts";

runMessengerContract(() => adapterOnFakeTransport(), "discord messenger contract (fake transport)");
