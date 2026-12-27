import { unreadGroup } from "./reports.ts";
import type { Action, Artifact, Entry, State, Work } from "./work.ts";

function required(value: string | undefined, field: string): string {
	if (!value?.trim()) throw new Error(`${field} is required`);
	return value;
}

function artifact(action: Action, summary: string): Artifact {
	const { kind, requestId: id } = action;
	if (!kind) throw new Error("Artifact kind is required");
	const ref = required(action.ref, "ref");
	if (kind === "link" && (!/^https:\/\/[^/\s]/i.test(ref) || !URL.canParse(ref)))
		throw new Error("Expected an HTTPS URL");
	if ((kind === "document" || kind === "widget") && /[\s:/?#\\]/.test(ref)) throw new Error("Expected a raw thing ID");
	if (kind === "file" && /^[a-z][a-z0-9+.-]*:\/\//i.test(ref.trim())) throw new Error("Expected a file path");
	return { id, kind, ref, title: required(action.title, "title"), summary };
}

export function transition(state: State, action: Action, now: string): State {
	const { op, requestId: id } = action;
	required(id, "requestId");
	const entry = (kind: Entry["kind"], text = required(action.text, "text")): Entry => ({
		id,
		kind,
		text,
		at: now,
		choices: kind === "question" ? [...(action.details?.options?.map((o) => o.label) ?? action.choices ?? [])] : [],
		...(action.details ? { details: action.details } : {}),
		evidence: action.evidence ?? "",
	});
	if (op === "delegate") {
		if (state.works.some((w) => w.id === id)) throw new Error("Duplicate work ID");
		const request = entry("request");
		const work: Work = {
			id,
			title: required(action.title, "title"),
			objective: request.text,
			project: action.project ?? "",
			status: "created",
			executor: null,
			period: id,
			pending: "",
			entries: [request],
			artifacts: [],
			unread: [],
		};
		return { ...state, works: [...state.works, work] };
	}
	const work = state.works.find((w) => w.id === action.id);
	if (!work) throw new Error("Unknown work");
	const next = { ...work };
	const finish = (): State => ({ ...state, works: state.works.map((w) => (w === work ? next : w)) });
	if (op === "read") {
		const target = required(action.question, "entry ID");
		const entry = work.entries.find((e) => e.id === target);
		if (!entry) throw new Error("Unknown entry");
		const ids = unreadGroup(work, entry);
		next.unread = work.unread.filter((item) => !ids.includes(item));
		return finish();
	}
	if (work.entries.some((e) => e.id === id)) throw new Error("Duplicate entry ID");
	let report: Entry;
	switch (op) {
		case "resume":
			if (work.status !== "completed" && work.status !== "failed")
				throw new Error("Only completed or failed work can resume");
			next.period = id;
			next.status = "running";
			report = entry("request");
			break;
		case "stop":
			if (!["created", "running", "waiting"].includes(work.status)) throw new Error("Work is no longer active");
			next.status = "stopped";
			report = entry("stop", action.text ?? "");
			break;
		case "deliver":
			if (work.status !== "running" && work.status !== "waiting") throw new Error("Work cannot receive input");
			if ((action.question ?? "") !== work.pending) throw new Error("Question does not match pending entry");
			next.status = "running";
			// Fence the old run before a fast reply wakes the executor. Its run-end hook can still arrive.
			next.period = `${work.id}.${work.entries.length}`;
			report = entry(work.pending ? "answer" : "request");
			break;
		default:
			if (
				(work.status !== "running" && !(op === "fail" && work.status === "created")) ||
				action.period !== work.period
			)
				throw new Error("Report requires the current running period");
			switch (op) {
				case "progress":
					report = entry("progress");
					break;
				case "ask":
				case "block": {
					const labels = action.details?.options?.map((o) => o.label) ?? action.choices ?? [];
					if (
						new Set(labels).size !== labels.length ||
						(action.details?.recommendation && !labels.includes(action.details.recommendation))
					)
						throw new Error("Choices must be distinct and contain the recommendation");
					next.status = "waiting";
					next.pending = id;
					report = entry(op === "ask" ? "question" : "blocked");
					break;
				}
				case "publish":
					report = entry("artifact");
					next.artifacts = [...work.artifacts, artifact(action, report.text)];
					break;
				case "complete":
					required(action.evidence, "evidence");
					next.status = "completed";
					report = entry("result");
					break;
				case "fail":
					next.status = "failed";
					report = entry("failure");
					break;
				default:
					throw new Error("Unsupported lifecycle action");
			}
			if (op !== "progress") next.unread = [...work.unread, id];
	}
	if (work.pending && next.status !== "waiting") {
		next.pending = "";
		next.unread = work.unread.filter((item) => item !== work.pending);
	}
	next.entries = [...work.entries, report];
	return finish();
}
