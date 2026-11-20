// The verdict ledger: what a reviewer child said about a claim, kept where the `report` wrap can read it.
//
// **Why a file and not a document.** Pivot state belongs to the core: `check:deps` rule B9 refuses `defineDoc`, `tx.doc`
// and `harness.commit` anywhere outside `packages/core/src`, because a second owner of Pivot's state is how two records of
// one fact start to drift. This extension is not the core, so it keeps its ledger the way an Executor already keeps the
// one piece of memory it is allowed: `<workDir>/claim.json` is the precedent (`claim-store.ts:5-10`), and the DAG's own
// `graph.json` is its sibling. The ledger lives at `<workDir>/.pivot/review.json`.
//
// The key is the parent conversation id, not the Ticket id: the gate runs inside the parent's conversation and that id is
// the only identity an extension has. A Ticket's work directory is the same for every conversation in its period, and a
// Resume reuses the Executor conversation, so a resumed Ticket keeps reading the same ledger — which is exactly what the
// round budget should do.
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";

export type Verdict = "pass" | "fail";

export type Finding = {
  // The file the finding is about. Absent for a finding about the Ticket as a whole, which the design's first schema
  // required by mistake: a final review of the whole brief has no single file.
  readonly file?: string;
  readonly line?: number;
  readonly claim: string;
  // The command and what it printed, which is what makes a finding checkable rather than an opinion.
  readonly evidence: string;
};

export type ReviewLedgerValue = {
  // Verdicts recorded since this ledger started, over the whole conversation. A Resume does **not** reset it: the
  // extension cannot see an Assignment boundary (that is the core's), and inventing one from a timer would reset the
  // budget at the wrong moment. A resumed Ticket that had used its rounds stays at the limit, and the session's way
  // forward is the `blocked` report the gate names.
  rounds: number;
  lastVerdict: Verdict | null;
  findings: Finding[];
  // True once a verdict was recorded at all. Distinct from `rounds > 0` so a half-written file cannot read as "reviewed".
  reviewed: boolean;
};

export const EMPTY_LEDGER: ReviewLedgerValue = { rounds: 0, lastVerdict: null, findings: [], reviewed: false };

// Where a Ticket's ledger lives, inside the one directory an Executor may write in (P7).
export function ledgerPath(workDir: string): string {
  return join(workDir, ".pivot", "review.json");
}

// A copy, never the parsed object itself: every caller holds this across an await, and sharing one mutable record is how
// a reader ends up seeing a write it did not make.
export function snapshot(ledger: ReviewLedgerValue): ReviewLedgerValue {
  return {
    rounds: ledger.rounds,
    lastVerdict: ledger.lastVerdict,
    findings: ledger.findings.map((finding) => ({ ...finding })),
    reviewed: ledger.reviewed,
  };
}

export async function readLedger(workDir: string): Promise<ReviewLedgerValue> {
  let raw: string;
  try {
    raw = await readFile(ledgerPath(workDir), "utf8");
  } catch (error) {
    // No file is the normal first state. Anything else is worth reporting rather than swallowing, but it must not stop a
    // session: an unreadable ledger reads as empty, which refuses a claim rather than granting one.
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return snapshot(EMPTY_LEDGER);
    return snapshot(EMPTY_LEDGER);
  }
  try {
    const parsed = JSON.parse(raw) as Partial<ReviewLedgerValue>;
    return {
      rounds: typeof parsed.rounds === "number" && Number.isSafeInteger(parsed.rounds) && parsed.rounds >= 0 ? parsed.rounds : 0,
      lastVerdict: parsed.lastVerdict === "pass" || parsed.lastVerdict === "fail" ? parsed.lastVerdict : null,
      findings: Array.isArray(parsed.findings) ? parsed.findings.filter(isFinding) : [],
      reviewed: parsed.reviewed === true,
    };
  } catch {
    // A corrupt file reads as empty for the same reason: fail closed, never grant a claim on unreadable state.
    return snapshot(EMPTY_LEDGER);
  }
}

function isFinding(value: unknown): value is Finding {
  if (typeof value !== "object" || value === null) return false;
  const candidate = value as Record<string, unknown>;
  return typeof candidate.claim === "string" && typeof candidate.evidence === "string";
}

// Records one verdict and returns the ledger as it now stands. The write is a rename, so a crash leaves either the old
// ledger or the new one and never a half-written file.
export async function recordVerdict(workDir: string, verdict: Verdict, findings: readonly Finding[]): Promise<ReviewLedgerValue> {
  const current = await readLedger(workDir);
  const next: ReviewLedgerValue = {
    rounds: current.rounds + 1,
    lastVerdict: verdict,
    findings: findings.map((finding) => ({ ...finding })),
    reviewed: true,
  };
  const path = ledgerPath(workDir);
  await mkdir(dirname(path), { recursive: true });
  const temporary = `${path}.${process.pid}.tmp`;
  await writeFile(temporary, `${JSON.stringify(next, null, 2)}\n`, "utf8");
  await rename(temporary, path);
  return snapshot(next);
}

// The one block a refusal shows a session: what failed and what to do about it.
export function findingsLine(findings: readonly Finding[]): string {
  if (findings.length === 0) return "The review failed without naming a finding.";
  return findings
    .map((finding, index) => {
      const where = finding.file === undefined ? "" : ` (${finding.file}${finding.line === undefined ? "" : `:${finding.line}`})`;
      return `${index + 1}. ${finding.claim}${where} — ${finding.evidence}`;
    })
    .join("\n");
}
