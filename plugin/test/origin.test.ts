import assert from "node:assert/strict";
import { it } from "node:test";
import { fileURLToPath } from "node:url";
import { BACKGROUND_CONTEXT as ctx, until, withTicks } from "@earendil-works/pi-roam/v1";
import { conversationId, inputDraft } from "@earendil-works/pi-roam/v1/harness";
import { AgentConversation, SessionControl } from "@earendil-works/pi-roam/v1/sessions";
import {
	callAnswer,
	ids,
	owner,
	person,
	TEST_MODEL_PROVIDER,
	testServer,
	within,
} from "@earendil-works/pi-roam/v1/testing";
import { LiveDoc } from "@earendil-works/pi-roam/v1/worker";
import { Store } from "../desk-store.ts";
import { transition } from "../lifecycle.ts";
import { Origins } from "../origin.ts";
import { captureOrigin, recordOrigin } from "../origin-worker.ts";
import { Desk } from "../work.ts";
import { defaults } from "./fixture.ts";

it("captures only a human run start and returns no input content", async () => {
	const author = { kind: "person", person: ids.person("owner"), name: "Name" } as const;
	const conversation = ids.conversation("2");
	const first = ids.entry(7);
	async function capture(entry: unknown) {
		const api = {
			conversationId: conversationId(conversation),
			commit: (read: (tx: unknown) => unknown) =>
				read({
					doc: (token: unknown, id: number) => {
						assert.equal(token, LiveDoc);
						assert.equal(id, 2);
						return { run: { first } };
					},
					entry: (id: number) => {
						assert.equal(id, first);
						return entry;
					},
				}),
		} as unknown as Parameters<typeof captureOrigin>[0];
		return captureOrigin(api, ctx);
	}
	assert.deepEqual(await capture(inputDraft(author, "sensitive", []).entry), {
		person: author.person,
		conversation,
		entry: first,
	});
	assert.equal(
		await capture(inputDraft({ kind: "plugin", plugin: ids.plugin("kd.pivot"), name: "Pivot" }, "notice", []).entry),
		undefined,
	);
	assert.equal(
		await capture(inputDraft({ kind: "agent", session: ids.session("other"), name: "Other" }, "report", []).entry),
		undefined,
	);
	assert.equal(await capture({ kind: "widget", data: { harness: "drawn", author, drawn: {} } }), undefined);
	assert.equal(await capture(undefined), undefined);
});

const root = fileURLToPath(new URL("../", import.meta.url));
it("only Main records an existing request once and only the owner reads it after restart", async () => {
	let server = await testServer({ plugins: [root, TEST_MODEL_PROVIDER] }, ctx);
	try {
		const me = await owner(server, ctx);
		const client = await server.client(me, ctx);
		const initial = await client.root(
			async (c) => (await c.get(Desk, {})).act({ op: "start", requestId: "start" }, c),
			ctx,
		);
		assert.ok(initial.main);
		const key = { session: initial.main, workId: "work" };
		const board = transition(
			initial,
			{ op: "delegate", title: "Title", text: "Objective", requestId: key.workId },
			new Date().toISOString(),
		);
		await server.host.root(
			async (c) => (await c.get(Store, {})).save({ board, pending: null, receipts: [] }, c),
			ctx,
		);
		const main = await server.client({ kind: "worker", session: key.session }, ctx);
		const guest = await person(server, { name: "Guest" }, ctx);
		const ref = { requestId: key.workId, entry: 4, conversation: ids.conversation("1") };
		const record = { ...ref, person: me.person };
		await main.root(async (c) => {
			const origins = await c.get(Origins, key);
			await assert.rejects(origins.record({ ...record, requestId: "unknown" }, c));
			await origins.record({ ...record, person: guest.person, entry: 3 }, c);
			await origins.record(record, c);
			await origins.record({ ...record, entry: 9 }, c);
			assert.deepEqual(origins.refs.value, []);
		}, ctx);
		await client.root(async (c) => {
			const origins = await c.get(Origins, key);
			await assert.rejects(origins.record(record, c));
			assert.deepEqual(await until(origins.refs, (r) => r.length > 0, within("origin", c)), [ref]);
		}, ctx);
		const visitor = await server.client(guest, ctx);
		await assert.rejects(visitor.root(async (c) => c.get(Origins, key), ctx));
		server = await server.restart(ctx);
		const after = await server.client(await owner(server, ctx), ctx);
		await after.root(async (c) => {
			const origins = await c.get(Origins, key);
			assert.deepEqual(await until(origins.refs, (r) => r.length > 0, within("restored origin", c)), [ref]);
		}, ctx);
	} finally {
		await server.close(ctx);
	}
});

it("links a real Main delegation to the human input that started the run", async () => {
	const server = await testServer({ plugins: [root, TEST_MODEL_PROVIDER] }, ctx);
	try {
		const client = await defaults(server, [
			callAnswer("codemode", {
				code: `return await tools.kd__pivot__main__delegate({title:'Review',text:'Main instructions'})`,
			}),
			"done",
			"done",
			"done",
			"done",
		]);
		const by = await owner(server, ctx);
		await client.root(async (c) => {
			const desk = await c.get(Desk, {});
			const { main } = await desk.act({ op: "start", requestId: "start" }, c);
			assert.ok(main);
			await server.host.root(async (root) => {
				const control = await root.get(SessionControl, { session: main });
				await control.send(
					{
						author: { kind: "person", person: by.person, name: "User" },
						text: "Sensitive original",
						requestId: "human",
					},
					root,
				);
			}, ctx);
			const state = await until(desk.snapshot, (s) => s.works.length > 0, within("delegate", c));
			const work = state.works[0]!;
			const origins = await c.get(Origins, { session: main, workId: work.id });
			const refs = await until(origins.refs, (r) => r.length > 0, within("link", c));
			assert.equal(refs.length, 1);
			const [ref] = refs;
			assert.ok(ref);
			assert.equal(ref.requestId, work.id);
			const feed = await c.get(AgentConversation, { session: main, conversation: ref.conversation });
			const entry = ids.entry(ref.entry);
			const source = await withTicks(feed, "read")!.entries({ minEntry: entry, maxEntry: entry, limit: 1 }, c);
			assert.equal(source.items.length, 1);
			assert.match(JSON.stringify(source.items[0]), /Sensitive original/);
			assert.doesNotMatch(JSON.stringify(refs), /Sensitive original/);
		}, ctx);
	} finally {
		await server.close(ctx);
	}
});

it("keeps committed Main actions successful if optional origin capture fails", async () => {
	const warnings: string[] = [];
	const api: Parameters<typeof recordOrigin>[0] = {
		conversationId: conversationId(ids.conversation("1")),
		commit: async () => {
			throw new Error("private context");
		},
		diagnostic: (d) => warnings.push(d.code ?? d.message),
	};
	for (const op of ["delegate", "resume", "deliver", "inspect", "complete"] as const) {
		await recordOrigin(api, { op, id: "work", requestId: "event" }, { main: ids.session("main"), works: [] }, ctx);
	}
	assert.deepEqual(warnings, Array(3).fill("pivot_origin_unavailable"));
});
