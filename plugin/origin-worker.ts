import type { Context } from "@earendil-works/pi-roam/v1";
import { conversationKey, INPUT_ENTRY, inputAuthor } from "@earendil-works/pi-roam/v1/harness";
import { chord, LiveDoc, type ToolExecutionApi } from "@earendil-works/pi-roam/v1/worker";
import { Origins } from "./origin.ts";
import type { Action, State } from "./work.ts";

export async function captureOrigin(api: Pick<ToolExecutionApi, "conversationId" | "commit">, context: Context) {
	return api.commit(async (tx) => {
		const first = (await tx.doc(LiveDoc, api.conversationId)).run?.first;
		if (first === undefined) return;
		const entry = await tx.entry(first);
		if (entry?.kind !== INPUT_ENTRY) return;
		const author = inputAuthor(entry);
		if (author?.kind !== "person") return;
		return { person: author.person, conversation: conversationKey(api.conversationId), entry: first };
	}, context);
}

export async function recordOrigin(
	api: Pick<ToolExecutionApi, "conversationId" | "commit" | "diagnostic">,
	action: Action,
	state: State,
	context: Context,
) {
	const { op, requestId } = action;
	if (op !== "delegate" && op !== "resume" && op !== "deliver") return;
	const workId = op === "delegate" ? requestId : action.id;
	const session = state.main;
	if (!session || !workId) return;
	try {
		const source = await captureOrigin(api, context);
		if (!source) return;
		await chord(
			async (ctx) => (await ctx.get(Origins, { session, workId })).record({ ...source, requestId }, ctx),
			context,
		);
	} catch (error) {
		if (context.abortSignal?.aborted) throw error;
		// Desk already committed the request. A new tool call would duplicate the user's work.
		api.diagnostic({
			severity: "warn",
			code: "pivot_origin_unavailable",
			message: "Work was accepted, but its original message link could not be saved. Do not repeat this action.",
		});
	}
}
