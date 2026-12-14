// A one-use checkout process. Only installed dependencies load speculatively.
// Checkout modules load at check time. Only a passed gate may start the host.
import { once } from "node:events";

const disconnected = () => process.exit(0);
process.once("disconnect", disconnected);
const check = once(process, "message");
await Promise.all([import("@earendil-works/pi-coding-agent"), import("@earendil-works/pi-durable"), import("@earendil-works/chord")]);
if ((await check)[0] !== "check") process.exit(1);

const { checkConfig } = await import("./check-config.ts");
const lines = await checkConfig();
const failures = lines.filter((line) => !line.ok).map((line) => line.text);
const start = once(process, "message");
process.send?.({ type: "checked", failures });
const [env] = await start;
if (failures.length) process.exit(1);
process.off("disconnect", disconnected);
Object.assign(process.env, env);
await import("./main.ts");
