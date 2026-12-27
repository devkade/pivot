import assert from "node:assert/strict";
import { it } from "node:test";
import { fileURLToPath } from "node:url";
import { BACKGROUND_CONTEXT as ctx, until } from "@earendil-works/pi-roam/v1";
import { SessionControl } from "@earendil-works/pi-roam/v1/sessions";
import { callAnswer, owner, person, TEST_MODEL_PROVIDER, testServer, within } from "@earendil-works/pi-roam/v1/testing";
import { Store } from "../desk-store.ts";
import { transition } from "../lifecycle.ts";
import { Desk } from "../work.ts";
import { defaults } from "./fixture.ts";

const root = fileURLToPath(new URL("../", import.meta.url));
it("creates a single private Main on concurrent starts and refuses executor actions by people", async () => {
	const t = await testServer({ plugins: [root, TEST_MODEL_PROVIDER] }, ctx);
	try {
		const visitor = await t.client(await person(t, { name: "Guest" }, ctx), ctx);
		await assert.rejects(
			visitor.root(async (c) => (await c.get(Desk, {})).act({ op: "start", requestId: "guest" }, c), ctx),
		);
		const c = await t.client(await owner(t, ctx), ctx);
		await c.root(async (context) => {
			const desk = await context.get(Desk, {});
			const [a, b] = await Promise.all(["a", "b"].map((requestId) => desk.act({ op: "start", requestId }, context)));
			assert.ok(a?.main);
			assert.equal(a.main, b?.main);
			await until(desk.snapshot, (x) => x.main === a.main, within("Main", context));
			await assert.rejects(desk.act({ op: "complete", id: "x", requestId: "c" }, context));
		}, ctx);
	} finally {
		await t.close(ctx);
	}
});

it("dispatches to a dedicated worker, receives its report and restores work after restart", async () => {
	let t = await testServer({ plugins: [root, TEST_MODEL_PROVIDER] }, ctx);
	try {
		const client = await defaults(t, [
			callAnswer("codemode", {
				code: `return await tools.kd__pivot__executor__complete({id:'sample',period:'sample',text:'Test result',evidence:'checked twice'})`,
			}),
			"done",
		]);
		const action = { op: "delegate", requestId: "sample", text: "Check sample", title: "Test work" } as const;
		const created = await client.root(async (c) => {
			const d = await c.get(Desk, {});
			await d.act({ op: "start", requestId: "start" }, c);
			return d.act(action, c);
		}, ctx);
		const w = created.works[0]!;
		assert.equal(w.status, "running", JSON.stringify(w.entries));
		assert.ok(w.executor);
		assert.notEqual(w.executor, created.main);
		await client.root(async (c) => {
			const d = await c.get(Desk, {});
			await until(d.snapshot, (x) => x.works[0]?.status === "completed", within("result", c));
		}, ctx);
		await t.host.root(async (c) => {
			for (const session of [w.executor!]) {
				const control = await c.get(SessionControl, { session });
				for (let i = 0; i < 100; i++) {
					const answer = await control.answer({ entries: 20 }, c);
					if (answer.answers.some((a) => a.text === "done")) break;
					await new Promise((resolve) => setTimeout(resolve, 50));
				}
				assert.equal((await control.answer({ entries: 20 }, c)).answers.at(-1)?.text, "done");
			}
		}, ctx);
		await client.root(async (c) => {
			const d = await c.get(Desk, {});
			const done = await d.act({ op: "inspect", requestId: "after" }, c);
			assert.equal(done.works[0]?.entries.at(-1)?.kind, "result");
		}, ctx);
		await t.host.root(async (c) => {
			const main = await c.get(SessionControl, { session: created.main! });
			assert.deepEqual(await main.answer({ entries: 20 }, c), { state: "idle", answers: [] });
		}, ctx);
		t = await t.restart(ctx);
		const after = await t.client(await owner(t, ctx), ctx);
		const result = await after.root(async (c) => (await c.get(Desk, {})).act(action, c), ctx);
		assert.equal(result.main, created.main);
		assert.equal(result.works.length, 1);
		assert.equal(result.works[0]?.executor, w.executor);
		assert.equal(result.works[0]?.entries.at(-1)?.text, "Test result");
		await t.host.root(async (c) => {
			const answer = await (await c.get(SessionControl, { session: w.executor! })).answer({ entries: 20 }, c);
			assert.ok(answer.answers.length);
		}, ctx);
	} finally {
		await t.close(ctx);
	}
});

