import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { it } from "node:test";
import {
	createHost,
	BACKGROUND_CONTEXT as ctx,
	defineFacet,
	type Facet,
	type Host,
	method,
	obj,
	openStore,
	type PiRoamPrincipal,
	Server,
	sqliteBackend,
} from "@earendil-works/pi-roam/v1";
import { callerKey, openNodeSqliteDatabase } from "@earendil-works/pi-roam/v1/server";
import { desksV1, empty, Store, serveStore } from "../desk-store.ts";
import { transition } from "../lifecycle.ts";
import { pivotPlugin } from "../plugin.ts";

const { local } = pivotPlugin;
const Legacy = local("work-store", { version: 1, params: {}, members: { write: method(obj({})) } });
async function use(path: string, facet: Facet<PiRoamPrincipal>, fn: (h: Host<PiRoamPrincipal>) => Promise<void>) {
	const store = await openStore(sqliteBackend(await openNodeSqliteDatabase(path)), ctx);
	const h = createHost<PiRoamPrincipal>({
		address: Server(),
		principal: { kind: "server" },
		principalKey: callerKey,
		store,
		onError: (e) => assert.fail(e.kind),
	});
	try {
		await h.load([{ name: "pivot", facet }], ctx);
		await fn(h);
	} finally {
		await h.close(ctx);
		await store.close(ctx);
	}
}
it("opens an existing desk and preserves old entries while adding report details", async () => {
	const saved = empty();
	const now = new Date().toISOString();
	saved.board = transition(
		saved.board,
		{ op: "delegate", title: "Prior request", text: "Review", requestId: "old" },
		now,
	);
	saved.board.works[0]!.status = "running";
	saved.receipts.push("prior");
	const legacy = defineFacet((host) =>
		host.serve(Legacy, (_, self) => {
			const table = self.table(desksV1);
			return {
				write: (_, c) =>
					self.tx(async (tx) => {
						tx.put(table, { key: "owner", saved });
						return null;
					}, c),
			};
		}),
	);
	const dir = await mkdtemp(join(tmpdir(), "pivot-fixture-"));
	const path = join(dir, "desk.db");
	try {
		await use(path, legacy, async (h) => {
			await (await h.get(Legacy, {}, ctx)).write({}, ctx);
		});
		const facet = defineFacet((host) => serveStore(host));
		await use(path, facet, async (h) => {
			const s = await h.get(Store, {}, ctx);
			const previous = await s.load({}, ctx);
			assert.deepEqual(previous, saved);
			const board = transition(
				previous.board,
				{
					op: "complete",
					id: "old",
					period: "old",
					requestId: "report",
					text: "Done",
					evidence: "test",
					details: { comparison: { before: "A", after: "B" } },
				},
				now,
			);
			await s.save({ ...previous, board }, ctx);
		});
		await use(path, facet, async (h) => {
			const s = await (await h.get(Store, {}, ctx)).load({}, ctx);
			assert.equal(s.board.works[0]?.entries[1]?.details?.comparison?.after, "B");
			assert.deepEqual(s.receipts, ["prior"]);
		});
	} finally {
		await rm(dir, { recursive: true, force: true });
	}
});
