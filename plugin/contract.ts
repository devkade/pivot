import { nul, obj, Session, SessionId, str, union } from "@earendil-works/pi-roam/v1";
import { pivotPlugin } from "./plugin.ts";
export const Pivot = pivotPlugin.app("app");
export const Main = pivotPlugin.preference("main", { version: 1, schema: union([SessionId, nul()]), default: null });
export const Update = obj({ text: str({ max: 160 }) });
export const Status = pivotPlugin.remote("status", {
	version: 1,
	params: { session: SessionId },
	hostAddress: ({ session }) => Session({ session }),
	admission: obj({}),
	state: { update: Update },
	methods: {},
	ticks: { read: { gives: ["update"] } },
});
