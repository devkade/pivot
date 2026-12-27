import { method, obj, oneOf, Session, SessionId, str } from "@earendil-works/pi-roam/v1";
import { pivotPlugin } from "./plugin.ts";
// A normal report is a transcript entry. Only an explicit user request needs another inference.
export const Announce = pivotPlugin.remote("announce", {
	version: 1,
	params: { session: SessionId },
	hostAddress: ({ session }) => Session({ session }),
	admission: obj({}),
	state: {},
	methods: {
		post: method(
			obj({
				requestId: str(),
				work: str(),
				entry: str(),
				title: str(),
				kind: oneOf("result", "question", "blocked", "failure"),
				summary: str(),
			}),
		),
	},
});
