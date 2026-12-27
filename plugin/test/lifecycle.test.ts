import assert from "node:assert/strict";
import { it } from "node:test";
import { transition } from "../lifecycle.ts";
import type { Action, State, Work } from "../work.ts";

const now = "2026-04-01T00:00:00Z";
const delegate: Action = { op: "delegate", requestId: "a", title: "Study", text: "Compare options", project: "p" };
const created = transition({ main: null, works: [] }, delegate, now);
const running: State = {
	...created,
	works: created.works.map((w) => ({ ...w, status: "running", executor: "session" as Work["executor"] })),
};
function act(state: State, op: Action["op"], extra: Partial<Action> = {}) {
	return transition(state, { op, requestId: op, id: "a", period: "a", text: "Details", ...extra }, now);
}
function first(state: State) {
	const item = state.works[0];
	assert.ok(item);
	return item;
}

it("records a request before the server links an executor", () => {
	const w = first(created);
	assert.equal(w.status, "created");
	assert.equal(w.executor, null);
	assert.equal(w.id, "a");
	assert.equal(w.period, "a");
	assert.equal(w.objective, delegate.text);
	assert.deepEqual(w.entries, [{ id: "a", kind: "request", text: delegate.text, at: now, choices: [], evidence: "" }]);
	assert.throws(() => act(created, "progress"));
	assert.throws(() => transition(created, delegate, now));
	assert.throws(() => act(running, "deliver", { id: "missing" }));
	assert.throws(() => act(running, "resume"));
});

it("ties each reply to its pending entry even after reading", () => {
	for (const op of ["ask", "block"] as const) {
		const waiting = act(running, op, { choices: ["A", "B"] });
		assert.equal(first(waiting).status, "waiting");
		assert.deepEqual(first(waiting).unread, [op]);
		if (op === "ask") assert.deepEqual(first(waiting).entries.at(-1)?.choices, ["A", "B"]);
		assert.throws(() => act(waiting, "deliver"));
		assert.throws(() => act(waiting, "deliver", { question: "other" }));
		assert.throws(() => act(waiting, "ask", { requestId: "another" }));
		assert.throws(() => act(waiting, "complete", { evidence: "tests" }));
		const read = act(waiting, "read", { question: op });
		assert.equal(first(read).pending, op);
		assert.deepEqual(first(read).unread, []);
		const answered = act(read, "deliver", { question: op });
		assert.equal(first(answered).pending, "");
		assert.equal(first(answered).status, "running");
		assert.notEqual(first(answered).period, first(waiting).period);
		assert.throws(() => act(answered, "fail", { requestId: "late-run-end" }));
		assert.equal(first(answered).entries.at(-1)?.kind, "answer");
		assert.throws(() => act(answered, "deliver", { question: op, requestId: "late" }));
	}
});

it("requires evidence, preserves artifacts and marks only the selected entry read", () => {
	const progress = act(running, "progress");
	assert.deepEqual(first(progress).unread, []);
	assert.throws(() => act(progress, "progress"));
	const artifact = { title: "Report", kind: "file", ref: "report.md" } as const;
	assert.throws(() => act(progress, "publish", { ...artifact, ref: " " }));
	const published = act(progress, "publish", artifact);
	assert.throws(() => act(published, "complete"));
	assert.throws(() => act(published, "complete", { evidence: " " }));
	const done = act(published, "complete", { evidence: "2 checks" });
	assert.equal(first(done).status, "completed");
	assert.equal(first(done).entries.at(-1)?.evidence, "2 checks");
	assert.deepEqual(first(done).artifacts, [{ ...artifact, id: "publish", summary: "Details" }]);
	assert.deepEqual(first(act(done, "read", { question: "publish" })).unread, ["complete"]);
	assert.deepEqual(first(done).unread, ["publish", "complete"]);
	assert.throws(() => act(done, "read", { question: "unknown" }));
	assert.throws(() => act(done, "complete", { requestId: "again", evidence: "2 checks" }));
});

it("starts a new period on the same executor and rejects stale reports", () => {
	for (const end of ["complete", "fail"] as const) {
		const ended = act(running, end, { evidence: "logs" });
		const resumed = act(ended, "resume");
		assert.equal(first(resumed).executor, "session");
		assert.equal(first(resumed).period, "resume");
		assert.equal(first(resumed).status, "running");
		for (const op of ["progress", "ask", "block", "publish", "complete", "fail"] as const) {
			const fields = {
				requestId: "new",
				title: "Report",
				kind: "file",
				ref: "report.md",
				evidence: "logs",
			} as const;
			assert.throws(() => act(resumed, op, fields), /period/);
			assert.doesNotThrow(() => act(resumed, op, { ...fields, period: "resume" }));
		}
	}
});

