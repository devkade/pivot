import { createHash } from "node:crypto";
import {
	allow,
	arr,
	type Context,
	constant,
	contribute,
	defineFacet,
	deny,
	obj,
	opt,
	type Schema,
	str,
	until,
} from "@earendil-works/pi-roam/v1";
import { conversationId, conversationKey } from "@earendil-works/pi-roam/v1/harness";
import {
	admitBySessionAccess,
	type ConversationId,
	type Cursor,
	chord,
	defineDoc,
	defineExtension,
	type Extension,
	GenerationTask,
	hook,
	LiveDoc,
	section,
	WorkerBusy,
	WorkerRuntime,
} from "@earendil-works/pi-roam/v1/worker";
import {
	answered,
	defineTool,
	HarnessPlugins,
	SessionHarness,
	SessionSettings,
} from "@earendil-works/pi-roam/v1/worker/harness";
import { Status, Update } from "./contract.ts";
import { Announce } from "./notice.ts";
import { recordOrigin } from "./origin-worker.ts";
import { pivotPlugin } from "./plugin.ts";
import { assignment, EXECUTOR, MAIN, matchesAssignment, REMINDER } from "./prompt.ts";
import { type Action, Desk, Details, Kind, Notice, State } from "./work.ts";

const mainNamespace = {
	name: "kd__pivot__main",
	description: "Pivot: update this session. In Pivot Main, delegate, inspect, search, deliver, stop and resume Work.",
};
const Latest = defineDoc<{ text: string }>({
	kind: pivotPlugin.id("latest"),
	scope: "session",
	version: 1,
	initial: () => ({ text: "" }),
	checkpointWhen: () => true,
});
export default defineFacet((host, self) => {
	host.serve(
		Status,
		(_params, _principal, _admitted, object) => {
			const harness = object.registry(SessionHarness);
			object.retryOn(harness);
			const update = object.follow(harness, async (open, observer, ctx) => {
				await open.durable.commit(async (tx) => {
					await tx.doc(Latest);
				}, ctx);
				return (await open.durable.observeDoc(Latest, observer, ctx))!;
			});
			return { update: () => update };
		},
		{ admit: admitBySessionAccess(Status) },
	);
	host.serve(
		Announce,
		(_params, _principal, _admitted, object) => {
			const harness = object.registry(SessionHarness);
			const settings = object.registry(SessionSettings);
			return {
				post: async ({ requestId, ...data }, ctx) => {
					const open = await until(harness, (h) => !!h, ctx);
					const current = await until(settings, (v) => v !== undefined, ctx);
					if (!open || open.closing || !current?.known || current.ended)
						throw new Error("Pivot: Main unavailable");
					const main =
						(await open.durable.conversation(conversationId(current.main), ctx)) ??
						(await open.durable.root(ctx));
					if (conversationKey(main.id) !== current.main) throw new Error("Pivot: missing Main conversation");
					await main.commit(async (tx) => {
						await main.admit(tx, {
							type: "write",
							requestId: `pivot:${requestId}`,
							entry: { kind: Notice.kind, data },
						});
					}, ctx);
					return null;
				},
			};
		},
		{ admit: (_p, principal) => constant(principal.kind === "server" ? allow({}) : deny("Pivot: server only")) },
	);
	const updates = defineExtension({
		name: pivotPlugin.id("updates"),
		namespace: mainNamespace,
		tools: [
			defineTool({
				name: "kd__pivot__main__update",
				scope: "main",
				description: "Set a short update visible to readers of this session in Pivot. Empty text clears it.",
				parameters: Update,
				structuredOutputSchema: Update,
				execute: async ({ text }, api, ctx) => {
					await api.commit(async (tx) => {
						(await tx.doc(Latest)).text = text.trim();
					}, ctx);
					return answered({ text: text.trim() });
				},
			}),
		],
	});
	self.contribute(HarnessPlugins, [updates]);
	contribute(host, pivotPlugin.id("work"), (part) => {
		const session = part.registry(WorkerRuntime);
		const settings = part.registry(SessionSettings);
		// Durable publishes run-end hooks after commit. Keep the worker up through the failure receipt.
		const reports = part.writable(0);
		part.contribute(WorkerBusy, reports);
		const snapshot = part.get(Desk, {}).snapshot;
		const installed = part.writable<readonly Extension[]>([]);
		part.contribute(HarnessPlugins, installed);
		const primary = (id: ConversationId) => {
			const now = settings.value;
			return now?.known === true && now.main === conversationKey(id);
		};
		const role = part.derive([snapshot, session], ([state, worker]) => workRole(state, worker.session));
		part.on(role, ({ value }) => {
			installed.set(value ? [workExtension(value, primary, (delta) => reports.set(reports.value + delta))] : []);
		});
	});
});

type Role = "main" | "executor";
export function workRole(state: State, session: string): Role | null {
	if (!state.main) return null;
	if (state.main === session) return "main";
	return state.works.length === 1 && state.works[0]?.executor === session ? "executor" : null;
}

// Code mode nested calls have IDs like parent/c1. Keep the full identity across retries and URL routes.
function requestId(task: number, call: string) {
	return createHash("sha256")
		.update(JSON.stringify([task, call]))
		.digest("base64url");
}

function act(action: Action, context: Context) {
	return chord(async (ctx) => (await ctx.get(Desk, {})).act(action, ctx), context);
}

const id = str({ min: 1, max: 200, pattern: "^\\S+$" });
const text = str({ min: 1, pattern: "\\S" });
const report = { id, period: id, text };

