import {
	arr,
	method,
	nul,
	obj,
	oneOf,
	opt,
	Server,
	SessionId,
	type Static,
	str,
	union,
} from "@earendil-works/pi-roam/v1";
import { pivotPlugin } from "./plugin.ts";
export const Kind = oneOf("document", "widget", "file", "git", "link");
export const Artifact = obj({ id: str(), title: str(), kind: Kind, ref: str(), summary: str() });
const label = str({ min: 1, max: 1000, pattern: "\\S" });
export const Details = obj({
	comparison: opt(obj({ before: label, after: label })),
	findings: opt(arr(label)),
	limits: opt(arr(label)),
	context: opt(label),
	options: opt(arr(obj({ label, benefit: label, cost: label }))),
	recommendation: opt(label),
});
const entryFields = {
	id: str(),
	kind: oneOf("request", "progress", "question", "answer", "blocked", "result", "failure", "stop", "artifact"),
	text: str(),
	at: str(),
	choices: arr(str()),
	evidence: str(),
};
export const Entry = obj({ ...entryFields, details: opt(Details) });
const workFields = {
	id: str(),
	title: str(),
	objective: str(),
	project: str(),
	status: oneOf("created", "running", "waiting", "completed", "failed", "stopped"),
	executor: union([SessionId, nul()]),
	period: str(),
	pending: str(),
	entries: arr(obj(entryFields)),
	artifacts: arr(Artifact),
	unread: arr(str()),
};
export const Work = obj({ ...workFields, entries: arr(Entry) });
export type Work = Static<typeof Work>;
export type Entry = Static<typeof Entry>;
export type Artifact = Static<typeof Artifact>;
export const State = obj({ main: union([SessionId, nul()]), works: arr(Work) });
export type State = Static<typeof State>;
const actionFields = {
	op: oneOf(
		"start",
		"delegate",
		"deliver",
		"resume",
		"stop",
		"read",
		"progress",
		"ask",
		"block",
		"publish",
		"complete",
		"fail",
		"inspect",
	),
	requestId: str({ min: 1, max: 200 }),
	id: opt(str()),
	title: opt(str()),
	text: opt(str()),
	project: opt(str()),
	question: opt(str()),
	choices: opt(arr(str())),
	evidence: opt(str()),
	kind: opt(Kind),
	ref: opt(str()),
	period: opt(str()),
};
export const Action = obj({ ...actionFields, details: opt(Details) });
export const firstVersion = {
	state: obj({ main: union([SessionId, nul()]), works: arr(obj(workFields)) }),
	action: obj(actionFields),
};
export type Action = Static<typeof Action>;
export const Desk = pivotPlugin.remote("desk", {
	version: 2,
	params: {},
	hostAddress: () => Server(),
	admission: obj({}),
	state: { snapshot: State },
	methods: { act: method(Action, State) },
});
export type NoticeData = { work: string; entry: string; title: string; kind: Entry["kind"]; summary: string };
export const Notice = pivotPlugin.entry<NoticeData>("notice");