it("stops only the selected work permanently without mutating prior snapshots", () => {
	const pair = transition(act(running, "ask"), { ...delegate, requestId: "b" }, now);
	const before = structuredClone(pair);
	const stopped = act(pair, "stop");
	assert.deepEqual(pair, before);
	assert.equal(stopped.works[1], pair.works[1]);
	assert.equal(first(stopped).status, "stopped");
	assert.equal(first(stopped).pending, "");
	assert.deepEqual(first(stopped).unread, []);
	for (const op of ["deliver", "resume", "progress", "complete", "fail"] as const)
		assert.throws(() => act(stopped, op, { evidence: "logs" }));
});

it("keeps raw references and rejects mismatched formats", () => {
	for (const [kind, ref] of [
		["document", "doc-1"],
		["widget", "widget-1"],
		["file", "/tmp/report.md"],
		["file", "./notes.md"],
		["git", "HEAD:notes.md"],
		["git", "diff --git a/foo b/foo"],
		["link", "https://example.org/"],
	] as const) {
		const result = act(running, "publish", { kind, ref, title: "Summary" });
		assert.equal(first(result).artifacts[0]?.ref, ref);
	}
	for (const [kind, ref] of [
		["document", "document:abc"],
		["widget", "https://example.org/widget"],
		["file", "file:///tmp/file"],
		["link", "http://example.org"],
		["link", "https://"],
	] as const)
		assert.throws(() => act(running, "publish", { kind, ref, title: "Summary" }));
});

it("requires instructions on delivery and resume", () => {
	assert.throws(() => act(running, "deliver", { text: " " }));
	assert.equal(first(act(running, "deliver")).entries.at(-1)?.kind, "request");
	assert.throws(() => act(act(running, "fail"), "resume", { text: " " }));
});

it("makes interrupted creation retryable with no executor to resume yet", () => {
	const failed = act(created, "fail");
	assert.equal(first(failed).status, "failed");
	assert.equal(first(failed).executor, null);
	assert.equal(first(act(failed, "resume")).status, "running");
});

import { inboxRows, reportsOf } from "../reports.ts";

it("binds each report to its own assets and acknowledgements across a resume", () => {
	const asset = { kind: "file" as const, ref: "one.txt", title: "first" };
	const one = act(act(running, "publish", asset), "complete", { evidence: "ok" });
	const two = act(
		act(act(one, "resume"), "publish", { ...asset, period: "resume", requestId: "second-file" }),
		"complete",
		{ period: "resume", requestId: "second", evidence: "ok" },
	);
	const work = first(two);
	const { reports, attached } = reportsOf(work);
	assert.deepEqual(
		reports.map((r) => r.assets.map((a) => a.id)),
		[["publish"], ["second-file"]],
	);
	assert.equal(attached.get("publish")?.number, 1);
	assert.deepEqual(first(act(two, "read", { question: "second" })).unread, ["publish", "complete"]);
	const rows = reports.toReversed().map((r) => ({ work, entry: r.result, waiting: false, unread: true }));
	assert.equal(inboxRows(rows)[0]?.entry.id, "second");
	assert.equal(inboxRows(rows).length, 1);
	assert.equal(inboxRows([...rows, { ...rows[1]!, waiting: true, unread: false }])[0]?.waiting, true);
});
it("keeps failed-run materials separate and validates recommended choices", () => {
	const file = act(running, "publish", { kind: "file", ref: "x", title: "old" });
	const retry = act(act(act(file, "fail"), "resume"), "complete", { period: "resume", evidence: "ok" });
	assert.equal(reportsOf(first(retry)).attached.size, 0);
	assert.throws(() => act(running, "ask", { choices: ["A"], details: { recommendation: "B" } }));
	const details = { context: "cost", options: [{ label: "A", benefit: "simple", cost: "slow" }], recommendation: "A" };
	const question = first(act(running, "ask", { details })).entries.at(-1);
	assert.deepEqual(question?.choices, ["A"]);
	assert.deepEqual(question?.details, details);
});
