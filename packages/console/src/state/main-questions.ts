// Main's own question records (#306) and its decision/approval ledger snapshots (#693), folded from the display-only
// entries Main's conversation carries. The transcript draws each question as a Question Report card and the Inbox folds
// the same cards, so both surfaces read one model and never disagree about a question's state.

import type { Entry } from "./types.ts";

/** One option of a Main question, with the canonical number the chat card shows. */
export interface MainQuestionOption {
  readonly key: string;
  readonly number?: number;
  readonly label: string;
  readonly result: string;
  readonly recommended?: boolean;
  readonly pros?: string;
  readonly cons?: string;
}

/** One of Main's questions as its Question Report card draws it. */
export interface MainQuestion {
  readonly id: string;
  readonly text: string;
  readonly kind?: "choice" | "text";
  readonly options?: readonly MainQuestionOption[];
  readonly input?: "short" | "long" | "number" | "date";
  readonly blocking: boolean;
  readonly askedAt: number;
  readonly state: "open" | "answered" | "withdrawn";
  readonly closedAt?: number;
  readonly closedBy?: "answer" | "withdrawn";
}

/** One pending decision or explicit approval in Main's ledger, at its latest state (#693). */
export interface MainDecision {
  readonly record: "pending" | "approval";
  readonly id: string;
  readonly state: string;
  readonly source: string;
  readonly scope: string;
  readonly resultingAction: string;
  readonly questionId?: string;
  readonly decisionId?: string;
  readonly quote?: string;
  readonly standing?: boolean;
  readonly at: number;
}

/** One folded Main question: the card's state and the decision/approval records linked to it. */
export interface FoldedMainQuestion {
  /** The conversation-tagged key a decision uses to find its question in a mixed entry list. */
  readonly mapKey: string;
  readonly id: string;
  readonly tag?: string | undefined;
  readonly question: MainQuestion;
  readonly decisions: readonly MainDecision[];
}

/** Main's folded question cards by record key plus the ledger records that found no asked question. */
export interface MainQuestionFold {
  /** In the order Main asked them. */
  readonly questions: readonly FoldedMainQuestion[];
  readonly byKey: ReadonlyMap<string, FoldedMainQuestion>;
  /** Ledger records whose linked question has no asked record in these entries, sorted for the folded ledger row. */
  readonly orphanDecisions: readonly MainDecision[];
}

type MutableQuestion = { -readonly [K in keyof MainQuestion]: MainQuestion[K] };

/** The conversation-tagged Map key naming one question record's fold. */
export const mainQuestionKey = (tag: string | undefined, id: string): string => `${tag ?? ""}\0${id}`;

const decisionScopeText = (scope: { readonly kind: string; readonly target: string; readonly into?: string }): string =>
  `${scope.kind} ${scope.target}${scope.into === undefined ? "" : ` into ${scope.into}`}`;

const decisionSourceText = (source: NonNullable<Entry["decision"]>["source"]): string => {
  if (source.kind === "question") return `question ${source.questionId}`;
  if (source.kind === "message") return `message ${source.triggerRef}${source.threadKey === undefined ? "" : ` (${source.threadKey})`}`;
  if (source.kind === "ticket") return `ticket ${source.ticketId}${source.reportSeq === undefined ? "" : ` report ${source.reportSeq}`}`;
  return "Main";
};

const decisionOrder = (a: MainDecision, b: MainDecision): number =>
  a.record === b.record ? (a.id < b.id ? -1 : a.id > b.id ? 1 : 0) : a.record === "pending" ? -1 : 1;

/**
 * Folds Main's `question` and `decision` display entries. An `asked` entry opens a record and a later `closed` entry
 * updates that same record's state; each ledger snapshot replaces the record it names, an approval follows its
 * decision's question link when it carries none of its own, and records with no asked question stay in the orphan list.
 */
