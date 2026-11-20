import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";

export type Verdict = "pass" | "fail";

export type Finding = {
  readonly file?: string;
  readonly line?: number;
  readonly claim: string;
  readonly evidence: string;
};

export type ChildRecord = {
  readonly conversationId: number;
  readonly subagent: string;
  readonly judging: boolean;
};

export type ReviewLedgerValue = {
  rounds: number;
  lastVerdict: Verdict | null;
  findings: Finding[];
  reviewed: boolean;
  children: ChildRecord[];
};

export const EMPTY_LEDGER: ReviewLedgerValue = { rounds: 0, lastVerdict: null, findings: [], reviewed: false, children: [] };

export function ledgerPath(workDir: string): string {
  return join(workDir, ".pivot", "review.json");
}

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

export async function recordVerdict(workDir: string, verdict: Verdict, findings: readonly Finding[]): Promise<ReviewLedgerValue> {
  const current = await readLedger(workDir);
  const next: ReviewLedgerValue = {
    rounds: verdict === "fail" ? current.rounds + 1 : current.rounds,
    lastVerdict: verdict,
    findings: findings.map((finding) => ({ ...finding })),
    reviewed: true,
    children: current.children.map((child) => ({ ...child })),
  };
  await writeLedger(workDir, next);
  return snapshot(next);
}

export function findingsLine(findings: readonly Finding[]): string {
  if (findings.length === 0) return "The review failed without naming a finding.";
  return findings
    .map((finding, index) => {
      const where = finding.file === undefined ? "" : ` (${finding.file}${finding.line === undefined ? "" : `:${finding.line}`})`;
      return `${index + 1}. ${finding.claim}${where} — ${finding.evidence}`;
    })
    .join("\n");
}

export async function recordChild(workDir: string, child: ChildRecord): Promise<void> {
  const current = await readLedger(workDir);
  const others = current.children.filter((entry) => entry.conversationId !== child.conversationId);
  const next: ReviewLedgerValue = { ...snapshot(current), children: [...others, { ...child }] };
  await writeLedger(workDir, next);
}

export function isJudgingChild(ledger: ReviewLedgerValue, conversationId: number): boolean {
  return ledger.children.some((child) => child.conversationId === conversationId && child.judging);
}

async function writeLedger(workDir: string, ledger: ReviewLedgerValue): Promise<void> {
  const path = ledgerPath(workDir);
  await mkdir(dirname(path), { recursive: true });
  const temporary = `${path}.${process.pid}.${Date.now()}.${Math.random().toString(36).slice(2)}.tmp`;
  await writeFile(temporary, `${JSON.stringify(ledger, null, 2)}\n`, "utf8");
  await rename(temporary, path);
}
