import { BACKGROUND_CONTEXT as ctx, idOf, ThingsList, until, withTicks } from "@earendil-works/pi-roam/v1";
import type { ModelId } from "@earendil-works/pi-roam/v1/providers";
import { Things } from "@earendil-works/pi-roam/v1/server";
import { SessionDefaultsKind } from "@earendil-works/pi-roam/v1/sessions";
import { owner, type TestServer, testModelProvider } from "@earendil-works/pi-roam/v1/testing";
export async function defaults(t: TestServer, script: string[]) {
	const by = await owner(t, ctx);
	const workspace = await t.host.root(async (c) => (await c.get(Things, {})).pi({}, c), ctx);
	const provider = await testModelProvider(t, { workspace, by, script }, ctx);
	const client = await t.client(by, ctx);
	await client.root(async (c) => {
		const list = await c.get(ThingsList, { workspace, kind: SessionDefaultsKind.name, from: "" });
		const [r] = (await until(list.list, (l) => !!l.rows.length, c)).rows;
		const ref = await c.get(SessionDefaultsKind.contract, { workspace, thing: idOf(SessionDefaultsKind, r!)! });
		await withTicks(ref, "edit")!.setFields({ model: { provider, model: "faux-1" as ModelId, thinking: "off" } }, c);
	}, ctx);
	return client;
}
