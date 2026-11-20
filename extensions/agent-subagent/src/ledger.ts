// The verdict ledger: what a reviewer child said about a claim, kept where the `report` wrap can read it.
//
// **Why a file and not a document.** Pivot state belongs to the core: `check:deps` rule B9 refuses `defineDoc`, `tx.doc`
// and `harness.commit` anywhere outside `packages/core/src`, because a second owner of Pivot's state is how two records of
// one fact start to drift. This extension is not the core, so it keeps its ledger the way an Executor already keeps the
// one piece of memory it is allowed: `<workDir>/claim.json` is the precedent (`claim-store.ts:5-10`), and the DAG's own
// `graph.json` is its sibling. The ledger lives at `<workDir>/.pivot/review.json`.
//
// One ledger per work directory, and **no key at all**. An earlier version of this comment claimed the parent conversation
// id was the key; the implementation never stored one, so the comment described a design the file did not have. The work
// directory is the identity: it is one per Ticket (P7), a Resume reuses the Executor conversation and its directory, and a
// second conversation in that directory is the same Ticket's work by definition.
//
// The same file also records which conversations this extension created and for which subagent, because the `verdict` tool
// needs that to refuse a conversation it did not make — see `isReviewerChild`.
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

// A child this extension made, recorded in the same file because both are "what happened in this work directory".
export type ChildRecord = {
  readonly conversationId: number;
  readonly subagent: string;
  // The ledger records a pass only for the parent whose claim a judging child judged. `judging` says this child may.
  readonly judging: boolean;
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
  // Children this extension created in this work directory, so `verdict` can tell a child from its parent.
  children: ChildRecord[];
};

export const EMPTY_LEDGER: ReviewLedgerValue = { rounds: 0, lastVerdict: null, findings: [], reviewed: false, children: [] };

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
    children: ledger.children.map((child) => ({ ...child })),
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
      children: Array.isArray(parsed.children) ? parsed.children.filter(isChild) : [],
    };
  } catch {
    // A corrupt file reads as empty for the same reason: fail closed, never grant a claim on unreadable state.
    return snapshot(EMPTY_LEDGER);
  }
}

function isChild(value: unknown): value is ChildRecord {
  if (typeof value !== "object" || value === null) return false;
  const candidate = value as Record<string, unknown>;
  return typeof candidate.conversationId === "number" && typeof candidate.subagent === "string";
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
    // Only a **fail** spends the budget. A pass is the outcome the budget exists to reach, so counting it would make a
    // session that fixed three real problems fail on its fourth for no reason. The first version counted every verdict,
    // which is what made one failure report "failed 3 times".
    rounds: verdict === "fail" ? current.rounds + 1 : current.rounds,
    lastVerdict: verdict,
    findings: findings.map((finding) => ({ ...finding })),
    reviewed: true,
    children: current.children.map((child) => ({ ...child })),
  };
  await writeLedger(workDir, next);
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

// Records a child this extension created. Written by `delegate` in the commit that creates the conversation, so a crash
// before the write leaves no child to adopt and a crash after it leaves one this file names.
export async function recordChild(workDir: string, child: ChildRecord): Promise<void> {
  const current = await readLedger(workDir);
  const others = current.children.filter((entry) => entry.conversationId !== child.conversationId);
  const next: ReviewLedgerValue = { ...snapshot(current), children: [...others, { ...child }] };
  await writeLedger(workDir, next);
}

// Is this conversation a judging child this extension made? The parent never is, and neither is a building child, which is
// what stops a session approving its own work by calling `verdict` itself.
export function isJudgingChild(ledger: ReviewLedgerValue, conversationId: number): boolean {
  return ledger.children.some((child) => child.conversationId === conversationId && child.judging);
}

async function writeLedger(workDir: string, ledger: ReviewLedgerValue): Promise<void> {
  const path = ledgerPath(workDir);
  await mkdir(dirname(path), { recursive: true });
  // A per-write unique temp name: `${pid}.tmp` collides between two writers in one process, and the rename would then
  // publish whichever finished second.
  const temporary = `${path}.${process.pid}.${Date.now()}.${Math.random().toString(36).slice(2)}.tmp`;
  await writeFile(temporary, `${JSON.stringify(ledger, null, 2)}\n`, "utf8");
  await rename(temporary, path);
}