it("keeps questions bound after restart and rejects duplicate answers or forged reports", async () => {
	let server = await testServer({ plugins: [root, TEST_MODEL_PROVIDER] }, ctx);
	try {
		const client = await defaults(server, [
			callAnswer("codemode", {
				code: `return await tools.kd__pivot__executor__ask({id:'wait',period:'wait',text:'Pick a size',choices:['S','M']})`,
			}),
			"Waiting",
			"Done",
		]);
		const work = await client.root(async (c) => {
			const desk = await c.get(Desk, {});
			await desk.act({ op: "start", requestId: "start" }, c);
			await desk.act({ op: "delegate", requestId: "wait", title: "Decide", text: "Ask me" }, c);
			await until(desk.snapshot, (x) => x.works[0]?.status === "waiting", within("waiting", c));
			return (await desk.act({ op: "inspect", requestId: "confirm" }, c)).works[0]!;
		}, ctx);
		assert.ok(work.pending);
		assert.ok(work.executor);
		// Restart with the question pending after the issuing worker has ended its turn.
		await server.host.root(async (root) => {
			const control = await root.get(SessionControl, { session: work.executor! });
			const deadline = within("pending question", root);
			while ((await control.answer({}, deadline)).state === "working")
				await new Promise((resolve) => setTimeout(resolve, 25));
		}, ctx);
		server = await server.restart(ctx);
		const after = await server.client(await owner(server, ctx), ctx);
		await after.root(async (c) => {
			const desk = await c.get(Desk, {});
			const read = await desk.act({ op: "read", requestId: "read", id: "wait", question: work.pending }, c);
			assert.equal(read.works[0]?.pending, work.pending);
			assert.deepEqual(read.works[0]?.unread, []);
			await assert.rejects(
				desk.act({ op: "deliver", id: "wait", requestId: "wrong", text: "S", question: "other" }, c),
			);
			const stopped = await desk.act({ op: "stop", id: "wait", requestId: "stop" }, c);
			assert.equal(stopped.works[0]?.status, "stopped");
			await assert.rejects(
				desk.act({ op: "deliver", id: "wait", requestId: "late", text: "S", question: work.pending }, c),
			);
		}, ctx);
		const other = await server.client({ kind: "worker", session: work.executor }, ctx);
		await other.root(async (c) => {
			const desk = await c.get(Desk, {});
			await assert.rejects(
				desk.act(
					{ op: "complete", id: "wait", period: "wait", requestId: "stale", text: "Done", evidence: "ok" },
					c,
				),
			);
			await assert.rejects(desk.act({ op: "delegate", requestId: "wrong", title: "no", text: "no" }, c));
		}, ctx);
	} finally {
		await server.close(ctx);
	}
});

it("restores an interrupted creation as failed, never starts a second executor", async () => {
	let server = await testServer({ plugins: [root, TEST_MODEL_PROVIDER] }, ctx);
	try {
		const client = await defaults(server, ["ok"]);
		const first = await client.root(
			async (c) => (await c.get(Desk, {})).act({ op: "start", requestId: "start" }, c),
			ctx,
		);
		const action = { op: "delegate", requestId: "interrupted", title: "Interrupted", text: "one" } as const;
		await server.host.root(async (c) => {
			const store = await c.get(Store, {});
			await store.save(
				{
					board: transition(first, action, new Date().toISOString()),
					pending: { phase: "creating", action },
					receipts: [JSON.stringify(["owner", action.requestId])],
				},
				c,
			);
		}, ctx);
		server = await server.restart(ctx);
		const after = await server.client(await owner(server, ctx), ctx);
		await after.root(async (c) => {
			const desk = await c.get(Desk, {});
			const state = await desk.act(action, c);
			assert.equal(state.works.length, 1);
			assert.equal(state.works[0]?.status, "failed");
			assert.equal(state.works[0]?.executor, null);
			assert.equal(state.works[0]?.unread.length, 1);
		}, ctx);
	} finally {
		await server.close(ctx);
	}
});
