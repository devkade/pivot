import {
	arr,
	eq,
	evolveTable,
	type FacetHost,
	json,
	method,
	nul,
	obj,
	oneOf,
	type PiRoamPrincipal,
	queries,
	query,
	type Static,
	str,
	union,
} from "@earendil-works/pi-roam/v1";
import { pivotPlugin } from "./plugin.ts";
import { Action, firstVersion, State } from "./work.ts";

const Pending = obj({ action: Action, phase: oneOf("creating", "send", "stop", "notify") });
const Saved = obj({ board: State, receipts: arr(str()), pending: union([Pending, nul()]) });
export type Saved = Static<typeof Saved>;
export const empty = (): Saved => ({ board: { main: null, works: [] }, receipts: [], pending: null });
const savedV1 = obj({
	board: firstVersion.state,
	receipts: arr(str()),
	pending: union([obj({ action: firstVersion.action, phase: oneOf("creating", "send", "stop", "notify") }), nul()]),
});
export const desksV1 = pivotPlugin.table("desks", {
	version: 1,
	columns: { key: str(), saved: json(savedV1, { version: 1 }) },
	key: ["key"],
});
// Existing rows have no details. The optional field needs no derived data.
const Desks = evolveTable(desksV1, (t) => t.json("saved", json(Saved, { version: 2, migrate: (old) => old as Saved })));
const { local } = pivotPlugin;
export const Store = local("work-store", {
	version: 2,
	params: {},
	members: { boards: queries(State, { mine: obj({}) }), load: method(obj({}), Saved), save: method(Saved) },
});
const key = "owner";
export function serveStore(host: FacetHost<PiRoamPrincipal>) {
	host.serve(Store, (_params, self) => {
		const table = self.table(Desks);
		return {
			boards: self.queries(
				table,
				{ reads: ["saved"], map: (row) => row.saved.board },
				{ mine: (_params: Record<string, never>) => query(Desks).where((r) => eq(r.key, key)) },
			),
			load: (_, ctx) => self.tx(async (tx) => (await tx.get(table, { key }))?.saved ?? empty(), ctx),
			save: (saved, ctx) =>
				self.tx(async (tx) => {
					tx.put(table, { key, saved });
					return null;
				}, ctx),
		};
	});
}