export function foldMainQuestions(entries: readonly Entry[]): MainQuestionFold {
  const questions = new Map<string, { readonly mapKey: string; readonly tag: string | undefined; readonly question: MutableQuestion }>();
  const ledger = new Map<string, { readonly tag: string | undefined; readonly decision: MainDecision }>();
  for (const entry of entries) {
    const tag = entry.tag;
    if (entry.kind === "decision") {
      const record = entry.decision;
      if (record === undefined) continue;
      const linked = record.questionId ?? (record.source.kind === "question" ? record.source.questionId : undefined);
      const decision: MainDecision = {
        record: record.record,
        id: record.id,
        state: record.state,
        source: decisionSourceText(record.source),
        scope: decisionScopeText(record.scope),
        resultingAction: record.resultingAction,
        ...(linked === undefined ? {} : { questionId: linked }),
        ...(record.decisionId === undefined ? {} : { decisionId: record.decisionId }),
        ...(record.quote === undefined ? {} : { quote: record.quote }),
        ...(record.standing === true ? { standing: true } : {}),
        at: record.at,
      };
      ledger.set(`${tag ?? ""}\0${record.record}:${record.id}`, { tag, decision });
      continue;
    }
    if (entry.kind !== "question" || entry.question === undefined) continue;
    const record = entry.question;
    const mapKey = mainQuestionKey(tag, record.id);
    if (record.event === "asked") {
      // A withdrawn answer appends the original ask again. Map.set keeps the first row in place.
      const askedAt = record.askedAt ?? entry.at;
      const question: MutableQuestion = {
        id: record.id,
        text: record.text ?? "",
        ...(record.kind === undefined ? {} : { kind: record.kind }),
        ...(record.options === undefined ? {} : {
          options: record.options.map((option) => ({
            key: option.key,
            label: option.label,
            result: option.result,
            ...(option.number === undefined ? {} : { number: option.number }),
            ...(option.recommended === true ? { recommended: true } : {}),
            ...(option.pros === undefined ? {} : { pros: option.pros }),
            ...(option.cons === undefined ? {} : { cons: option.cons }),
          })),
        }),
        ...(record.input === undefined ? {} : { input: record.input }),
        blocking: record.blocking === true,
        askedAt,
        state: "open",
      };
      questions.set(mapKey, { mapKey, tag, question });
      continue;
    }
    const existing = questions.get(mapKey);
    if (existing === undefined) continue;
    existing.question.state = record.by === "withdrawn" ? "withdrawn" : "answered";
    existing.question.closedAt = record.at ?? entry.at;
    existing.question.closedBy = record.by === "withdrawn" ? "withdrawn" : "answer";
  }

  const attached = new Map<string, MainDecision[]>();
  const orphan: MainDecision[] = [];
  for (const { tag, decision } of ledger.values()) {
    let questionId = decision.questionId;
    if (questionId === undefined && decision.record === "approval" && decision.decisionId !== undefined) {
      questionId = ledger.get(`${tag ?? ""}\0pending:${decision.decisionId}`)?.decision.questionId;
    }
    const resolved = questionId === undefined || questionId === decision.questionId ? decision : { ...decision, questionId };
    const mapKey = questionId === undefined ? undefined : mainQuestionKey(tag, questionId);
    if (mapKey === undefined || !questions.has(mapKey)) {
      orphan.push(resolved);
      continue;
    }
    const list = attached.get(mapKey) ?? [];
    list.push(resolved);
    attached.set(mapKey, list);
  }

  const foldedQuestions = [...questions.values()].map((item): FoldedMainQuestion => ({
    mapKey: item.mapKey,
    id: item.question.id,
    ...(item.tag === undefined ? {} : { tag: item.tag }),
    question: item.question,
    decisions: [...(attached.get(item.mapKey) ?? [])].sort(decisionOrder),
  }));
  return {
    questions: foldedQuestions,
    byKey: new Map(foldedQuestions.map((item) => [item.mapKey, item])),
    orphanDecisions: [...orphan].sort(decisionOrder),
  };
}
