import {
	allow,
	and,
	arr,
	callerKeyOf,
	constant,
	deny,
	eq,
	type FacetHost,
	forbidden,
	json,
	method,
	obj,
	type PiRoamPrincipal,
	queries,
	query,
	str,
} from "@earendil-works/pi-roam/v1";
import { OwnerAccess, SessionAccess, Things } from "@earendil-works/pi-roam/v1/server";
import { Store } from "./desk-store.ts";
import { Origin, Origins, originKey } from "./origin.ts";
import { pivotPlugin } from "./plugin.ts";

const Rows = pivotPlugin.table("origins", {
	version: 1,
	columns: { session: originKey.session, workId: str(), refs: json(arr(Origin), { version: 1 }) },
	key: ["session", "workId"],
});
const { local } = pivotPlugin;
const Index = local("origin-store", {
	version: 1,
	params: {},
	members: { rows: queries(arr(Origin), { ofWork: obj(originKey) }), add: method(obj({ ...originKey, ref: Origin })) },
});

export function serveOrigins(host: FacetHost<PiRoamPrincipal>) {
	host.serve(Index, (_, self) => {
		const table = self.table(Rows);
		return {
			rows: self.queries(
				table,
				{ reads: ["refs"], map: (r) => r.refs },
				{
					ofWork: ({ session, workId }) =>
						query(Rows).where((r) => and(eq(r.session, session), eq(r.workId, workId))),
				},
			),
			add: ({ ref, ...key }, ctx) =>
				self.tx(async (tx) => {
					const refs = (await tx.get(table, key))?.refs ?? [];
					if (!refs.some((r) => r.requestId === ref.requestId)) tx.put(table, { ...key, refs: [...refs, ref] });
					return null;
				}, ctx),
		};
	});
	host.serve(
		Origins,
		(key, p, _, self) => {
			const index = self.get(Index, {});
			const store = self.get(Store, {});
			const things = self.get(Things, {});
			return {
				refs: (() => {
					if (p.kind !== "person") return constant<Origin[]>([]);
					const data = self.liveQuery(index.rows.ofWork, key, { first: 1 });
					const desk = self.liveQuery(store.boards.mine, {}, { first: 1 });
					return self.derive([data, desk], ([rows, board]) =>
						board.rows[0]?.main === key.session ? (rows.rows[0] ?? []) : [],
					);
				})(),
				record: async ({ person, ...ref }, ctx) => {
					if (p.kind !== "worker" || p.session !== key.session) throw forbidden("Only Main can record origins");
					const { board } = await store.load({}, ctx);
					const event = board.works.find((w) => w.id === key.workId)?.entries.find((e) => e.id === ref.requestId);
					if (board.main !== key.session || !event || (event.kind !== "request" && event.kind !== "answer"))
						throw forbidden("Unknown Main request");
					if (person === (await things.owner({}, ctx))) await index.add({ ...key, ref }, ctx);
					return null;
				},
			};
		},
		{
			admit: ({ session }, p, scope) => {
				if (p.kind === "worker" && p.session === session) return constant(allow({}));
				if (p.kind !== "person") return constant(deny("Pivot is personal"));
				const callerKey = callerKeyOf({ kind: "person", person: p.person });
				const owner = scope.get(OwnerAccess, { callerKey });
				const access = scope.get(SessionAccess, { session, callerKey });
				return scope.derive([owner.owner, access.answer], ([yes, given]) =>
					yes && given?.ticks.includes("read") ? allow({}) : deny("Main unavailable"),
				);
			},
		},
	);
}
