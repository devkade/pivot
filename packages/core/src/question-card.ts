/** One number printed on a chat card: a choice option, or a text question's direct-answer slot. */
export interface InterviewNumberTarget {
  readonly number: number;
  readonly questionId: string;
  readonly key?: string;
  readonly label: string;
  readonly result?: string;
}

/** One numbered chat card and the map from each number back to its question and option key. */
export interface RenderedInterviewText {
  readonly text: string;
  readonly map: ReadonlyMap<number, InterviewNumberTarget>;
  readonly numbers: readonly InterviewNumberTarget[];
  readonly ticketId?: string;
  readonly pv?: number;
}

/** The card question shape shared by stored surfaces and both owners' open records. */
export interface CardQuestion {
  readonly id: string;
  readonly text: string;
  readonly kind?: "choice" | "text";
  readonly number?: number;
  readonly options?: readonly {
    readonly number?: number;
    readonly key?: string;
    readonly label: string;
    readonly result: string;
    readonly recommended?: boolean;
    readonly pros?: string;
    readonly cons?: string;
  }[];
  readonly input?: "short" | "long" | "number" | "date";
}

/** Stored numbers survive partial answers. Assign missing slots in the original order before filtering old cards. */
export function cardNumbering() {
  let last = 0;
  return (stored?: number) => {
    const number = stored !== undefined && Number.isSafeInteger(stored) && stored > 0 ? stored : last + 1;
    last = Math.max(last, number);
    return number;
  };
}

/** Both owners supply their stored questions. Only a stored surface can still include closed rows. */
export function cardOf(
  questions: readonly CardQuestion[],
  options: { readonly title?: string; readonly ko?: boolean; readonly ticketId?: string; readonly pv?: number; readonly open?: ReadonlySet<string> } = {},
) {
  const nextNumber = cardNumbering();
  const rows = questions.map(({ id, text, kind, options, number: stored }) =>
    kind !== "text" && options?.length
      ? { id, text, options: options.map(option => ({ ...option, number: nextNumber(option.number) })) }
      : { id, text, number: nextNumber(stored) },
  );
  return { ...options, questions: rows.filter(row => options.open?.has(row.id) ?? true) };
}

/** Keep reply references in the number map, separate from the words a person reads. */
export function renderQuestionCard({ questions, ...options }: ReturnType<typeof cardOf>): RenderedInterviewText {
  const ko = options.ko ?? /[가-힣]/.test((options.title ?? "") + questions.map(question => question.text).join(" "));
  const lines: string[] = [];
  const map = new Map<number, InterviewNumberTarget>();
  if (options.title?.trim()) lines.push(options.title);
  for (const question of questions) {
    const { id: questionId, text } = question;
    if (!question.options) {
      const { number } = question;
      map.set(number, { number, questionId, label: text });
      lines.push(`${number}. ${text}`);
      continue;
    }
    lines.push(text);
    for (const { number, key, label, result, recommended, pros, cons } of question.options) {
      map.set(number, { number, questionId, ...(key === undefined ? {} : { key }), label, result });
      lines.push(`${number}. ${label}${recommended ? " ★" : ""} · ${result}`);
      if (pros !== undefined) lines.push(`${ko ? "장점" : "Pros"} · ${pros}`);
      if (cons !== undefined) lines.push(`${ko ? "단점" : "Cons"} · ${cons}`);
    }
  }
  if (map.size > 0) lines.push(ko ? "번호나 의견으로 답해 주세요. 선택 안함도 가능합니다." : "Reply with a number, no selection or a comment.");
  return {
    text: lines.join("\n"),
    map,
    numbers: [...map.values()],
    ...(options.ticketId === undefined ? {} : { ticketId: options.ticketId }),
    ...(options.pv === undefined ? {} : { pv: options.pv }),
  };
}
