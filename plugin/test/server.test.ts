import assert from "node:assert/strict";
import { it } from "node:test";
import { fileURLToPath } from "node:url";
import { BACKGROUND_CONTEXT as ctx, until } from "@earendil-works/pi-roam/v1";
import { MyPreferences } from "@earendil-works/pi-roam/v1/preferences";
import { owner, TEST_MODEL_PROVIDER, testHarness, testServer, within } from "@earendil-works/pi-roam/v1/testing";
import { fauxAssistantMessage, fauxText, fauxToolCall } from "@earendil-works/pi-roam/v1/worker";
import { Main, Status } from "../contract.ts";

const root = fileURLToPath(new URL("../", import.meta.url));
it("keeps the selected session and its update across a worker restart", async () => {
	const t = await testServer({ plugins: [root, TEST_MODEL_PROVIDER] }, ctx);
	try {
		const person = await owner(t, ctx);
		const client = await t.client(person, ctx);
		const h = await testHarness(t, { plugins: [root], settings: "agent thing" }, ctx);
		try {
			await client.root(async (c) => {
				const prefs = await c.get(MyPreferences, { key: Main.name });
				await prefs.set({ version: 1, value: h.session }, c);
			}, ctx);
			h.respond([
				fauxAssistantMessage(
					[fauxToolCall("codemode", { code: 'return await tools.kd__pivot__main__update({text:"Ready"})' })],
					{ stopReason: "toolUse" },
				),
				fauxAssistantMessage([fauxText("ok")]),
			]);
			await h.ask("update", ctx);
			assert.equal(h.results()[0]?.isError, false);
			await h.restart(ctx);
			await client.root(async (c) => {
				const prefs = await c.get(MyPreferences, { key: Main.name });
				await until(prefs.current, (x) => x.value === h.session, within("Main", c));
			}, ctx);
			await h.host.root(async (c) => {
				const status = await c.get(Status, { session: h.session });
				await until(status.update!, (x) => x.text === "Ready", within("update", c));
			}, ctx);
		} finally {
			await h.close(ctx);
		}
	} finally {
		await t.close(ctx);
	}
});
