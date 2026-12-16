// One emphasis meaning across Pivot: the seven levels, the markers a generic language writes, and the structured
// Report facts Pivot emphasizes on its own. Browser-safe: the core, the Console and the messenger share these names.

/** The seven levels a view catalog declares. A marker's level is the canonical meaning; its word is presentation. */
export const EMPHASIS_LEVELS = ["fail", "attention", "ok", "consequence", "work", "ownership", "context"] as const;
/** One of the seven levels a catalog declares. */
export type EmphasisLevel = (typeof EMPHASIS_LEVELS)[number];

/** The plain Korean word each level uses for screen-reader labels and messenger fallback text. */
export const EMPHASIS_LEVEL_LABELS: Readonly<Record<EmphasisLevel, string>> = {
  fail: "실패",
  attention: "주의",
  ok: "성공",
  consequence: "영향",
  work: "작업",
  ownership: "소유",
  context: "맥락",
};

/** A structured Report fact: the level it is drawn at and the word each listed surface language writes for it. */
export interface EmphasisFact {
  readonly level: EmphasisLevel;
  readonly word: { readonly ko: string; readonly en: string };
}

/**
 * The facts Pivot itself emphasizes on a Report, so an unmarked Report still reads in the same system. The word is the
 * fact's meaning, never a verdict: an observation is witnessed (`Observed`), independent verification is `Unverified`,
 * and the person's call stays `Decision`.
 */
export const REPORT_EMPHASIS = {
  status: {
    ready: { level: "ok", word: { ko: "완료", en: "Done" } },
    failed: { level: "fail", word: { ko: "실패", en: "Failed" } },
    blocked: { level: "attention", word: { ko: "확인 필요", en: "Needs you" } },
    attention: { level: "attention", word: { ko: "확인 필요", en: "Needs you" } },
    dropped: { level: "attention", word: { ko: "건너뜀", en: "Skipped" } },
    progress: { level: "attention", word: { ko: "진행 중", en: "In progress" } },
    idle: { level: "attention", word: { ko: "대기 중", en: "Waiting" } },
    faulted: { level: "fail", word: { ko: "고장", en: "Broken" } },
  },
  observation: { level: "ok", word: { ko: "직접 확인", en: "Observed" } },
  verification: { level: "attention", word: { ko: "미검증", en: "Unverified" } },
  limits: { level: "attention", word: { ko: "미검증", en: "Unverified" } },
  decision: { level: "attention", word: { ko: "결정 필요", en: "Decision" } },
} as const satisfies {
  readonly status: Readonly<Record<string, EmphasisFact>>;
  readonly observation: EmphasisFact;
  readonly verification: EmphasisFact;
  readonly limits: EmphasisFact;
  readonly decision: EmphasisFact;
};

/** The fact a Report's state names, or undefined for a state this build does not know. */
export function statusEmphasis(state: string): EmphasisFact | undefined {
  return (REPORT_EMPHASIS.status as Readonly<Record<string, EmphasisFact>>)[state];
}

/** A marker with its plain fallback, or without one when `plain` is undefined. */
export function emphasisMarker(fact: EmphasisFact, language: "ko" | "en", plain?: string): string {
  const word = fact.word[language];
  return plain === undefined ? `{{${fact.level}:${word}}}` : `{{${fact.level}:${word}|${plain}}}`;
}

const WORD = /^[\p{L}\p{M}\p{N}][\p{L}\p{M}\p{N} -]{0,199}$/u;

/** What one `{{...}}` body means. */
export type EmphasisMarker =
  | { readonly kind: "word"; readonly word: string }
  | { readonly kind: "level"; readonly level: EmphasisLevel; readonly label: string; readonly plain?: string };

function isWord(text: string): boolean {
  return WORD.test(text) && text === text.trim() && !/\s{2}/.test(text);
}

/**
 * Parse a marker body: a declared word (`Done`, `완료`), a leveled word any language writes (`ok:完了`), or the same with
 * the plain label a surface shows until a catalog gives it a level (`attention:미검증|검증 범위`).
 */
export function parseEmphasisMarker(content: string | undefined): EmphasisMarker | undefined {
  if (content === undefined) return undefined;
  const bar = content.indexOf("|");
  const head = bar < 0 ? content : content.slice(0, bar);
  const plain = bar < 0 ? undefined : content.slice(bar + 1);
  if (plain !== undefined && (plain === "" || isWord(plain))) return withLevel(head, plain);
  if (bar >= 0) return undefined;
  const colon = content.indexOf(":");
  if (colon > 0) return withLevel(content, undefined);
  return isWord(content) ? { kind: "word", word: content } : undefined;
}

function withLevel(content: string, plain: string | undefined): EmphasisMarker | undefined {
  const colon = content.indexOf(":");
  if (colon < 0) return undefined;
  const level = content.slice(0, colon);
  const label = content.slice(colon + 1);
  if (!(EMPHASIS_LEVELS as readonly string[]).includes(level) || !isWord(label)) return undefined;
  return { kind: "level", level: level as EmphasisLevel, label, ...(plain === undefined ? {} : { plain }) };
}

/** One marker mention in text: its full span and the parsed body, when the body is a marker Pivot knows. */
export const EMPHASIS_MARKER = /(?<!\{)\{\{([\p{L}\p{M}\p{N} :|-]{1,420})\}\}(?!\})/gu;

const HANGUL = /[\u1100-\u11ff\u3130-\u318f\uac00-\ud7a3]/u;

const LEADING_SPACE = /^\s*/u;
const EMPHASIS_AT_START = new RegExp(`^${EMPHASIS_MARKER.source}`, "u");

/** A marker a text opens with, after any leading whitespace, and the body it names. */
export function leadingEmphasisMarker(text: string): { readonly raw: string; readonly body: string } | undefined {
  const match = EMPHASIS_AT_START.exec(text.replace(LEADING_SPACE, ""));
  return match === null ? undefined : { raw: match[0], body: match[1] ?? "" };
}

/** Which listed words a Report text reads in: Korean when Hangul is present, English otherwise. */
export const reportEmphasisLanguage = (text: string): "ko" | "en" => (HANGUL.test(text) ? "ko" : "en");

/**
 * The status marker Pivot puts before a Report's lead, or empty when the lead's first line already emphasizes that state
 * or the state has no fact. Its plain fallback is empty, so without a catalog the lead reads as it did before.
 */
export function statusEmphasisPrefix(state: string, text: string, language: "ko" | "en" = reportEmphasisLanguage(text)): string {
  const fact = statusEmphasis(state);
  if (!fact) return "";
  // Only the lead's leading marker group can carry that status: a marker after actual prose opens its own line
  // under the emphasis layout, so it no longer leads the Report. Consecutive markers at the start stay together.
  let rest = text.split("\n")[0] ?? "";
  for (;;) {
    const leading = leadingEmphasisMarker(rest);
    if (leading === undefined) break;
    const marker = parseEmphasisMarker(leading.body);
    if (marker?.kind === "level" && marker.level === fact.level) return "";
    if (marker?.kind === "word") {
      const word = marker.word.normalize("NFC").toLowerCase();
      if (word === fact.word.ko || word === fact.word.en.toLowerCase()) return "";
    }
    const whitespace = /^[ \t]*/u.exec(rest)?.[0].length ?? 0;
    rest = rest.slice(whitespace + leading.raw.length).replace(/^[ \t]+/u, "");
  }
  return `${emphasisMarker(fact, language, "")} `;
}
