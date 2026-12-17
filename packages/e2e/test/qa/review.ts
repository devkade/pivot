// Inputs come from the test owner, never from the candidate or its reviewer.
export interface Requirement {
  readonly ticket: string;
  readonly revision: number;
  readonly intent: string;
  readonly criteria: readonly {
    readonly id: string;
    readonly expected: string;
    readonly surface: string;
    readonly expectedCount?: number;
    readonly phase?: Event["phase"];
  }[];
}

export interface Run {
  readonly id: string;
  readonly target: string;
  readonly profile: "dev" | "prod";
}

export interface Event {
  readonly id: string;
  readonly parent?: string;
  readonly criterion: string;
  readonly surface: string;
  readonly phase: "input" | "decision" | "execution" | "result" | "delivery";
  readonly status: "observed" | "missing";
  readonly elapsedMs: number;
  readonly count?: number;
  // Synthetic fixture content only. Never interpolate production messages or credentials.
  readonly sample?: string;
}

export type Verdict = "pass" | "fail" | "unknown" | "not_run";
/** One reviewer observation: the criterion, the record it reads and the literal output seen. */
export interface ReviewObservation {
  readonly claim: string;
  readonly source: string;
  readonly output: string;
}
export interface Judgment {
  readonly criterion: string;
  readonly verdict: Verdict;
  readonly evidence: readonly string[];
}

function check(condition: unknown, reason: string): asserts condition {
  if (!condition) throw new Error(`QA: ${reason}`);
}

/** A fresh scope per Ticket revision and target. IDs resolve only inside this run. */
export function review(spec: Requirement, run: Run) {
  check(spec.ticket.trim() && spec.intent.trim() && run.id.trim() && run.target.trim(), "missing identity or intent");
  check(Number.isSafeInteger(spec.revision) && spec.revision > 0, "invalid revision");
  check(spec.criteria.length > 0 && spec.criteria.length <= 8, "expected one to eight criteria per review");
  const requirements = Object.freeze(spec.criteria.map(c => Object.freeze({ ...c })));
  const criteria = new Map(requirements.map(c => [c.id, c]));
  check(criteria.size === spec.criteria.length && spec.criteria.every(c => c.id.trim() && c.expected.trim() && c.surface.trim()), "invalid criteria");
  for (const { expectedCount } of requirements) {
    check(expectedCount === undefined || (Number.isSafeInteger(expectedCount) && expectedCount >= 0), "invalid expected count");
  }
  const events = new Map<string, Event>();
  const { intent } = spec;
  const { profile } = run;
  const scope = `${encodeURIComponent(spec.ticket)}@${spec.revision}/${encodeURIComponent(run.target)}/${encodeURIComponent(run.id)}`;

  function record(event: Event) {
    check(event.id.trim() && !events.has(event.id), "duplicate or empty event");
    check(criteria.has(event.criterion) && event.surface.trim(), "unknown criterion or surface");
    check(Number.isFinite(event.elapsedMs) && event.elapsedMs >= 0, "invalid elapsed time");
    if (event.parent !== undefined) check(events.get(event.parent)?.criterion === event.criterion, "missing or unrelated parent");
    const { id, parent, criterion, surface, phase, status, elapsedMs } = event;
    const count = status === "observed" ? event.count : undefined;
    check(count === undefined || (Number.isSafeInteger(count) && count >= 0), "invalid count");
    const metadata = { id, ...(parent === undefined ? {} : { parent }), criterion, surface, phase, status, elapsedMs, ...(count === undefined ? {} : { count }) };
    const sample = profile === "dev" && status === "observed" ? event.sample : undefined;
    events.set(id, Object.freeze(sample === undefined ? metadata : { ...metadata, sample }));
  }

  function context() {
    return { scope, intent, criteria: requirements, events: [...events.values()].map(({ sample, ...meta }) => ({ ...meta, available: sample !== undefined })) };
  }

  function open(id: string) {
    const event = events.get(id);
    check(event, "unknown evidence");
    return event;
  }

  function judge(input: { readonly scope: string; readonly findings: readonly Judgment[] }) {
    check(input.scope === scope, "stale review");
    const seen = new Set<string>();
    const observations: ReviewObservation[] = [];
    const results = input.findings.map(finding => {
      const criterion = criteria.get(finding.criterion);
      check(criterion && !seen.has(criterion.id), "unknown or duplicate finding");
      seen.add(criterion.id);
      check(["pass", "fail", "unknown", "not_run"].includes(finding.verdict), "invalid verdict");
      const ids = new Set(finding.evidence);
      check(ids.size === finding.evidence.length, "duplicate evidence");
      const evidence = finding.evidence.map(open);
      check(evidence.every(e => e.criterion === criterion.id), "unrelated evidence");
      // Evaluate all observations of a count, even when the reviewer cited only a later success.
      const candidates = criterion.expectedCount === undefined ? evidence : [...events.values()].filter(e => e.criterion === criterion.id);
      const direct = candidates.filter(e => e.surface === criterion.surface && (!criterion.phase || criterion.phase === e.phase)
        && (criterion.expectedCount === undefined ? e.sample?.trim() : e.count !== undefined));
      const mismatched = direct.find(e => criterion.expectedCount !== undefined && e.count !== criterion.expectedCount);
      for (const event of direct) ids.add(event.id);
      let verdict = finding.verdict;
      if (verdict !== "not_run") {
        if (!direct.length) verdict = "unknown";
        else if (criterion.expectedCount !== undefined) verdict = mismatched ? "fail" : "pass";
      }
      observations.push({
        claim: `${criterion.id} ${verdict}: ${criterion.expected}`,
        source: `${scope} ${criterion.surface} [${[...ids].join(",")}]`,
        output: direct.length ? direct.map(e => `${e.id} observed ${criterion.expectedCount === undefined ? e.sample : `count=${e.count}`}`).join("\n") : `${criterion.id} has no readable observation on the required surface`,
      });
      return { ...finding, evidence: [...ids], verdict, ...(mismatched ? { divergence: mismatched.id } : {}) };
    });
    check(seen.size === criteria.size, "missing finding");
    const verdict = results.some(r => r.verdict === "fail") ? "fail" : results.every(r => r.verdict === "pass") ? "pass" : "unknown";
    return { scope, verdict, results, observations };
  }

  function explain(id: string) {
    const path = [open(id)];
    for (let parent = path[0]?.parent; parent !== undefined; parent = path.at(-1)?.parent) path.push(open(parent));
    return path.reverse();
  }

  return { record, context, open, explain, judge };
}
