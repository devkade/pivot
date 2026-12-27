import type { Artifact, Entry, Work } from "./work.ts";

export type Report = { result: Entry; number: number; events: Entry[]; assets: Artifact[] };
// A follow-up while work is in progress is part of that report. Only a terminal
// event ends the group. Standalone assets from a failed run stay discoverable.
export function reportsOf(work: Work) {
	const reports: Report[] = [];
	const attached = new Map<string, Report>();
	const artifacts = new Map(work.artifacts.map((a) => [a.id, a]));
	let events: Entry[] = [];
	for (const entry of work.entries) {
		if (entry.kind === "result") {
			const assets = events.flatMap((e) => (e.kind === "artifact" ? (artifacts.get(e.id) ?? []) : []));
			const report = { result: entry, number: reports.length + 1, events, assets };
			reports.push(report);
			for (const asset of assets) attached.set(asset.id, report);
		}
		if (["failure", "result", "stop"].includes(entry.kind)) events = [];
		else events.push(entry);
	}
	return { reports, attached };
}
export function unreadGroup(work: Work, entry: Entry) {
	if (entry.kind !== "result") return [entry.id];
	const report = reportsOf(work).reports.find((r) => r.result.id === entry.id);
	return [entry.id, ...(report?.assets.map((a) => a.id) ?? [])];
}
export function inboxRows<T extends { work: Work; entry?: Entry; waiting: boolean; unread: boolean }>(rows: T[]) {
	const first = new Map<string, T>();
	for (const row of rows) {
		if (!row.entry || (!row.waiting && !row.unread)) continue;
		const old = first.get(row.work.id);
		if (!old || row.waiting || (!old.waiting && row.entry.at > old.entry!.at)) first.set(row.work.id, row);
	}
	return [...first.values()];
}

// Only chart explicit, comparable quantities. Free-form Markdown stays verbatim.
export function comparisonScale(comparison?: { before: string; after: string }) {
	const quantity =
		/^(\d+(?:\.\d+)?)\s*(%|ms|s|min|h|µs|ns|B|KB|MB|GB|KiB|MiB|GiB|px|fps|kg|g|km|m|cm|mm|초|분|시간|개|건|명|원|회)$/;
	const a = comparison?.before.trim().match(quantity);
	const b = comparison?.after.trim().match(quantity);
	if (!a || !b || a[2] !== b[2]) return;
	const before = Number(a[1]),
		after = Number(b[1]);
	const max = Math.max(before, after);
	if (max > 0 && Number.isFinite(max)) return { before: 100 * (before / max), after: 100 * (after / max) };
}
export function flowSteps(context?: string) {
	if (!context?.startsWith("Flow: ")) return;
	const steps = context.slice(6).split(" → ");
	if (
		steps.length >= 2 &&
		steps.length <= 6 &&
		steps.every((step) => step.trim() && step.length <= 60 && !/[\n\r]/.test(step))
	)
		return steps;
}
