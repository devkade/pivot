import { arr, int, method, obj, PersonId, Server, SessionId, type Static, str } from "@earendil-works/pi-roam/v1";
import { ConversationKey } from "@earendil-works/pi-roam/v1/harness";
import { pivotPlugin } from "./plugin.ts";

export const originKey = { session: SessionId, workId: str({ min: 1, max: 200 }) };
const fields = { requestId: str({ min: 1, max: 200 }), conversation: ConversationKey, entry: int({ min: 1 }) };
export const Origin = obj(fields);
export type Origin = Static<typeof Origin>;
export const Origins = pivotPlugin.remote("origins", {
	version: 1,
	params: originKey,
	hostAddress: () => Server(),
	admission: obj({}),
	state: { refs: arr(Origin) },
	methods: { record: method(obj({ ...fields, person: PersonId })) },
});
