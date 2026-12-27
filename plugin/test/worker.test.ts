import assert from "node:assert/strict";
import { it } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { checkValue, BACKGROUND_CONTEXT as ctx, until } from "@earendil-works/pi-roam/v1";
import { SessionControl } from "@earendil-works/pi-roam/v1/sessions";
import { callAnswer, TEST_MODEL_PROVIDER, testServer, within } from "@earendil-works/pi-roam/v1/testing";
import { Desk } from "../work.ts";
import { workExtension, workRole } from "../worker.ts";
import { defaults } from "./fixture.ts";

const root = fileURLToPath(new URL("../", import.meta.url));
it("exposes separate top-level Work tools and requires the original period and evidence", async () => {
	assert.equal(workRole({ main: null, works: [] }, "ordinary"), null);
	const main = workExtension("main", () => true);
	const executor = workExtension("executor", () => true);
	assert.deepEqual(
		main.tools?.map((t) => t.name),
		["delegate", "inspect", "search", "deliver", "stop", "resume"].map((n) => `kd__pivot__main__${n}`),
	);
	assert.deepEqual(
		executor.tools?.map((t) => t.name),
		["progress", "ask", "block", "publish", "complete"].map((n) => `kd__pivot__executor__${n}`),
	);
	for (const tool of [...(main.tools ?? []), ...(executor.tools ?? [])]) assert.equal(tool.scope, "main");
	assert.equal(main.namespace?.name, "kd__pivot__main");
	const prompt = main.sections?.[0];
	assert.ok(prompt);
	const input = { agent: { callable: main.tools } } as Parameters<typeof prompt.render>[0];
	assert.match((await prompt.render(input, ctx)) ?? "", /Pivot Main/);
	const branch = workExtension("main", () => false);
	assert.equal(await branch.sections?.[0]?.render(input, ctx), undefined);
	const complete = executor.tools?.find((t) => t.name.endsWith("__complete"));
	assert.ok(complete);
	const args = { id: "w", text: "Result", evidence: "proof" };
	assert.ok(checkValue(complete.parameters, args));
	assert.ok(checkValue(complete.parameters, { ...args, period: "p", evidence: "   " }));
	assert.equal(checkValue(complete.parameters, { ...args, period: "p" }), undefined);
});

for (const report of [true, false])
	it(
		report
			? "nudges before accepting an explicit report with distinct IDs inside one script"
			: "records a failed run when the executor ignores the reminder",
		async () => {
			const server = await testServer({ plugins: [root, TEST_MODEL_PROVIDER] }, ctx);
			try {
				const client = await defaults(server, [
					"A premature answer",
					report
						? callAnswer("codemode", {
								code: `const args = {id:'job', period:'job', text:'proof'};
const progress = tools.kd__pivot__executor__progress;
let rejected = false;
try { await progress({...args, period:'old'}) } catch { rejected = true }
if (!rejected) throw new Error('accepted stale period');
await progress(args);
return await tools.kd__pivot__executor__complete({...args, evidence:'checked'})`,
							})
						: "Still no report",
					"done",
				]);
				await client.root(async (c) => {
					const desk = await c.get(Desk, {});
					await desk.act({ op: "start", requestId: "start" }, c);
					await desk.act({ op: "delegate", requestId: "job", title: "Research", text: "Check this" }, c);
					const state = await until(
						desk.snapshot,
						(s) => s.works[0]?.status === (report ? "completed" : "failed"),
						within("executor report", c),
					);
					// Let Desk finish notifying Main before the test closes the worker.
					await desk.act({ op: "inspect", requestId: "finish" }, c);
					const session = state.works[0]?.executor;
					assert.ok(session);
					await server.host.root(async (root) => {
						for (const target of [session, state.main!]) {
							const control = await root.get(SessionControl, { session: target });
							const deadline = within("executor idle", root);
							while ((await control.answer({}, deadline)).state === "working") await delay(25);
						}
					}, ctx);
					const idle = within("worker shutdown", c);
					while ((await server.workers(idle))[session]) await delay(30, undefined, { signal: idle.abortSignal });
					const entries = state.works[0]?.entries;
					assert.deepEqual(
						entries?.map((e) => e.kind),
						report ? ["request", "progress", "result"] : ["request", "failure"],
					);
					if (report) {
						assert.notEqual(entries?.[1]?.id, entries?.[2]?.id);
						assert.match(entries?.[1]?.id ?? "", /^[\w-]+$/);
					}
				}, ctx);
			} finally {
				await server.close(ctx);
			}
		},
	);