export function workExtension(role: Role, primary: (id: ConversationId) => boolean, busy?: (delta: number) => void) {
	const main = role === "main";
	const namespace = `kd__pivot__${role}`;
	function tool(
		op: Action["op"] | "search",
		description: string,
		parameters: Schema<Partial<Action> & { query?: string }>,
	) {
		return defineTool({
			name: `${namespace}__${op}`,
			scope: "main",
			description,
			parameters,
			structuredOutputSchema: State,
			replay: "safe",
			execute: async (args, api, context) => {
				if (!primary(api.conversationId)) throw new Error("Use the session's main conversation for Pivot Work");
				const { query, ...fields } = args;
				if (!main) {
					const entry = await api.commit(async (tx) => {
						const first = (await tx.doc(LiveDoc, api.conversationId)).run?.first;
						return first === undefined ? undefined : tx.entry(first);
					}, context);
					if (!matchesAssignment(entry, fields))
						throw new Error("Use the exact id and period from this run's Pivot assignment");
				}
				const action: Action = {
					...fields,
					op: op === "search" ? "inspect" : op,
					requestId: requestId(api.taskId, api.callId),
				};
				const state = await act(action, context);
				if (main) await recordOrigin(api, action, state, context);
				if (op === "inspect" && fields.id)
					return answered({ ...state, works: state.works.filter((w) => w.id === fields.id) });
				if (op === "search" && query) {
					const match = query.trim().toLowerCase();
					return answered({
						...state,
						works: state.works.filter((w) =>
							[
								w.id,
								w.title,
								w.objective,
								w.status,
								w.project,
								...w.entries.flatMap((e) => [e.text, e.evidence]),
								...w.artifacts.flatMap((a) => [a.title, a.ref, a.summary]),
							].some((s) => s.toLowerCase().includes(match)),
						),
					});
				}
				return answered(state);
			},
		});
	}
	return defineExtension({
		name: pivotPlugin.id("orchestration"),
		namespace: main
			? mainNamespace
			: {
					name: namespace,
					description: "Pivot Executor: report progress, questions, blockers, artifacts and completion.",
				},
		sections: [
			section("pivot_work", ({ conversationId, agent }) =>
				primary(conversationId) &&
				agent.callable.some((t) => t.name === `${namespace}__${main ? "delegate" : "complete"}`)
					? main
						? MAIN
						: EXECUTOR
					: undefined,
			),
		],
		tools: main
			? [
					tool(
						"delegate",
						"Start independent Work. Supply the objective in text and optionally a Pi project workspace ID (empty or omitted for scratch).",
						obj({ title: text, text, project: opt(str({ pattern: "^\\S*$" })) }),
					),
					tool(
						"inspect",
						"Read all Work or one by ID, including its executor, pending question, reports and artifacts.",
						obj({ id: opt(id) }),
					),
					tool(
						"search",
						"Find Work by case-insensitive substring across requests, status, reports and artifacts.",
						obj({ query: text }),
					),
					tool(
						"deliver",
						"Send instructions or answer a pending question. Supply its exact pending entry ID in question when waiting.",
						obj({ id, text, question: opt(id) }),
					),
					tool("stop", "Stop one active Work, optionally explaining why.", obj({ id, text: opt(text) })),
					tool("resume", "Continue completed or failed Work with a new request.", obj({ id, text })),
				]
			: [
					tool("progress", "Report a meaningful milestone.", obj(report)),
					tool(
						"ask",
						"Pause for a decision. Supply one question in text, Use details.context and details.options with label, benefit, cost, and details.recommendation matching one label, or simple choices.",
						obj({ ...report, choices: opt(arr(text)), details: opt(Details) }),
					),
					tool("block", "Pause with an explanation of the obstacle and what would resolve it.", obj(report)),
					tool(
						"publish",
						"Attach an artifact with a summary in text. Use a raw Pi thing ID for document/widget, an absolute or relative path for file, a commit/path or diff for git, and an HTTPS URL for link.",
						obj({ ...report, title: text, kind: Kind, ref: text }),
					),
					tool(
						"complete",
						"Submit the final result in text with concrete verification evidence. Include useful details.findings, details.comparison (before and after) and details.limits when available.",
						obj({ ...report, evidence: text, details: opt(Details) }),
					),
				],
		hooks: main
			? []
			: [
					hook(GenerationTask, {
						async onYield(_answer, api, context) {
							if (!primary(api.conversationId)) return;
							const first = (await api.snapshot(LiveDoc, api.conversationId, context))?.run?.first;
							if (first === undefined) return;
							const entry = await api.entry(first, context);
							const state = await chord(async (ctx) => (await ctx.get(Desk, {})).snapshot.value, context);
							if (!assignment(entry, state)) return;
							// A single nudge avoids an unbounded generation loop if the model ignores its tools.
							let cursor: Cursor | undefined;
							do {
								const page = await api.entries({ minEntryId: first }, 32, cursor, context);
								if (page.items.some((e) => e.model?.some((m) => m.role === "user" && m.content === REMINDER)))
									return;
								cursor = page.next;
							} while (cursor !== undefined);
							return { kind: "continue", continue: REMINDER };
						},
						async onRunEnd(end, api, context) {
							if (!primary(api.conversationId) || end.first === undefined) return;
							busy?.(1);
							try {
								// Stop sets Work to stopped before aborting its session. Only a still-running assignment can fail.
								const entry = await api.entry(end.first, context);
								await chord(async (ctx) => {
									const desk = await ctx.get(Desk, {});
									const work = assignment(entry, desk.snapshot.value);
									if (work)
										await desk.act(
											{
												op: "fail",
												requestId: requestId(end.taskId, `failure:${work.period}`),
												id: work.id,
												period: work.period,
												text:
													end.kind === "answered"
														? "Executor returned without submitting a result, question or blocker."
														: `Executor run ended without an answer (${end.reason}).`,
											},
											ctx,
										);
								}, context);
							} finally {
								busy?.(-1);
							}
						},
					}),
				],
	});
}
